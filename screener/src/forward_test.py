"""
screener/src/forward_test.py — Forward-test tracker for real emitted signals.

The backtest in backtest.py re-runs the strategy over history. This module does
the opposite: it takes the *signals the scanner actually emitted* (dated
snapshots under data/history/) and follows each one forward using cached
Parquet bars. That is the only way to accumulate an honest out-of-sample record,
because the signal set is frozen at emission time instead of being reconstructed
with hindsight.

Every weekly scan now writes data/history/signals_YYYY-MM-DD.json, so this
tracker gets more useful with every run. Snapshots are never rewritten.

Usage (from repo root):
    python -m screener.src.forward_test
    python -m screener.src.forward_test --snapshot data/history/signals_2026-10-16.json
    python -m screener.src.forward_test --json-out screener/data/forward_test/latest.json

Interpretation caveats:
- A signal that stops out is recorded at the stop, not at a later rebound.
- Stocks already EXTENDED at emission are tracked from the recorded entry pivot,
  not from the price on the scan date.
- The sample starts whenever you started committing snapshots — early reports
  are tiny by definition.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from screener.src import config, indicators, parquet_cache
from screener.src.screener import classify_entry_status_v2_1

logger = logging.getLogger("stocksentinel.forward_test")

BREAKEVEN_PEAK_PCT = 15.0
HISTORY_DIR = config.DATA_DIR / "history"


def _weekly(ticker: str) -> List[Dict[str, Any]]:
    daily = parquet_cache.load_from_parquet(ticker)
    if not daily:
        return []
    try:
        return indicators.resample_daily_to_weekly(daily)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Could not resample %s: %s", ticker, exc)
        return []


def _snapshot_paths(explicit: Optional[str]) -> List[Path]:
    if explicit:
        return [Path(explicit)]
    candidates = sorted(HISTORY_DIR.glob("signals_*.json"))
    latest = config.DATA_DIR / "latest_signals.json"
    if latest.exists() and not any(latest.read_text(encoding="utf-8") == p.read_text(encoding="utf-8") for p in candidates):
        # Include the current cache even before its dated snapshot exists.
        candidates.append(latest)
    return candidates


def _f(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def evaluate_signal(
    signal: Dict[str, Any],
    weekly: List[Dict[str, Any]],
    snapshot_date: str,
) -> Optional[Dict[str, Any]]:
    """Follows one emitted signal forward with the live lifecycle rules."""
    ticker = str(signal.get("ticker") or "").upper()
    entry = _f(signal.get("entry_price"))
    initial_stop = _f(signal.get("initial_stop_loss") or signal.get("stop_loss_price"))
    if not ticker or entry is None or initial_stop is None or entry <= 0:
        return None

    breakout_date = str(signal.get("breakout_date") or snapshot_date)[:10]
    future = [b for b in weekly if str(b.get("trade_date"))[:10] > breakout_date]
    if not future:
        return {
            "ticker": ticker,
            "breakout_date": breakout_date,
            "entry_price": round(entry, 4),
            "status": signal.get("entry_status") or "IN_BUY_ZONE",
            "weeks_observed": 0,
            "last_close": None,
            "return_pct": None,
            "r_multiple": None,
            "mfe_pct": None,
            "mae_pct": None,
            "note": "No completed weekly bar after breakout yet.",
        }

    closes = [float(b["close"]) for b in weekly]
    highs = [float(b["high"]) for b in weekly]
    lows = [float(b["low"]) for b in weekly]
    sma10 = indicators.compute_sma(closes, window=10)
    sma30 = indicators.compute_sma(closes, window=30)

    index_of = {str(b.get("trade_date"))[:10]: i for i, b in enumerate(weekly)}
    start_idx = index_of.get(str(future[0].get("trade_date"))[:10], 0)

    risk = entry - initial_stop
    highest = entry
    active_stop = initial_stop
    exit_reason = "OPEN"
    exit_price: Optional[float] = None
    exit_date: Optional[str] = None

    for i in range(start_idx, len(weekly)):
        bar_date = str(weekly[i].get("trade_date"))[:10]
        highest = max(highest, highs[i])
        peak_gain = (highest - entry) / entry * 100.0
        if peak_gain >= BREAKEVEN_PEAK_PCT:
            active_stop = max(initial_stop, entry)

        if closes[i] < active_stop:
            exit_reason, exit_price, exit_date = "STOPPED_OUT", closes[i], bar_date
            break
        if sma30[i] is not None and closes[i] < sma30[i]:
            exit_reason, exit_price, exit_date = "TREND_BREAK", closes[i], bar_date
            break

    last_bar = weekly[-1]
    last_close = float(last_bar["close"])
    observed_slice = weekly[start_idx:]
    mfe = (max(float(b["high"]) for b in observed_slice) - entry) / entry * 100.0
    mae = (min(float(b["low"]) for b in observed_slice) - entry) / entry * 100.0
    status = classify_entry_status_v2_1(
        current_close=last_close,
        entry_price=entry,
        max_buy_price=_f(signal.get("max_buy_price")) or entry * 1.05,
        active_stop_loss=active_stop,
        highest_price_since_entry=highest,
        sma_10w=sma10[-1],
        sma_30w=sma30[-1],
    ) if exit_reason == "OPEN" else "STOPPED_OUT"

    mark_price = exit_price if exit_price is not None else last_close
    return {
        "ticker": ticker,
        "breakout_date": breakout_date,
        "entry_price": round(entry, 4),
        "status": status,
        "exit_reason": exit_reason,
        "exit_date": exit_date,
        "weeks_observed": len(observed_slice),
        "last_close": round(mark_price, 4),
        "return_pct": round((mark_price - entry) / entry * 100.0, 2),
        "r_multiple": round((mark_price - entry) / risk, 3) if risk > 0 else None,
        "mfe_pct": round(mfe, 2),
        "mae_pct": round(mae, 2),
        "note": None if exit_reason == "OPEN" else f"Closed on {exit_date}",
    }


def summarize(results: List[Dict[str, Any]]) -> Dict[str, Any]:
    scored = [r for r in results if r.get("r_multiple") is not None]
    returns = [float(r["return_pct"]) for r in results if r.get("return_pct") is not None]
    r_values = [float(r["r_multiple"]) for r in scored]
    wins = [r for r in returns if r > 0]
    statuses: Dict[str, int] = {}
    for row in results:
        statuses[row.get("status", "UNKNOWN")] = statuses.get(row.get("status", "UNKNOWN"), 0) + 1

    return {
        "signals": len(results),
        "evaluated": len(returns),
        "win_rate_pct": round(len(wins) / len(returns) * 100.0, 2) if returns else None,
        "avg_return_pct": round(sum(returns) / len(returns), 2) if returns else None,
        "median_return_pct": round(sorted(returns)[len(returns) // 2], 2) if returns else None,
        "avg_r": round(sum(r_values) / len(r_values), 3) if r_values else None,
        "status_counts": statuses,
        "still_open": statuses.get("IN_BUY_ZONE", 0) + statuses.get("EXTENDED", 0)
        + statuses.get("PROFIT_RUN", 0) + statuses.get("TRAILING_WARNING", 0)
        + statuses.get("BELOW_ENTRY", 0),
    }


def run(snapshot: Optional[str], json_out: Optional[str]) -> int:
    paths = _snapshot_paths(snapshot)
    if not paths:
        logger.error(
            "No signal snapshots found. Run the scanner at least once "
            "(python -m screener.src.main --mode all)."
        )
        return 1

    all_rows: List[Dict[str, Any]] = []
    for path in paths:
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            logger.warning("Skipping unreadable snapshot %s: %s", path, exc)
            continue

        snapshot_date = str(payload.get("scan_date") or path.stem.replace("signals_", ""))[:10]
        signals = payload.get("signals") or []
        logger.info("Evaluating %d signals from %s", len(signals), path.name)

        cache: Dict[str, List[Dict[str, Any]]] = {}
        for signal in signals:
            ticker = str(signal.get("ticker") or "").upper()
            if not ticker:
                continue
            if ticker not in cache:
                cache[ticker] = _weekly(ticker)
            row = evaluate_signal(signal, cache[ticker], snapshot_date)
            if row:
                row["snapshot"] = path.name
                row["snapshot_date"] = snapshot_date
                all_rows.append(row)

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "snapshots": [p.name for p in paths],
        "summary": summarize(all_rows),
        "results": sorted(all_rows, key=lambda r: (r["snapshot_date"], r["ticker"])),
    }

    print(json.dumps(report["summary"], indent=2, ensure_ascii=False))
    print(f"\nEvaluated {len(all_rows)} emitted signals across {len(paths)} snapshot(s).")
    for row in report["results"]:
        if row.get("return_pct") is None:
            continue
        print(
            f"  {row['snapshot_date']}  {row['ticker']:<6} {row['status']:<16} "
            f"ret {row['return_pct']:>7.2f}%  R {row['r_multiple']}"
        )

    if json_out:
        out_path = Path(json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\nSaved: {out_path}")

    return 0


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Forward-test emitted StockSentinel signals")
    parser.add_argument("--snapshot", type=str, default=None, help="Specific snapshot JSON path")
    parser.add_argument("--json-out", type=str, default=None, help="Write full report JSON here")
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    args = parse_args(argv)
    return run(args.snapshot, args.json_out)


if __name__ == "__main__":
    raise SystemExit(main())
