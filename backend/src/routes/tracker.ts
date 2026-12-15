/**
 * Paper Trade Tracker — /api/tracker/*
 *
 * The screener keeps one row per tracked breakout in `active_breakout_signals`
 * (entry, initial stop, active stop, latest close, status). This route turns
 * that lifecycle table into per-position P&L so the UI can answer:
 * "which signal made money, which one lost, and how much in R?"
 *
 * It is a paper tracker, not a brokerage ledger: no fills, commissions,
 * slippage, dividends, or partial exits are modelled.
 */

import { Router, Request, Response, NextFunction } from 'express';
import { query } from '../db/pool';
import {
  ApiResponse,
  TrackerData,
  TrackerHighlight,
  TrackerPosition,
  TrackerSummary,
  EntryStatus,
} from '../types';

const router = Router();

interface RawTrackerRow {
  symbol: string;
  name: string | null;
  sector: string | null;
  breakout_date: string;
  entry_price: string;
  initial_stop_loss: string;
  active_stop_loss: string;
  current_price: string;
  peak_gain_pct: string | null;
  current_gain_pct: string | null;
  status: EntryStatus;
  recommended_shares: number | null;
  quality_score: string | null;
  quality_grade: string | null;
  score_badge: string | null;
  exit_date: string | null;
  exit_price: string | null;
  exit_stop: string | null;
  exit_sma30: string | null;
}

const round = (value: number, digits = 2): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const daysBetween = (from: string, to: string): number => {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, Math.round((end - start) / 86_400_000));
};

const highlight = (position: TrackerPosition): TrackerHighlight => ({
  ticker: position.ticker,
  r_multiple: position.r_multiple,
  pnl_dollars: position.pnl_dollars,
  is_closed: position.is_closed,
});

function summarise(positions: TrackerPosition[]): TrackerSummary {
  const open = positions.filter((p) => !p.is_closed);
  const closed = positions.filter((p) => p.is_closed);

  const sum = (rows: TrackerPosition[], pick: (p: TrackerPosition) => number): number =>
    rows.reduce((total, p) => total + pick(p), 0);

  const openR = sum(open, (p) => p.r_multiple ?? 0);
  const realizedR = sum(closed, (p) => p.r_multiple ?? 0);
  const openPnl = sum(open, (p) => p.pnl_dollars);
  const realizedPnl = sum(closed, (p) => p.pnl_dollars);

  const winners = closed.filter((p) => (p.r_multiple ?? 0) > 0);
  const losers = closed.filter((p) => (p.r_multiple ?? 0) <= 0);
  const grossWin = sum(winners, (p) => p.r_multiple ?? 0);
  const grossLoss = Math.abs(sum(losers, (p) => p.r_multiple ?? 0));

  const sortedByR = [...positions].sort(
    (a, b) => (b.r_multiple ?? -Infinity) - (a.r_multiple ?? -Infinity),
  );

  return {
    total: positions.length,
    open_count: open.length,
    closed_count: closed.length,
    open_r: round(openR),
    realized_r: round(realizedR),
    total_r: round(openR + realizedR),
    open_pnl: round(openPnl),
    realized_pnl: round(realizedPnl),
    total_pnl: round(openPnl + realizedPnl),
    in_profit_count: positions.filter((p) => (p.r_multiple ?? 0) > 0).length,
    in_loss_count: positions.filter((p) => (p.r_multiple ?? 0) <= 0).length,
    win_rate: closed.length > 0 ? round((winners.length / closed.length) * 100, 1) : null,
    avg_win_r: winners.length > 0 ? round(grossWin / winners.length) : null,
    avg_loss_r: losers.length > 0 ? round(-grossLoss / losers.length) : null,
    profit_factor: grossLoss > 0 ? round(grossWin / grossLoss) : null,
    best: sortedByR.length > 0 ? highlight(sortedByR[0]) : null,
    worst: sortedByR.length > 0 ? highlight(sortedByR[sortedByR.length - 1]) : null,
  };
}

