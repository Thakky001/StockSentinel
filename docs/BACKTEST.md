# Backtest & Forward Test

This project ships two complementary evaluation tools. Neither one is a
prediction engine — they exist so that "the strategy works" is a claim backed by
numbers you can reproduce, not a marketing line.

| Tool | File | Question it answers |
| --- | --- | --- |
| Historical backtest | `screener/src/backtest.py` | If I had traded every Stage 2 signal in the cached history, what would have happened? |
| Forward test | `screener/src/forward_test.py` | How are the signals the scanner *actually emitted* doing since they were published? |

Both reuse the live indicator code in `screener/src/indicators.py` and the live
filters/stop logic in `screener/src/screener.py`, so the logic being tested is the
logic that runs in production.

---

## Historical backtest

```bash
# Product model: entry at the 35w pivot, exit on a weekly close below stop/30w SMA
python -m screener.src.backtest

# Conservative model: enter at the signal week's close, stop out intra-week
python -m screener.src.backtest --entry-mode close --stop-mode intraweek

# Subsets / overrides
python -m screener.src.backtest --tickers AAPL,MSFT,NVDA
python -m screener.src.backtest --start 2026-01-01 --risk-pct 0.5
```

Results are written to `screener/data/backtest/` as JSON + CSV (trade-by-trade).
That directory is generated output and is git-ignored; the summary lives below.

### Results on the committed cache

Window: **2025-11-28 → 2026-10-23** (the 57-week warmup consumes most of the
~2 years of cached daily bars). Universe: **514** S&P 500 symbols.

| Metric | Product model (pivot / close) | Conservative (close / intraweek) |
| --- | --- | --- |
| Trades | 122 | 127 |
| Win rate | 36.07% | 17.32% |
| Expectancy | **+0.62 R** | **−0.221 R** |
| Avg winner / loser | 3.44 R / −0.97 R | 2.74 R / −0.84 R |
| Profit factor | 2.00 | 0.68 |
| Total R | +75.62 R | −28.13 R |
| Max drawdown (R) | 60.35 R | 70.98 R |
| Avg hold | 14.3 weeks | 9.1 weeks |
| Exit mix | 62 stop-close, 36 trend-break, 24 open | 100 stop, 14 trend-break, 13 open |
| SPY buy & hold | +11.21% | +11.21% |

### What this actually says

1. **The result is assumption-sensitive, and the spread is the story.** Same
   signals, same stops, different fill assumptions: +0.62 R vs −0.22 R per trade.
   Anyone quoting a single number without the entry/exit assumptions is
   misleading you.
2. **The edge, where it exists, comes from letting winners run.** The profit
   factor is positive only when exits wait for weekly closes; touching stops
   intra-week cuts winners before they mature (avg peak gain 11.4% vs 22.4%).
3. **Trade frequency is high for a weekly system** (≈11 trades/month across 514
   names), which is why the compounded-equity figure (45–50% drawdown) is
   optimistic: it assumes one position at a time while the strategy would hold
   overlapping positions. Use the R-based metrics, not the equity curve.
4. **The sample is short.** 11 months contains one regime. It is not evidence of
   a multi-year edge.

### Known bias, stated plainly

- Universe = **today's** S&P 500 members → **survivorship bias** (delisted and
  removed names are missing). This inflates results.
- ~2 years of daily cache, 57 weeks of warmup → short test window.
- Weekly bars approximate the intra-week path; gap-down exits fill at the open.
- Volume surge uses completed weekly volume; the live scanner projects volume
  mid-week, so live entries can fire earlier than the backtest's.
- No commissions, slippage, dividends, taxes, borrow costs or position-size caps.
- EPS/report-date filters and the earnings warning are not modelled.

Reproduce the table with the two commands above; the numbers are stable for the
committed parquet cache.

### Live tracker: why the closed win rate looks like 0%

The paper tracker (`GET /api/tracker/positions`) closes a trade only when a
weekly close breaks the active stop or the 30-week SMA. There is no profit
target, and `TRAILING_WARNING` (peak ≥ 20% and close below the 10-week SMA) is a
warning, not an exit. In the short live window (2026-10-16 → 2026-12-11) that
means nearly every closed trade is a loss while the open winners carry the P&L:
43 closed at −52.7 R, 80 open at +52.4 R. This is the same trend-following
design that produced the 36% win rate over 11 months above; the difference is
time, not a different rule.

The tracker treats the **first** stop-out as final. Before that fix, 11 names
that had already been stopped out recovered and were re-classified as open,
which flattered total R from −0.3 R to +11.9 R. A profit-taking rule (for
example, exiting on a close below the 10-week SMA after a +20% peak, or scaling
out part of the position) is **not implemented**; validate any change with
`backtest.py` before trusting it.

---

## Forward test

Every scanner run now writes two files:

- `screener/data/latest_signals.json` — the current cache read by the backend.
- `screener/data/history/signals_YYYY-MM-DD.json` — an immutable dated snapshot.

The forward test reads those snapshots and follows each emitted signal with
cached bars using the live lifecycle rules (breakeven lock at +15% peak, exit on
a weekly close below the active stop or 30w SMA).

```bash
python -m screener.src.forward_test
python -m screener.src.forward_test --json-out screener/data/forward_test/latest.json
```

Snapshots are written once per scan date (first write wins) and never
back-filled, so the record cannot be retroactively improved. The first snapshot
is `2026-10-16` (108 signals). As of this commit the cached
bars end `2026-10-23`, so only 4 of those 108 have a completed forward week —
far too few to conclude anything. The value of this tool is that it starts
accruing an **out-of-sample** track record from now on, instead of relying on a
backtest that was fit to the same history.

`--json-out` writes the full per-signal table (status, return, R multiple,
MFE/MAE). Generated reports under `screener/data/forward_test/` are git-ignored.
