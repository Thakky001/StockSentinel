/**
 * TypeScript interface definitions for StockSentinel backend.
 *
 * All interfaces are derived from the PostgreSQL schema defined in db/init.sql
 * and the API contracts documented in PROJECT.md.
 *
 * Column name mapping notes (schema → TypeScript):
 * - screener_signals.weekly_close  ← used as close_price in API responses
 * - screener_signals.entry_status  ← used as status in chart metrics
 * - screener_signals.current_price ← the latest price at scan time
 */

// ---------------------------------------------------------------------------
// Database Row Types (match init.sql column names exactly)
// ---------------------------------------------------------------------------

/** Matches the `stocks` table */
export interface StockInfo {
  ticker: string;
  name: string;
  exchange: string | null;
  sector: string | null;
  industry: string | null;
  market_cap: number | null;
  is_active: boolean;
  in_russell3000: boolean;
  in_sp1500: boolean;
  created_at: string;
  updated_at: string;
}

export type EntryStatus =
  | 'IN_BUY_ZONE'
  | 'EXTENDED'
  | 'PROFIT_RUN'
  | 'TRAILING_WARNING'
  | 'BELOW_ENTRY'
  | 'STOPPED_OUT';

export type MarketRegime = 'BULL_MARKET' | 'CAUTION_MARKET' | 'BEAR_MARKET';

/**
 * Where the served data came from:
 * - live: PostgreSQL screener_signals
 * - file: screener/data/latest_signals.json (offline / no-DB mode)
 * - mock: compiled demo fixture (NOT real market data)
 */
export type DataSource = 'live' | 'file' | 'mock';

/** Matches the `scan_jobs` table */
export interface ScanJob {
  id: number;
  job_type: string;
  /** PENDING | RUNNING | COMPLETED | FAILED */
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  started_at: string;
  completed_at: string | null;
  tickers_total: number;
  tickers_processed: number;
  tickers_failed: number;
  signals_found: number;
  error_message: string | null;
  telegram_alert_sent: boolean;
  market_regime?: MarketRegime | string | null;
  created_at: string;
}

export interface ScoreBreakdown {
  mrs_pts: number;
  vol_pts: number;
  entry_pts: number;
  tightness_pts: number;
  closing_range_pct: number;
  penalty_pts: number;
  penalty_reasons: string[];
}

/** Matches the `screener_signals` table */
export interface ScreenerSignal {
  id: number;
  scan_id: number | null;
  scan_date: string;
  ticker: string;

  // Price / Pivot fields
  entry_price: number;
  max_buy_price: number;
  current_price: number;
  close_price?: number;
  stop_loss_price: number;
  diff_pct: number;

  /** IN_BUY_ZONE | EXTENDED | PROFIT_RUN | TRAILING_WARNING | BELOW_ENTRY | STOPPED_OUT */
  entry_status: EntryStatus;
  status?: EntryStatus;

  // Weinstein / Volume indicators
  volume_surge_ratio: number;
  mrs_score: number;
  sma_30w: number;
  sma_30w_slope: number;
  prior_resistance_35w: number;
  weekly_close: number;
  weekly_volume: number;
  avg_volume_10w: number;
  stage: string;

  // V2 & V2.1 Mathematical Enhancements
  sma_10w?: number | null;
  base_tightness_pct?: number | null;
  atr_14w?: number | null;
  market_regime?: MarketRegime | string | null;
  recommended_shares?: number | null;
  active_stop_loss?: number | null;
  highest_price_since_entry?: number | null;
  peak_gain_pct?: number | null;
  current_gain_pct?: number | null;
  earnings_warning?: string | null;

  // Latest daily-bar price (may be newer than scan_date). Display only —
  // never feed these into status/score/stop calculations.
  latest_price?: number | null;
  latest_bar_date?: string | null;
  /** Percent change from the scan's weekly close to latest_price. */
  change_since_scan_pct?: number | null;

  quality_score?: number | null;
  quality_grade?: string | null;
  initial_breakout_score?: number | null;
  current_action_score?: number | null;
  score_badge?: string | null;
  score_breakdown?: ScoreBreakdown | null;

  created_at: string;

  // Joined from stocks table (may be null if stock row missing)
  name?: string | null;
  sector?: string | null;
  industry?: string | null;
  market_cap?: number | null;
}

/** Matches one row from the `stock_daily_bars` table */
export interface DailyBar {
  ticker: string;
  trade_date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  adj_close: number;
  volume: number;
}

// ---------------------------------------------------------------------------
// API Response Types (as specified in PROJECT.md §3 Interface Contracts)
// ---------------------------------------------------------------------------

/**
 * Candlestick bar formatted for TradingView Lightweight Charts.
 * `time` is an ISO-8601 date string (YYYY-MM-DD).
 */
