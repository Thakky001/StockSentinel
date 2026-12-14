"""
screener/src/backtest.py — Weekly historical backtest for the Stage 2 strategy.

This is intentionally a *small, honest* backtest, not a research-grade engine:

- Uses the already-cached Parquet history (no network access).
- Evaluates the same indicator functions as the live screener.
- Weekly bars only, no intra-week path assumptions beyond open/low/high.
- No slippage, commission, dividends, borrow costs or taxes.
- The universe is TODAY's list of ~500 S&P 500 names -> survivorship bias.

Usage (from repo root):
    python -m screener.src.backtest
    python -m screener.src.backtest --sample 100 --entry-mode close
    python -m screener.src.backtest --tickers AAPL,MSFT,NVDA --json-out out.json
    python -m screener.src.backtest --entry-mode pivot --risk-pct 0.5

The results answer one question: "if I had traded every Stage 2 signal this
system produced over the cached window, with these rules, what would have
happened?" Treat the output as a sanity check, not proof of future returns.
"""
from __future__ import annotations

import argparse
import csv
import json
import logging
import math
import statistics
from dataclasses import dataclass, asdict
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from screener.src import config, indicators, parquet_cache, universe
from screener.src.screener import (
    calculate_adaptive_stop_loss,
    evaluate_stage2_filter,
)

logger = logging.getLogger("stocksentinel.backtest")

# Warmup: 52w MRS + 4w acceleration + 35w pivot + 30w SMA + ATR + tightness.
MIN_WEEKS = 57
BREAKEVEN_PEAK_PCT = 15.0
STALE_AFTER_DAYS = 9


@dataclass
class Trade:
    ticker: str
    entry_date: str
    entry_price: float
    initial_stop: float
    exit_date: str
    exit_price: float
    exit_reason: str
    weeks_held: int
    r_multiple: float
    pct_return: float
    peak_gain_pct: float
    mrs_at_entry: float
    volume_surge_at_entry: float
    tightness_at_entry: float


def _finite(*values: Optional[float]) -> bool:
    return all(v is not None and math.isfinite(float(v)) for v in values)


def _load_weekly(ticker: str) -> List[Dict[str, Any]]:
    daily = parquet_cache.load_from_parquet(ticker)
    if not daily:
        return []
    try:
        return indicators.resample_daily_to_weekly(daily)
    except Exception as exc:  # noqa: BLE001 - corrupted cache should not kill the run
        logger.debug("Could not resample %s: %s", ticker, exc)
        return []


def _indicator_pack(
    stock_weekly: List[Dict[str, Any]],
    spy_weekly: List[Dict[str, Any]],
) -> Optional[Dict[str, List[Optional[float]]]]:
    stock_w, spy_w = indicators.align_weekly_bars(stock_weekly, spy_weekly)
    if len(stock_w) < MIN_WEEKS:
        return None

    closes = [float(b["close"]) for b in stock_w]
    highs = [float(b["high"]) for b in stock_w]
    lows = [float(b["low"]) for b in stock_w]
    opens = [float(b["open"]) for b in stock_w]
    volumes = [float(b["volume"]) for b in stock_w]
    spy_closes = [float(b["close"]) for b in spy_w]

    sma10 = indicators.compute_sma(closes, window=10)
    sma30 = indicators.compute_sma(closes, window=30)
    slope4 = indicators.compute_sma_slope(sma30, lookback=4)
    avg_vol10, _ = indicators.compute_volume_surge(volumes, window=10)
    pivot35 = indicators.compute_prior_resistance_pivot(highs, lookback=35)
    tightness = indicators.compute_base_tightness(highs, lows, lookback=4)
    atr14 = indicators.compute_atr(highs, lows, closes, window=14)
    mrs = indicators.compute_mansfield_relative_strength(closes, spy_closes, lookback=52)

    return {
        "dates": [str(b["trade_date"]) for b in stock_w],
        "opens": opens,
        "highs": highs,
        "lows": lows,
        "closes": closes,
        "volumes": volumes,
        "sma10": sma10,
        "sma30": sma30,
        "slope4": slope4,
        "avg_vol10": avg_vol10,
        "pivot35": pivot35,
        "tightness": tightness,
        "atr14": atr14,
        "mrs": mrs,
    }