// ---------------------------------------------------------------------------
// GET /api/tracker/positions
// ---------------------------------------------------------------------------
router.get(
  '/positions',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const statusFilter = ((req.query.status as string) || 'all').toLowerCase();
      const search = ((req.query.search as string) || '').trim().toLowerCase();
      const sector = ((req.query.sector as string) || '').trim();
      const sortBy = (req.query.sort_by as string) || 'r_multiple';
      const order = ((req.query.order as string) || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';

      const asOfResult = await query<{ as_of: string | null }>(
        `SELECT to_char(MAX(scan_date), 'YYYY-MM-DD') AS as_of FROM screener_signals`,
      );
      const asOf =
        asOfResult.rows[0]?.as_of ?? new Date().toISOString().slice(0, 10);

      const result = await query<RawTrackerRow>(
        `SELECT
           a.symbol,
           st.name,
           st.sector,
           to_char(a.breakout_date, 'YYYY-MM-DD') AS breakout_date,
           a.entry_price,
           a.initial_stop_loss,
           a.active_stop_loss,
           a.current_price,
           a.peak_gain_pct,
           a.current_gain_pct,
           a.status,
           a.recommended_shares,
           a.quality_score,
           a.quality_grade,
           a.score_badge,
           to_char(exit.scan_date, 'YYYY-MM-DD') AS exit_date,
           exit.exit_price,
           exit.exit_stop,
           exit.exit_sma30
         FROM active_breakout_signals a
         LEFT JOIN stocks st ON st.ticker = a.symbol
         LEFT JOIN LATERAL (
           SELECT s.scan_date, s.weekly_close AS exit_price,
                  s.active_stop_loss AS exit_stop, s.sma_30w AS exit_sma30
           FROM screener_signals s
           WHERE s.ticker = a.symbol
             AND s.scan_date >= a.breakout_date
             AND s.entry_status = 'STOPPED_OUT'
           ORDER BY s.scan_date ASC
           LIMIT 1
         ) exit ON TRUE
         ORDER BY a.current_gain_pct DESC NULLS LAST, a.symbol`,
      );

      const positions: TrackerPosition[] = result.rows.map((row) => {
        const entry = Number(row.entry_price);
        const initialStop = Number(row.initial_stop_loss);
        const activeStop = Number(row.active_stop_loss);
        const currentPrice = Number(row.current_price);
        // A stop-out is a trade event, not a snapshot: once a weekly close
        // breaks the stop (or the 30w trend), the trade is closed even if the
        // price later recovers and the screener re-classifies the row.
        const isClosed = row.exit_date != null;
        const exitPrice = isClosed ? Number(row.exit_price ?? currentPrice) : null;
        const exitStop = row.exit_stop != null ? Number(row.exit_stop) : activeStop;
        const exitReason = isClosed
          ? (exitPrice as number) < exitStop
            ? 'STOP_LOSS'
            : 'TREND_BREAK'
          : null;
        const markPrice = isClosed ? (exitPrice as number) : currentPrice;
        const riskPerShare = entry - initialStop;

        let shares = Number(row.recommended_shares ?? 0);
        if (!Number.isFinite(shares) || shares <= 0) {
          // Fallback to the screener's default: $10k portfolio, 1% risk, 20% cap.
          const byRisk = riskPerShare > 0 ? Math.floor(100 / riskPerShare) : 0;
          const byCap = Math.floor(2000 / Math.max(currentPrice, 0.01));
          shares = Math.max(0, Math.min(byRisk, byCap));
        }

        const pnlPerShare = markPrice - entry;
        const pnlDollars = shares * pnlPerShare;
        const rMultiple = riskPerShare > 0 ? pnlPerShare / riskPerShare : null;
        const daysHeld = daysBetween(row.breakout_date, isClosed && row.exit_date ? row.exit_date : asOf);

        return {
          ticker: row.symbol,
          name: row.name,
          sector: row.sector,
          status: isClosed ? 'STOPPED_OUT' : row.status,
          current_status: row.status,
          is_closed: isClosed,
          breakout_date: row.breakout_date,
          entry_price: round(entry, 4),
          initial_stop_loss: round(initialStop, 4),
          active_stop_loss: round(activeStop, 4),
          current_price: round(currentPrice, 4),
          mark_price: round(markPrice, 4),
          exit_date: isClosed ? row.exit_date : null,
          exit_price: exitPrice != null ? round(exitPrice, 4) : null,
          exit_reason: exitReason,
          shares,
          pnl_dollars: round(pnlDollars),
          pnl_pct: entry > 0 ? round((pnlPerShare / entry) * 100) : 0,
          risk_per_share: round(riskPerShare, 4),
          r_multiple: rMultiple != null ? round(rMultiple, 2) : null,
          peak_gain_pct: round(Number(row.peak_gain_pct ?? 0), 2),
          days_held: daysHeld,
          quality_score: row.quality_score != null ? Number(row.quality_score) : null,
          quality_grade: row.quality_grade,
          score_badge: row.score_badge,
        };
      });

      const summary = summarise(positions);

      let filtered = positions;
      if (statusFilter === 'open') filtered = filtered.filter((p) => !p.is_closed);
      if (statusFilter === 'closed') filtered = filtered.filter((p) => p.is_closed);
      if (sector) filtered = filtered.filter((p) => p.sector === sector);
      if (search) {
        filtered = filtered.filter(
          (p) =>
            p.ticker.toLowerCase().includes(search) ||
            (p.name ? p.name.toLowerCase().includes(search) : false),
        );
      }

      const sortValue = (p: TrackerPosition): number | string => {
        switch (sortBy) {
          case 'pnl_dollars':
            return p.pnl_dollars;
          case 'pnl_pct':
            return p.pnl_pct;
          case 'days_held':
            return p.days_held;
          case 'peak_gain_pct':
            return p.peak_gain_pct;
          case 'breakout_date':
            return p.breakout_date;
          case 'ticker':
            return p.ticker;
          case 'entry_price':
            return p.entry_price;
          case 'r_multiple':
          default:
            return p.r_multiple ?? (order === 'asc' ? Infinity : -Infinity);
        }
      };

      filtered = [...filtered].sort((a, b) => {
        const va = sortValue(a);
        const vb = sortValue(b);
        if (typeof va === 'string' || typeof vb === 'string') {
          return order === 'asc'
            ? String(va).localeCompare(String(vb))
            : String(vb).localeCompare(String(va));
        }
        return order === 'asc' ? va - vb : vb - va;
      });

      const data: TrackerData = {
        as_of: asOf,
        data_source: positions.length > 0 ? 'live' : 'empty',
        summary,
        positions: filtered,
      };

      const response: ApiResponse<TrackerData> = { success: true, data };
      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

export default router;
