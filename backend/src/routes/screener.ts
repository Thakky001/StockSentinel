/**
 * Screener routes — /api/screener/*
 *
 * Endpoints:
 *   GET  /api/screener/latest   — paginated, filtered list of the latest signals
 *   GET  /api/screener/dates    — list of distinct scan dates (last 52)
 *   GET  /api/screener/status   — latest scan_jobs row
 *   POST /api/screener/trigger  — spawn Python screener with process lock
 */

import fs from 'fs';
import path from 'path';
import { Router, Request, Response, NextFunction } from 'express';
import { query } from '../db/pool';
import { ScreenerSignal, ApiResponse, ScreenerListData, DataSource } from '../types';
import { getRunningJobId, getLatestJob, runScreener } from '../services/screenerRunner';
import { MOCK_DATES, MOCK_SIGNALS } from '../db/mockDb';
import { computeFreshness, toDateOnlyString } from '../utils/freshness';

const router = Router();

/**
 * Loads the latest screened signals from the local JSON persistence file.
 * Used when PostgreSQL is offline or when running in standalone mode.
 */
function loadLatestSignalsFromFile(): { scan_date: string; market_regime?: string; signals: ScreenerSignal[] } | null {
  const jsonPaths = [
    path.resolve('/app/screener/data/latest_signals.json'),
    path.resolve(__dirname, '../../../screener/data/latest_signals.json'),
    path.resolve(__dirname, '../../screener/data/latest_signals.json'),
    path.resolve(process.cwd(), 'screener/data/latest_signals.json'),
    path.resolve(process.cwd(), '../screener/data/latest_signals.json'),
  ];

  for (const p of jsonPaths) {
    if (fs.existsSync(p)) {
      try {
        const raw = fs.readFileSync(p, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.signals) && parsed.signals.length > 0) {
          return {
            scan_date: toDateOnlyString(parsed.scan_date ?? '2026-10-16'),
            market_regime: parsed.market_regime ?? 'CAUTION_MARKET',
            signals: parsed.signals,
          };
        }
      } catch (err) {
        console.warn(`[Screener] Failed to parse ${p}:`, err);
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Whitelist of columns that are safe to use in ORDER BY to prevent SQL injection
// ---------------------------------------------------------------------------
const SORT_COLUMN_MAP: Record<string, string> = {
  quality_score: 's.quality_score',
  quality_grade: 's.quality_grade',
  mrs_score: 's.mrs_score',
  diff_pct: 's.diff_pct',
  entry_price: 's.entry_price',
  max_buy_price: 's.max_buy_price',
  stop_loss_price: 's.stop_loss_price',
  volume_surge_ratio: 's.volume_surge_ratio',
  sma_30w: 's.sma_30w',
  sma_30w_slope: 's.sma_30w_slope',
  sma_10w: 's.sma_10w',
  base_tightness_pct: 's.base_tightness_pct',
  atr_14w: 's.atr_14w',
  weekly_close: 's.weekly_close',
  close_price: 's.current_price',
  current_price: 's.current_price',
  status: 's.entry_status',
  entry_status: 's.entry_status',
  scan_date: 's.scan_date',
  ticker: 's.ticker',
  market_cap: 'st.market_cap',
  recommended_shares: 's.recommended_shares',
  peak_gain_pct: 's.peak_gain_pct',
  highest_price_since_entry: 's.highest_price_since_entry',
  earnings_warning: 's.earnings_warning',
};

// ---------------------------------------------------------------------------
// GET /api/screener/latest
// ---------------------------------------------------------------------------
router.get(
  '/latest',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // ---- Parse & validate query params ----
      const dateParam = (req.query.date as string) || null;
      const sector = (req.query.sector as string) || null;
      const status = (req.query.status as string) || null;
      const search = (req.query.search as string) || null;

      // Sort validation — default quality_score DESC
      const sortByRaw = (req.query.sort_by as string) || 'quality_score';
      const sortColumn = Object.prototype.hasOwnProperty.call(SORT_COLUMN_MAP, sortByRaw)
        ? SORT_COLUMN_MAP[sortByRaw]
        : 's.quality_score';

      const orderRaw = ((req.query.order as string) || 'DESC').toUpperCase();
      const order = orderRaw === 'ASC' ? 'ASC' : 'DESC';

      const pageRaw = parseInt((req.query.page as string) || '1', 10);
      const page = Math.max(1, isNaN(pageRaw) ? 1 : pageRaw);
      const limitRaw = parseInt((req.query.limit as string) || '50', 10);
      const limit = Math.min(200, Math.max(1, isNaN(limitRaw) ? 50 : limitRaw));
      const offset = (page - 1) * limit;

      let signals: ScreenerSignal[] = [];
      let total = 0;
      let scanDate = dateParam ?? new Date().toISOString().slice(0, 10);
      let dataSource: DataSource = 'live';
      let dbReachable = false;
      let dbHasAnySignals = false;
      let marketRegimeFromDb: string | null = null;
      let statusCounts: Record<string, number> = {};

      try {
        const sql = `
          WITH latest_date AS (
            SELECT COALESCE($1::date, MAX(scan_date)) AS scan_date
            FROM screener_signals
          )
          SELECT
            s.id,
            s.scan_id,
            to_char(s.scan_date, 'YYYY-MM-DD') AS scan_date,
            s.ticker,
            st.name,
            st.sector,
            st.industry,
            st.market_cap,
            s.entry_price,
            s.max_buy_price,
            s.current_price,
            s.current_price AS close_price,
            s.stop_loss_price,
            s.diff_pct,
            s.entry_status,
            s.entry_status AS status,
            s.volume_surge_ratio,
            s.mrs_score,
            COALESCE(s.quality_score, 0.0) AS quality_score,
            COALESCE(s.quality_grade, 'B') AS quality_grade,
            s.sma_30w,
            s.sma_30w_slope,
            s.prior_resistance_35w,
            s.weekly_close,
            s.weekly_volume,
            s.avg_volume_10w,
            s.stage,
            s.sma_10w,
            s.base_tightness_pct,
            s.atr_14w,
            s.market_regime,
            s.recommended_shares,
            s.active_stop_loss,
            s.highest_price_since_entry,
            s.peak_gain_pct,
            s.earnings_warning,
            s.created_at,
            COUNT(*) OVER() AS total_count
          FROM screener_signals s
          LEFT JOIN stocks st ON s.ticker = st.ticker
          JOIN latest_date ld ON s.scan_date = ld.scan_date
            WHERE ($2::text IS NULL OR st.sector = $2)
            AND (
              $3::text IS NULL
              OR ($3::text = 'ACTIONABLE'
                  AND s.entry_status IN ('IN_BUY_ZONE', 'PROFIT_RUN', 'TRAILING_WARNING'))
              OR s.entry_status = $3
            )
            AND ($4::text IS NULL
                 OR s.ticker ILIKE '%' || $4 || '%'
                 OR st.name  ILIKE '%' || $4 || '%')
          ORDER BY ${sortColumn} ${order} NULLS LAST, s.quality_score DESC NULLS LAST, s.mrs_score DESC
          LIMIT $5 OFFSET $6
        `;

        const result = await query<ScreenerSignal & { total_count: string; market_regime?: string }>(sql, [
          dateParam,
          sector,
          status,
          search,
          limit,
          offset,
        ]);
        dbReachable = true;

        if (result.rows.length > 0) {
          dbHasAnySignals = true;
          total = parseInt(result.rows[0].total_count, 10);
          scanDate = toDateOnlyString(result.rows[0].scan_date ?? scanDate);
          signals = result.rows.map(({ total_count: _, ...row }) => ({
            ...row,
            quality_score: row.quality_score != null ? Number(row.quality_score) : null,
            initial_breakout_score: row.initial_breakout_score != null ? Number(row.initial_breakout_score) : null,
            current_action_score: row.current_action_score != null ? Number(row.current_action_score) : null,
            entry_price: Number(row.entry_price),
            max_buy_price: Number(row.max_buy_price),
            current_price: Number(row.current_price ?? row.weekly_close),
            stop_loss_price: Number(row.stop_loss_price),
            diff_pct: Number(row.diff_pct),
            volume_surge_ratio: Number(row.volume_surge_ratio),
            mrs_score: Number(row.mrs_score),
            sma_30w: Number(row.sma_30w),
            sma_30w_slope: Number(row.sma_30w_slope),
            weekly_close: Number(row.weekly_close),
            peak_gain_pct: row.peak_gain_pct != null ? Number(row.peak_gain_pct) : null,
            base_tightness_pct: row.base_tightness_pct != null ? Number(row.base_tightness_pct) : null,
            atr_14w: row.atr_14w != null ? Number(row.atr_14w) : null,
          }));
        } else {
          // The main query succeeded but matched nothing. Distinguish:
          //   - DB has no scan data at all  -> fall back to file/mock below
          //   - filters matched nothing    -> return an honest empty page
          const metaResult = await query<{
            overall_count: string;
            total: string;
            scan_date: string | null;
            market_regime: string | null;
          }>(
            `SELECT
               COUNT(*)::int AS overall_count,
               COUNT(*) FILTER (WHERE $1::date IS NULL OR scan_date = $1::date)::int AS total,
               to_char(COALESCE($1::date, MAX(scan_date)), 'YYYY-MM-DD') AS scan_date,
               (SELECT market_regime FROM screener_signals ORDER BY scan_date DESC LIMIT 1) AS market_regime
             FROM screener_signals`,
            [dateParam],
          );
          const meta = metaResult.rows[0];
          dbHasAnySignals = parseInt(meta?.overall_count ?? '0', 10) > 0;
          total = parseInt(meta?.total ?? '0', 10);
          if (meta?.scan_date) scanDate = toDateOnlyString(meta.scan_date);
          marketRegimeFromDb = meta?.market_regime ?? null;
        }

        // Per-status counts for the chip bar. Deliberately ignores the status
        // filter (so every chip shows its own total) but honours date/sector/search.
        if (dbHasAnySignals) {
          try {
            const countsResult = await query<{ status: string; count: string }>(
              `SELECT s.entry_status AS status, COUNT(*)::int AS count
               FROM screener_signals s
               LEFT JOIN stocks st ON s.ticker = st.ticker
               WHERE s.scan_date = COALESCE($1::date, (SELECT MAX(scan_date) FROM screener_signals))
                 AND ($2::text IS NULL OR st.sector = $2)
                 AND ($3::text IS NULL
                      OR s.ticker ILIKE '%' || $3 || '%'
                      OR st.name  ILIKE '%' || $3 || '%')
               GROUP BY s.entry_status`,
              [dateParam, sector, search],
            );
            statusCounts = countsResult.rows.reduce<Record<string, number>>((acc, row) => {
              acc[row.status] = parseInt(row.count, 10);
              return acc;
            }, {});
          } catch (countErr: any) {
            console.warn('[Screener /latest] Status count notice:', countErr?.message);
          }
        }
      } catch (dbErr: any) {
        if (!dbErr?.message?.includes('Database offline')) {
          console.warn('[Screener /latest] Database notice:', dbErr?.message);
        }
      }

      let marketRegime: any = signals[0]?.market_regime ?? marketRegimeFromDb;

      // Fall back to the local JSON cache (then demo fixtures) ONLY when the
      // database is unreachable or contains no scan data at all. A filter that
      // matches zero rows must stay empty instead of showing unrelated signals.
      if (!dbReachable || !dbHasAnySignals) {
        const fileData = loadLatestSignalsFromFile();
        const baseSignals = fileData ? fileData.signals : MOCK_SIGNALS;
        dataSource = fileData ? 'file' : 'mock';
        if (fileData) {
          scanDate = toDateOnlyString(fileData.scan_date);
          marketRegime = fileData.market_regime ?? marketRegime;
        }

        let filtered = [...baseSignals];
        if (sector) filtered = filtered.filter((s) => s.sector === sector);
        if (search) {
          const q = search.toLowerCase();
          filtered = filtered.filter((s) => s.ticker.toLowerCase().includes(q) || (s.name ? s.name.toLowerCase().includes(q) : false));
        }

        // Counts are computed before applying the status filter so every chip
        // keeps its own total while date/sector/search stay applied.
        statusCounts = filtered.reduce<Record<string, number>>((acc, s) => {
          const key = s.entry_status ?? 'UNKNOWN';
          acc[key] = (acc[key] ?? 0) + 1;
          return acc;
        }, {});

        if (status) {
          const actionable = ['IN_BUY_ZONE', 'PROFIT_RUN', 'TRAILING_WARNING'];
          filtered =
            status === 'ACTIONABLE'
              ? filtered.filter((s) => actionable.includes(s.entry_status))
              : filtered.filter((s) => s.entry_status === status);
        }

        // Apply sorting to signals
        filtered.sort((a, b) => {
          let valA: any = (a as any)[sortByRaw];
          let valB: any = (b as any)[sortByRaw];
          if (sortByRaw === 'close_price') {
            valA = a.current_price ?? a.weekly_close;
            valB = b.current_price ?? b.weekly_close;
          } else if (sortByRaw === 'status') {
            valA = a.entry_status;
            valB = b.entry_status;
          }
          if (valA === undefined || valA === null) valA = order === 'ASC' ? Infinity : -Infinity;
          if (valB === undefined || valB === null) valB = order === 'ASC' ? Infinity : -Infinity;
          if (typeof valA === 'string' && typeof valB === 'string') {
            return order === 'ASC' ? valA.localeCompare(valB) : valB.localeCompare(valA);
          }
          return order === 'ASC' ? Number(valA) - Number(valB) : Number(valB) - Number(valA);
        });

        total = filtered.length;
        if (!fileData) {
          scanDate = MOCK_DATES[0];
        }
        signals = filtered.slice(offset, offset + limit);
      }

      if (!marketRegime) {
        marketRegime = 'CAUTION_MARKET';
      }

      // Latest daily close per ticker — display-only context that tells the user
      // how stale the row is. Never used for entry/stop/status math.
      const latestBarByTicker = new Map<string, { close: number; barDate: string }>();
      if (dataSource === 'live' && signals.length > 0) {
        try {
          const tickers = signals.map((s) => s.ticker);
          const barResult = await query<{ ticker: string; latest_bar_date: string; close: string }>(
            `SELECT DISTINCT ON (ticker)
               ticker,
               to_char(trade_date, 'YYYY-MM-DD') AS latest_bar_date,
               close
             FROM stock_daily_bars
             WHERE ticker = ANY($1::text[])
             ORDER BY ticker, trade_date DESC`,
            [tickers],
          );
          for (const row of barResult.rows) {
            latestBarByTicker.set(row.ticker, {
              close: Number(row.close),
              barDate: row.latest_bar_date,
            });
          }
        } catch (barErr: any) {
          console.warn('[Screener /latest] Latest bar notice:', barErr?.message);
        }
      }

      // Normalize all signals so both close_price & current_price, status & entry_status are always present
      const normalizedSignals = signals.map((s: any) => {
        const scanDay = toDateOnlyString(s.scan_date);
        const weeklyClose = Number(s.weekly_close ?? s.current_price ?? s.close_price ?? 0);
        const bar = latestBarByTicker.get(s.ticker);
        const useBar = Boolean(bar && bar.barDate && scanDay && bar.barDate >= scanDay);
        const latestPrice = useBar && bar ? bar.close : Number(s.current_price ?? weeklyClose);
        const changeSinceScan =
          useBar && weeklyClose > 0
            ? ((latestPrice - weeklyClose) / weeklyClose) * 100
            : 0;

        return {
          ...s,
          scan_date: scanDay,
          close_price: Number(s.close_price ?? s.current_price ?? s.weekly_close ?? 0),
          current_price: Number(s.current_price ?? s.weekly_close ?? s.close_price ?? 0),
          latest_price: latestPrice,
          latest_bar_date: useBar && bar ? bar.barDate : scanDay || null,
          change_since_scan_pct: Number.isFinite(changeSinceScan) ? changeSinceScan : null,
          status: s.status ?? s.entry_status ?? 'IN_BUY_ZONE',
          entry_status: s.entry_status ?? s.status ?? 'IN_BUY_ZONE',
          sma_10w: s.sma_10w ? Number(s.sma_10w) : null,
          base_tightness_pct: s.base_tightness_pct ? Number(s.base_tightness_pct) : null,
          atr_14w: s.atr_14w ? Number(s.atr_14w) : null,
          quality_score: s.quality_score !== undefined && s.quality_score !== null ? Number(s.quality_score) : 0,
          quality_grade: s.quality_grade ?? 'B',
          initial_breakout_score: s.initial_breakout_score !== undefined && s.initial_breakout_score !== null ? Number(s.initial_breakout_score) : null,
          current_action_score: s.current_action_score !== undefined && s.current_action_score !== null ? Number(s.current_action_score) : null,
          score_badge: s.score_badge ?? null,
          score_breakdown: typeof s.score_breakdown === 'string' ? (() => { try { return JSON.parse(s.score_breakdown); } catch (_) { return null; } })() : (s.score_breakdown ?? null),
          market_regime: s.market_regime ?? marketRegime,
          recommended_shares: s.recommended_shares
            ? Number(s.recommended_shares)
            : (() => {
                const currentP = Number(s.current_price || s.weekly_close || 1);
                const stopP = Number(s.stop_loss_price || currentP * 0.92);
                const riskPerShare = currentP - stopP;
                const maxCapShares = Math.floor(2000 / Math.max(currentP, 0.01));
                if (riskPerShare > 0) {
                  return Math.max(1, Math.min(Math.floor(100 / riskPerShare), maxCapShares));
                }
                return Math.max(1, maxCapShares);
              })(),
        };
      });

      const freshness = computeFreshness(scanDate);
      const responseData: ScreenerListData = {
        scan_date: freshness.scan_date,
        market_regime: marketRegime,
        data_source: dataSource,
        scan_age_days: freshness.scan_age_days,
        is_stale: freshness.is_stale,
        stale_after_days: freshness.stale_after_days,
        total,
        page,
        limit,
        total_pages: Math.max(1, Math.ceil(total / limit)),
        status_counts: statusCounts,
        signals: normalizedSignals,
      };

      const response: ApiResponse<ScreenerListData> = { success: true, data: responseData };
      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

// ---------------------------------------------------------------------------
// GET /api/screener/dates
// ---------------------------------------------------------------------------
router.get(
  '/dates',
  async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      let dates: string[] = [];
      let dataSource: DataSource = 'live';
      try {
        const result = await query<{ scan_date: string }>(
          `SELECT DISTINCT to_char(scan_date, 'YYYY-MM-DD') AS scan_date
           FROM screener_signals
           ORDER BY scan_date DESC
           LIMIT 52`,
        );
        dates = result.rows.map((r) => r.scan_date);
      } catch (dbErr: any) {
        if (!dbErr?.message?.includes('Database offline')) {
          console.warn('[Screener /dates] Database notice:', dbErr?.message);
        }
      }

      if (dates.length === 0) {
        const fileData = loadLatestSignalsFromFile();
        if (fileData?.scan_date) {
          dates = [fileData.scan_date];
          dataSource = 'file';
        } else {
          dates = MOCK_DATES;
          dataSource = 'mock';
        }
      }

      const response: ApiResponse<{ dates: string[]; data_source: DataSource }> = {
        success: true,
        data: { dates, data_source: dataSource },
      };
      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

// ---------------------------------------------------------------------------
// GET /api/screener/status
// ---------------------------------------------------------------------------
router.get(
  '/status',
  async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      let latestJob = null;
      let dataSource: DataSource = 'live';
      try {
        latestJob = await getLatestJob();
      } catch (err) {
        // Fallback below
      }

      if (!latestJob) {
        // Never fabricate a completed job: report the absence honestly and
        // only classify the source (file cache vs demo fixtures).
        const fileData = loadLatestSignalsFromFile();
        dataSource = fileData ? 'file' : 'mock';
      }

      const response: ApiResponse<{ latest_job: typeof latestJob; data_source: DataSource }> = {
        success: true,
        data: { latest_job: latestJob, data_source: dataSource },
      };
      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/screener/trigger
// ---------------------------------------------------------------------------
router.post(
  '/trigger',
  async (_req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      // Enforce a single-execution lock: reject if a job is already running
      const runningJobId = await getRunningJobId();
      if (runningJobId !== null) {
        res.status(409).json({
          success: false,
          error: {
            code: 'JOB_ALREADY_RUNNING',
            message: `มีงานสแกนหุ้นกำลังทำงานอยู่แล้ว (Job #${runningJobId}) กรุณารอให้ระบบสแกนเสร็จสิ้นก่อนเริ่มสแกนใหม่`,
            job_id: runningJobId,
          },
        });
        return;
      }

      // Spawn the screener subprocess (returns immediately with job_id)
      const result = await runScreener();

      const response: ApiResponse<typeof result> = { success: true, data: result };
      res.status(202).json(response);
    } catch (err) {
      console.error('[Screener /trigger] Failed to trigger scan:', err);
      res.status(500).json({
        success: false,
        error: {
          code: 'TRIGGER_FAILED',
          message: (err as Error).message || 'เกิดข้อผิดพลาดในการเริ่มสแกนหุ้น กรุณาลองใหม่อีกครั้งในครู่หนึ่ง',
        },
      });
    }
  },
);

export default router;