def backtest_ticker(
    ticker: str,
    spy_weekly: List[Dict[str, Any]],
    entry_mode: str = "pivot",
    stop_mode: str = "close",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> List[Trade]:
    """
    Run the Stage 2 state machine over one ticker's cached weekly history.

    entry_mode:
      - "pivot" (default): fill at the 35w breakout pivot, matching the live
        scanner's entry_price. Assumes the order was working during the week.
      - "close": fill at the signal week's close (conservative, later entry).
    stop_mode:
      - "close" (default): exit only when a weekly close breaks the active stop
        or the 30w SMA, matching classify_entry_status_v2_1() in screener.py.
      - "intraweek": exit as soon as the weekly low touches the stop (harsher,
        assumes the stop order filled mid-week).
    """
    pack = _indicator_pack(_load_weekly(ticker), spy_weekly)
    if pack is None:
        return []

    dates = pack["dates"]
    opens = pack["opens"]
    highs = pack["highs"]
    lows = pack["lows"]
    closes = pack["closes"]
    volumes = pack["volumes"]
    sma10 = pack["sma10"]
    sma30 = pack["sma30"]
    slope4 = pack["slope4"]
    avg_vol10 = pack["avg_vol10"]
    pivot35 = pack["pivot35"]
    tightness = pack["tightness"]
    atr14 = pack["atr14"]
    mrs = pack["mrs"]

    trades: List[Trade] = []
    position: Optional[Dict[str, Any]] = None

    for i in range(MIN_WEEKS, len(dates)):
        bar_date = dates[i]
        if start_date and bar_date < start_date:
            continue
        if end_date and bar_date > end_date:
            break

        # ------------------------- manage open position -------------------------
        if position is not None:
            # Mirror the live tracker: raise the breakeven lock from this week's
            # high *before* classifying the week's close.
            position["highest"] = max(position["highest"], highs[i])
            peak_gain = (position["highest"] - position["entry_price"]) / position["entry_price"] * 100.0
            if peak_gain >= BREAKEVEN_PEAK_PCT:
                position["active_stop"] = max(position["initial_stop"], position["entry_price"])

            stop = float(position["active_stop"])
            sma30_i = sma30[i]
            close_i = closes[i]

            if stop_mode == "intraweek" and lows[i] <= stop:
                # Gap-down opens fill at the open; otherwise the stop fills.
                open_px = opens[i]
                fill = open_px if open_px < stop else stop
                trades.append(_close_trade(position, bar_date, fill, "STOP_LOSS", highs[i]))
                position = None
                continue

            if stop_mode == "close" and close_i < stop:
                # Mirrors the live tracker: a weekly close below the active stop.
                trades.append(_close_trade(position, bar_date, close_i, "STOP_CLOSE", highs[i]))
                position = None
                continue

            if sma30_i is not None and close_i < sma30_i:
                trades.append(_close_trade(position, bar_date, close_i, "TREND_BREAK", highs[i]))
                position = None
                continue

            continue

        # ----------------------- look for a new breakout ------------------------
        required = (
            closes[i],
            highs[i],
            lows[i],
            sma10[i],
            sma30[i],
            slope4[i],
            avg_vol10[i],
            pivot35[i],
            tightness[i],
            atr14[i],
            mrs[i],
            mrs[i - 4] if i >= 4 else None,
            lows[i - 1],
        )
        if not _finite(*required):
            continue

        avg_vol = float(avg_vol10[i]) if avg_vol10[i] else 0.0
        if avg_vol <= 0:
            continue

        vol_ratio = volumes[i] / avg_vol
        high_52 = max(highs[max(0, i - 51): i + 1])
        filter_res = evaluate_stage2_filter(
            close=closes[i],
            sma_10w=sma10[i],
            sma_30w=sma30[i],
            sma_30w_slope=slope4[i],
            pivot_35w=pivot35[i],
            tightness_pct=tightness[i],
            high_52w=high_52,
            vol_surge_ratio=vol_ratio,
            mrs_score=mrs[i],
            mrs_score_prev4=mrs[i - 4],
            atr_14w=atr14[i],
        )
        if not filter_res["is_stage2"]:
            continue

        if entry_mode == "pivot":
            entry_price = float(pivot35[i])
        else:
            entry_price = float(closes[i])

        if not _finite(entry_price, atr14[i], lows[i - 1]) or entry_price <= 0:
            continue

        initial_stop = calculate_adaptive_stop_loss(
            entry_price=entry_price,
            atr_14w=float(atr14[i]),
            low_prev_week=float(lows[i - 1]),
        )
        if not _finite(initial_stop) or initial_stop >= entry_price:
            continue

        position = {
            "ticker": ticker,
            "entry_date": bar_date,
            "entry_price": entry_price,
            "initial_stop": initial_stop,
            "active_stop": initial_stop,
            "highest": max(highs[i], closes[i]),
            "entry_index": i,
            "mrs": float(mrs[i]),
            "vol_surge": float(vol_ratio),
            "tightness": float(tightness[i]),
        }

    # Force-close anything still open at the end of the cached window.
    if position is not None:
        trades.append(
            _close_trade(
                position,
                dates[-1],
                closes[-1],
                "OPEN_AT_END",
                highs[-1],
            )
        )

    return trades


def _close_trade(
    position: Dict[str, Any],
    exit_date: str,
    exit_price: float,
    reason: str,
    bar_high: float,
) -> Trade:
    entry = float(position["entry_price"])
    initial_stop = float(position["initial_stop"])
    highest = max(float(position["highest"]), bar_high)
    risk = entry - initial_stop
    r_multiple = (exit_price - entry) / risk if risk > 0 else 0.0
    pct_return = (exit_price - entry) / entry * 100.0

    return Trade(
        ticker=position["ticker"],
        entry_date=position["entry_date"],
        entry_price=round(entry, 4),
        initial_stop=round(initial_stop, 4),
        exit_date=exit_date,
        exit_price=round(float(exit_price), 4),
        exit_reason=reason,
        weeks_held=max(0, _weeks_between(position["entry_date"], exit_date)),
        r_multiple=round(r_multiple, 4),
        pct_return=round(pct_return, 2),
        peak_gain_pct=round((highest - entry) / entry * 100.0, 2),
        mrs_at_entry=round(float(position["mrs"]), 2),
        volume_surge_at_entry=round(float(position["vol_surge"]), 2),
        tightness_at_entry=round(float(position["tightness"]), 2),
    )


def _weeks_between(start: str, end: str) -> int:
    try:
        d1 = datetime.strptime(start[:10], "%Y-%m-%d")
        d2 = datetime.strptime(end[:10], "%Y-%m-%d")
        return max(0, int((d2 - d1).days / 7))
    except ValueError:
        return 0


def _max_drawdown_r(trades: List[Trade]) -> float:
    cumulative = 0.0
    peak = 0.0
    max_dd = 0.0
    for trade in sorted(trades, key=lambda t: t.exit_date):
        cumulative += trade.r_multiple
        peak = max(peak, cumulative)
        max_dd = max(max_dd, peak - cumulative)
    return round(max_dd, 2)


def _compounded_equity(trades: List[Trade], portfolio: float, risk_pct: float) -> Tuple[float, float]:
    """Approximate sequential fixed-fractional compounding (trades sorted by exit)."""
    equity = portfolio
    peak = portfolio
    max_dd_pct = 0.0
    risk_fraction = risk_pct / 100.0
    for trade in sorted(trades, key=lambda t: t.exit_date):
        equity *= 1.0 + risk_fraction * trade.r_multiple
        equity = max(equity, 0.0)
        peak = max(peak, equity)
        if peak > 0:
            max_dd_pct = max(max_dd_pct, (peak - equity) / peak * 100.0)
    return round(equity, 2), round(max_dd_pct, 2)


def summarize(
    trades: List[Trade],
    portfolio: float,
    risk_pct: float,
    benchmark_pct: Optional[float],
    window: Tuple[str, str],
    symbols_scanned: int,
    entry_mode: str,
    stop_mode: str,
) -> Dict[str, Any]:
    if not trades:
        return {
            "window": {"start": window[0], "end": window[1]},
            "symbols_scanned": symbols_scanned,
            "entry_mode": entry_mode,
            "stop_mode": stop_mode,
            "trades": 0,
            "metrics": {},
            "benchmark_spy_return_pct": benchmark_pct,
            "caveats": _caveats(stop_mode),
        }

    r_values = [t.r_multiple for t in trades]
    wins = [r for r in r_values if r > 0]
    losses = [r for r in r_values if r <= 0]
    gross_win = sum(wins)
    gross_loss = abs(sum(losses))
    final_equity, max_dd_pct = _compounded_equity(trades, portfolio, risk_pct)

    exit_reasons: Dict[str, int] = {}
    for trade in trades:
        exit_reasons[trade.exit_reason] = exit_reasons.get(trade.exit_reason, 0) + 1

    metrics = {
        "trades": len(trades),
        "win_rate_pct": round(len(wins) / len(trades) * 100.0, 2),
        "avg_r": round(statistics.mean(r_values), 3),
        "median_r": round(statistics.median(r_values), 3),
        "expectancy_r": round(statistics.mean(r_values), 3),
        "total_r": round(sum(r_values), 2),
        "avg_winner_r": round(statistics.mean(wins), 3) if wins else 0.0,
        "avg_loser_r": round(statistics.mean(losses), 3) if losses else 0.0,
        "profit_factor": round(gross_win / gross_loss, 3) if gross_loss > 0 else None,
        "max_drawdown_r": _max_drawdown_r(trades),
        "avg_weeks_held": round(statistics.mean([t.weeks_held for t in trades]), 2),
        "avg_peak_gain_pct": round(statistics.mean([t.peak_gain_pct for t in trades]), 2),
        "avg_return_pct": round(statistics.mean([t.pct_return for t in trades]), 2),
        "exit_reasons": exit_reasons,
        f"compounded_equity_from_{int(portfolio)}": final_equity,
        "compounded_max_drawdown_pct": max_dd_pct,
        "assumed_risk_per_trade_pct": risk_pct,
    }

    return {
        "window": {"start": window[0], "end": window[1]},
        "symbols_scanned": symbols_scanned,
        "entry_mode": entry_mode,
        "stop_mode": stop_mode,
        "trades": len(trades),
        "metrics": metrics,
        "benchmark_spy_return_pct": benchmark_pct,
        "caveats": _caveats(stop_mode),
    }


def _caveats(stop_mode: str) -> List[str]:
    notes = [
        "Universe = today's ~500 S&P 500 constituents -> survivorship bias.",
        "Only ~2 years of cached daily bars; MIN_WEEKS warmup leaves a short test window.",
        "Volume surge uses completed weekly volume; the live scanner projects it mid-week.",
        "No commissions, slippage, dividends, taxes or position-size caps.",
        "Compounded equity assumes sequential 1-trade-at-a-time risk; live trades overlap.",
        "Results are not a prediction of future returns.",
    ]
    if stop_mode == "intraweek":
        notes.insert(
            2,
            "Stop fills are assumed at the stop price (or gap open) during the week.",
        )
    else:
        notes.insert(
            2,
            "Exits use weekly closes only; a mid-week stop breach can be missed.",
        )
    return notes


def run_backtest(args: argparse.Namespace) -> Tuple[Dict[str, Any], List[Trade]]:
    spy_weekly = _load_weekly("SPY")
    if len(spy_weekly) < MIN_WEEKS:
        raise RuntimeError(
            "SPY weekly cache is missing or too short. Run the screener sync first "
            "(python -m screener.src.main --mode sync)."
        )

    if args.tickers:
        tickers = [universe.sanitize_ticker(t) for t in args.tickers.split(",") if t.strip()]
    else:
        tickers = [t for t in universe.get_active_universe() if t != "SPY"]
        if args.sample:
            tickers = tickers[: args.sample]

    logger.info(
        "Backtesting %d symbols (entry_mode=%s, stop_mode=%s)...",
        len(tickers),
        args.entry_mode,
        args.stop_mode,
    )

    all_trades: List[Trade] = []
    for idx, ticker in enumerate(tickers, start=1):
        all_trades.extend(
            backtest_ticker(
                ticker,
                spy_weekly,
                entry_mode=args.entry_mode,
                stop_mode=args.stop_mode,
                start_date=args.start,
                end_date=args.end,
            )
        )
        if idx % 50 == 0:
            logger.info("  ... %d/%d symbols scanned, %d trades", idx, len(tickers), len(all_trades))

    all_trades.sort(key=lambda t: (t.exit_date, t.ticker))

    spy_dates = [str(b["trade_date"]) for b in spy_weekly]
    start_idx = MIN_WEEKS if len(spy_dates) > MIN_WEEKS else 0
    window = (spy_dates[start_idx], spy_dates[-1])
    spy_start = float(spy_weekly[start_idx]["close"])
    spy_end = float(spy_weekly[-1]["close"])
    benchmark_pct = round((spy_end / spy_start - 1.0) * 100.0, 2) if spy_start > 0 else None

    report = summarize(
        all_trades,
        portfolio=args.portfolio,
        risk_pct=args.risk_pct,
        benchmark_pct=benchmark_pct,
        window=window,
        symbols_scanned=len(tickers),
        entry_mode=args.entry_mode,
        stop_mode=args.stop_mode,
    )
    return report, all_trades


def save_results(report: Dict[str, Any], trades: List[Trade], output_dir: Path) -> Tuple[Path, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    json_path = output_dir / f"backtest_{stamp}.json"
    csv_path = output_dir / f"backtest_trades_{stamp}.csv"

    payload = dict(report)
    payload["trades_detail"] = [asdict(t) for t in trades]
    json_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")

    with open(csv_path, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(asdict(trades[0]).keys()) if trades else ["ticker"])
        writer.writeheader()
        for trade in trades:
            writer.writerow(asdict(trade))

    # Stable "latest" pointers for humans / future tooling.
    (output_dir / "latest_backtest.json").write_text(
        json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    (output_dir / "latest_trades.csv").write_text(
        csv_path.read_text(encoding="utf-8"), encoding="utf-8"
    )
    return json_path, csv_path


def print_report(report: Dict[str, Any]) -> None:
    m = report.get("metrics") or {}
    print("\n" + "=" * 78)
    print(" StockSentinel Stage 2 Backtest (weekly, cached Parquet data)")
    print("=" * 78)
    print(f" Window:            {report['window']['start']} -> {report['window']['end']}")
    print(f" Symbols scanned:   {report['symbols_scanned']}")
    print(f" Entry assumption:  {report['entry_mode']}")
    print(f" Exit assumption:   {report.get('stop_mode', 'close')}")
    print(f" Trades:            {report.get('trades', 0)}")
    if not m:
        print(" No trades were generated in this window.")
    else:
        print(f" Win rate:          {m['win_rate_pct']}%")
        print(f" Expectancy:        {m['expectancy_r']} R per trade")
        print(f" Avg win / loss:    {m['avg_winner_r']} R / {m['avg_loser_r']} R")
        print(f" Profit factor:     {m['profit_factor']}")
        print(f" Total R:           {m['total_r']} R")
        print(f" Max drawdown:      {m['max_drawdown_r']} R")
        print(f" Avg hold:          {m['avg_weeks_held']} weeks")
        print(f" Avg peak gain:     {m['avg_peak_gain_pct']}%")
        print(f" Exit reasons:      {m['exit_reasons']}")
        equity_key = next((k for k in m if k.startswith("compounded_equity_from_")), None)
        if equity_key:
            print(f" Equity (1% risk):  ${m[equity_key]:,.2f} from ${int(equity_key.rsplit('_', 1)[-1]):,}")
            print(f" Equity max DD:     {m['compounded_max_drawdown_pct']}%")
    print(f" SPY buy & hold:    {report.get('benchmark_spy_return_pct')}%")
    print("-" * 78)
    for caveat in report.get("caveats", []):
        print(f" ! {caveat}")
    print("=" * 78 + "\n")


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="StockSentinel Stage 2 weekly backtest")
    parser.add_argument("--tickers", type=str, default=None, help="Comma-separated tickers")
    parser.add_argument("--sample", type=int, default=None, help="Only the first N universe tickers")
    parser.add_argument("--start", type=str, default=None, help="Earliest entry date (YYYY-MM-DD)")
    parser.add_argument("--end", type=str, default=None, help="Latest entry date (YYYY-MM-DD)")
    parser.add_argument(
        "--entry-mode",
        choices=["pivot", "close"],
        default="pivot",
        help="Entry fill: 'pivot' = 35w breakout pivot (matches live scanner), "
        "'close' = signal week close (conservative, later entry)",
    )
    parser.add_argument(
        "--stop-mode",
        choices=["close", "intraweek"],
        default="close",
        help="Exit rule: 'close' = weekly close below active stop (matches live tracker), "
        "'intraweek' = weekly low touching the stop (harsher)",
    )
    parser.add_argument("--portfolio", type=float, default=10000.0, help="Starting equity for compounding")
    parser.add_argument("--risk-pct", type=float, default=1.0, help="Risk per trade as %% of equity")
    parser.add_argument("--output-dir", type=str, default=None, help="Directory for JSON/CSV output")
    parser.add_argument("--json-out", type=str, default=None, help="Explicit JSON output path")
    parser.add_argument("--no-save", action="store_true", help="Do not write JSON/CSV files")
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    args = parse_args(argv)

    try:
        report, trades = run_backtest(args)
    except Exception as exc:  # noqa: BLE001 - CLI should print a readable error
        logger.error("Backtest failed: %s", exc)
        return 1

    print_report(report)

    if not args.no_save:
        output_dir = Path(args.output_dir) if args.output_dir else config.DATA_DIR / "backtest"
        json_path, csv_path = save_results(report, trades, output_dir)
        print(f"Saved: {json_path}")
        print(f"Saved: {csv_path}")
        if args.json_out:
            Path(args.json_out).write_text(json_path.read_text(encoding="utf-8"), encoding="utf-8")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