export interface CandlestickBar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** Single-value series point (SMA line, etc.) */
export interface SeriesPoint {
  time: string;
  value: number;
}

/** Volume histogram bar including colour coding */
export interface VolumeBar {
  time: string;
  value: number;
  /** Green when close >= open (up bar), red otherwise (down bar) */
  color: string;
}

/** Key price-level metrics used to draw price lines on the chart */
export interface ChartMetrics {
  entry_price: number;
  max_buy_price: number;
  stop_loss_price: number;
  /** entry_status from screener_signals */
  status: string;
  /** weekly_close from the latest screener signal */
  close_price: number;
}

/**
 * Full chart payload returned by GET /api/stock/:ticker/chart.
 * All arrays are sorted by ascending `time`.
 */
export interface ChartData {
  ticker: string;
  company_name: string;
  candlesticks: CandlestickBar[];
  /** 30-week SMA — null values are omitted (only points where sma30 IS NOT NULL) */
  sma30: SeriesPoint[];
  volume: VolumeBar[];
  metrics: ChartMetrics;
}

// ---------------------------------------------------------------------------
// Generic API Envelope
// ---------------------------------------------------------------------------

/** Standard error payload included in non-2xx responses */
export interface ApiError {
  code: string;
  message: string;
  /** Optional extra fields (e.g. job_id on 409 Conflict) */
  [key: string]: unknown;
}

/**
 * Generic API response envelope used by all endpoints.
 * On success: { success: true, data: T }
 * On failure: { success: false, error: ApiError }
 */
export type ApiResponse<T> =
  | { success: true; data: T }
  | { success: false; error: ApiError };

// ---------------------------------------------------------------------------
// Paginated Screener List Response
// ---------------------------------------------------------------------------
export interface ScreenerListData {
  scan_date: string;
  market_regime?: MarketRegime | string | null;
  /** Provenance of the returned rows — clients must surface 'mock' loudly. */
  data_source: DataSource;
  /** Age of scan_date in whole days (UTC). */
  scan_age_days: number;
  /** True when scan_age_days > stale_after_days. */
  is_stale: boolean;
  stale_after_days: number;
  total: number;
  page: number;
  limit: number;
  total_pages: number;
  /** Counts per entry_status for the current date/sector/search filter. */
  status_counts?: Record<string, number>;
  signals: ScreenerSignal[];
}

// ---------------------------------------------------------------------------
// Stock Summary Response
// ---------------------------------------------------------------------------
export interface StockSummaryData {
  ticker: string;
  name: string;
  sector: string | null;
  industry: string | null;
  market_cap: number | null;
  exchange: string | null;
  latest_signal: ScreenerSignal | null;
  latest_daily_bar: DailyBar | null;
  /** 'live' from PostgreSQL, 'mock' when served from the demo fixture. */
  data_source: DataSource;
}

// ---------------------------------------------------------------------------
// Paper Trade Tracker (derived from active_breakout_signals)
// ---------------------------------------------------------------------------

/** One tracked breakout position, open or already stopped out. */
export interface TrackerPosition {
  ticker: string;
  name: string | null;
  sector: string | null;
  /** Trade status: STOPPED_OUT once the trade has been closed, even if the price later recovers. */
  status: EntryStatus;
  /** Latest screener status, which can differ from `status` after a recovered stop-out. */
  current_status: EntryStatus;
  is_closed: boolean;
  breakout_date: string;
  entry_price: number;
  initial_stop_loss: number;
  active_stop_loss: number;
  current_price: number;
  /** Price used for P&L: exit price when closed, latest close when open. */
  mark_price: number;
  exit_date: string | null;
  exit_price: number | null;
  /** Why the trade closed: stop-loss or 30-week trend break. */
  exit_reason: 'STOP_LOSS' | 'TREND_BREAK' | null;
  shares: number;
  pnl_dollars: number;
  pnl_pct: number;
  risk_per_share: number;
  r_multiple: number | null;
  peak_gain_pct: number;
  days_held: number;
  quality_score: number | null;
  quality_grade: string | null;
  score_badge: string | null;
}

export interface TrackerHighlight {
  ticker: string;
  r_multiple: number | null;
  pnl_dollars: number;
  is_closed: boolean;
}

export interface TrackerSummary {
  total: number;
  open_count: number;
  closed_count: number;
  open_r: number;
  realized_r: number;
  total_r: number;
  open_pnl: number;
  realized_pnl: number;
  total_pnl: number;
  in_profit_count: number;
  in_loss_count: number;
  win_rate: number | null;
  avg_win_r: number | null;
  avg_loss_r: number | null;
  profit_factor: number | null;
  best: TrackerHighlight | null;
  worst: TrackerHighlight | null;
}

export interface TrackerData {
  as_of: string;
  data_source: 'live' | 'empty';
  summary: TrackerSummary;
  positions: TrackerPosition[];
}
