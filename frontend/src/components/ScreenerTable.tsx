/**
 * ScreenerTable – Responsive, sortable data table for Stan Weinstein Stage 2 breakouts.
 *
 * Two densities:
 *  - simple: ticker, latest price, score, entry, stop, size, status, actions
 *  - detail: all Weinstein diagnostics (sector, tightness, ATR, MRS, slope…)
 *
 * Below md the table is replaced by per-stock cards so the dashboard stays
 * readable on a phone instead of requiring a 17-column horizontal scroll.
 */

import React from 'react';
import type { ScreenerSignal } from '../types/index.ts';
import StatusBadge from './StatusBadge.tsx';
import { formatDayMonth } from '../utils/dateFormat.ts';

export type ScreenerViewMode = 'simple' | 'detail';

interface ScreenerTableProps {
  signals: ScreenerSignal[];
  loading: boolean;
  sortBy: string;
  order: 'asc' | 'desc';
  portfolioSize?: number;
  riskPct?: number;
  viewMode?: ScreenerViewMode;
  onSortChange: (column: string) => void;
  onOpenChart: (ticker: string) => void;
  onOpenCalculator?: (entry: number, stop: number) => void;
  isWatchlisted: (ticker: string) => boolean;
  onToggleWatchlist: (signal: ScreenerSignal) => void;
}

interface ColumnDef {
  key: string;
  label: string;
  hint?: string;
  align?: 'left' | 'right' | 'center';
  sortable?: boolean;
}

const SIMPLE_COLUMNS: ColumnDef[] = [
  { key: 'watchlist', label: '⭐', align: 'center', sortable: false },
  { key: 'ticker', label: 'หุ้น / ชื่อบริษัท', align: 'left', sortable: true },
  { key: 'quality_score', label: 'คุณภาพ', align: 'center', sortable: true },
  { key: 'close_price', label: 'ราคาล่าสุด', hint: 'ปิดรายวัน / ณ วันสแกน', align: 'right', sortable: true },
  { key: 'entry_price', label: 'จุดเข้าซื้อ (Pivot)', align: 'right', sortable: true },
  { key: 'stop_loss_price', label: 'Stop Loss', align: 'right', sortable: false },
  { key: 'recommended_shares', label: 'ไม้ซื้อ (หุ้น)', align: 'right', sortable: false },
  { key: 'status', label: 'สถานะโซนซื้อ', align: 'center', sortable: true },
  { key: 'actions', label: 'เครื่องมือ', align: 'center', sortable: false },
];

const DETAIL_COLUMNS: ColumnDef[] = [
  { key: 'watchlist', label: '⭐', align: 'center', sortable: false },
  { key: 'ticker', label: 'หุ้น / ชื่อบริษัท', align: 'left', sortable: true },
  { key: 'quality_score', label: 'คุณภาพ (Score)', align: 'center', sortable: true },
  { key: 'sector', label: 'กลุ่มอุตสาหกรรม', align: 'left', sortable: false },
  { key: 'close_price', label: 'ราคาล่าสุด', hint: 'ปิดรายวัน / ณ วันสแกน', align: 'right', sortable: true },
  { key: 'entry_price', label: 'จุดเข้าซื้อ (Pivot)', align: 'right', sortable: true },
  { key: 'max_buy_price', label: 'เพดานซื้อ (+5%)', align: 'right', sortable: false },
  { key: 'stop_loss_price', label: 'Stop Loss', align: 'right', sortable: false },
  { key: 'base_tightness_pct', label: 'กรอบฐาน 4w', align: 'right', sortable: true },
  { key: 'atr_14w', label: 'ATR (14w)', align: 'right', sortable: true },
  { key: 'recommended_shares', label: 'ไม้ซื้อ (หุ้น)', align: 'right', sortable: false },
  { key: 'diff_pct', label: 'เทียบจุดเข้า %', align: 'right', sortable: true },
  { key: 'status', label: 'สถานะโซนซื้อ', align: 'center', sortable: true },
  { key: 'volume_surge_ratio', label: 'โวลุ่มเข้า (เท่า)', align: 'right', sortable: true },
  { key: 'mrs_score', label: 'Mansfield RS', align: 'right', sortable: true },
  { key: 'sma_30w_slope', label: 'ความชัน 30w', align: 'right', sortable: true },
  { key: 'actions', label: 'เครื่องมือ', align: 'center', sortable: false },
];

/** Subtle row tint so actionable rows stand out without hurting readability. */
const ROW_TONE: Record<string, string> = {
  IN_BUY_ZONE: 'bg-emerald-500/[0.04]',
  PROFIT_RUN: 'bg-sky-500/[0.04]',
  TRAILING_WARNING: 'bg-orange-500/[0.05]',
  EXTENDED: 'bg-amber-500/[0.03]',
  BELOW_ENTRY: '',
  STOPPED_OUT: 'bg-rose-500/[0.03] text-slate-400',
};

function formatPrice(value: number): string {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function computeShares(
  closePrice: number,
  entryPrice: number,
  stopLossPrice: number,
  portfolioSize: number,
  riskPct: number,
): { shares: number; capital: number } {
  const riskAmount = (portfolioSize * riskPct) / 100;
  const actualRiskPerShare = entryPrice - stopLossPrice;
  const maxCapitalAllowed = portfolioSize * 0.2;
  let shares = 0;

  if (actualRiskPerShare > 0) {
    const sharesByRisk = Math.floor(riskAmount / actualRiskPerShare);
    const sharesByCap = Math.floor(maxCapitalAllowed / Math.max(closePrice, 0.01));
    shares = Math.max(0, Math.min(sharesByRisk, sharesByCap));
  } else {
    // Breakeven or trailing stop: risk is covered, cap at 20% portfolio allocation
    shares = Math.max(0, Math.floor(maxCapitalAllowed / Math.max(closePrice, 0.01)));
  }
  return { shares, capital: shares * closePrice };
}

/** Score pill with the 4-pillar breakdown on hover. */
const QualityScoreCell: React.FC<{ sig: ScreenerSignal; showTooltip?: boolean }> = ({
  sig,
  showTooltip = true,
}) => {
  const score = Number(sig.quality_score ?? 0);
  const displayScore = Math.round(score);
  const isTrendLeader =
    sig.score_badge?.includes('Trend Leader') || sig.status === 'PROFIT_RUN';
  const mrsScore = Number(sig.mrs_score ?? 0);
  const volSurge = Number(sig.volume_surge_ratio ?? 0);
  const diffPct = Number(sig.diff_pct ?? 0);

  let grade = sig.quality_grade || (score >= 88 ? 'A+' : score >= 78 ? 'A' : score >= 65 ? 'B' : 'C');
  if (isTrendLeader) {
    grade = sig.quality_grade && ['A+', 'A'].includes(sig.quality_grade) ? sig.quality_grade : 'A+';
  }

  let badgeStyle = 'bg-slate-700/50 text-slate-400 border border-slate-600/50';
  let icon = '⚪';
  let badgeTitle = 'Weak / Extended';

  if (isTrendLeader) {
    badgeStyle = 'bg-amber-500/20 text-amber-300 border border-amber-400/60 font-bold shadow-sm shadow-amber-500/20';
    icon = '🏆';
    badgeTitle = 'Trend Leader';
  } else if (grade === 'A+') {
    badgeStyle = 'bg-purple-500/20 text-purple-300 border border-purple-500/40 font-bold shadow-sm shadow-purple-500/20';
    icon = '💎';
    badgeTitle = 'Prime Leader';
  } else if (grade === 'A') {
    badgeStyle = 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-semibold';
    icon = '🟢';
    badgeTitle = 'Strong Breakout';
  } else if (grade === 'B') {
    badgeStyle = 'bg-amber-500/20 text-amber-300 border border-amber-500/40 font-medium';
    icon = '🟡';
    badgeTitle = 'Moderate / Watch';
  }

  const bd = sig.score_breakdown;

  return (
    <div className="relative group inline-flex items-center justify-center">
      <span
        className={`px-2.5 py-0.5 rounded-full text-xs whitespace-nowrap inline-flex items-center gap-1 font-mono transition-all duration-150 hover:scale-105 ${badgeStyle} ${
          showTooltip ? 'cursor-help' : ''
        }`}
        title={showTooltip ? undefined : `${isTrendLeader ? 'Trend Leader' : badgeTitle} (${grade}) · ${score.toFixed(1)}/100`}
      >
        <span>{icon}</span>
        <span>{displayScore}</span>
        <span className="font-sans font-bold">{isTrendLeader ? 'RUNNER' : grade}</span>
      </span>

      {/* Hover Tooltip (Detailed 4 Pillars & Penalties) */}
      {showTooltip && (
        <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 hidden group-hover:flex flex-col z-50 w-72 bg-slate-900/95 backdrop-blur-md border border-slate-700 rounded-xl p-3 shadow-2xl text-left pointer-events-none animate-fadeIn">
          <div className="flex items-center justify-between border-b border-slate-800 pb-1.5 mb-2">
            <span className="text-xs font-bold text-slate-200 flex items-center gap-1">
              <span>{icon}</span>
              <span>{isTrendLeader ? '🏆 Trend Leader' : `${badgeTitle} (${grade})`}</span>
            </span>
            <span className="text-xs font-mono font-bold text-emerald-400">{score.toFixed(1)} / 100</span>
          </div>

          <div className="space-y-1 text-xs">
            <div className="flex justify-between items-center text-slate-300">
              <span className="text-slate-400">📊 Mansfield RS:</span>
              <span className="font-mono font-medium">
                {bd ? `${bd.mrs_pts} / 35` : `MRS ${mrsScore.toFixed(1)}`}
              </span>
            </div>
            <div className="flex justify-between items-center text-slate-300">
              <span className="text-slate-400">🔊 Volume Surge:</span>
              <span className="font-mono font-medium">
                {bd ? `${bd.vol_pts} / 25` : `${volSurge.toFixed(2)}x`}
              </span>
            </div>
            <div className="flex justify-between items-center text-slate-300">
              <span className="text-slate-400">🎯 Entry Sweet Spot:</span>
              <span className="font-mono font-medium">
                {bd ? `${bd.entry_pts} / 25` : `${diffPct.toFixed(1)}%`}
              </span>
            </div>
            <div className="flex justify-between items-center text-slate-300">
              <span className="text-slate-400">🧱 Base Tightness:</span>
              <span className="font-mono font-medium">
                {bd
                  ? `${bd.tightness_pts} / 15`
                  : `${sig.base_tightness_pct != null ? Number(sig.base_tightness_pct).toFixed(1) : '—'}%`}
              </span>
            </div>
            <div className="flex justify-between items-center text-slate-300 pt-0.5 border-t border-slate-800">
              <span className="text-slate-400">🕯️ Closing Range (CR%):</span>
              <span className="font-mono font-medium text-sky-400">
                {bd?.closing_range_pct !== undefined ? `${bd.closing_range_pct}%` : '—'}
              </span>
            </div>
          </div>

          {isTrendLeader && (
            <div className="mt-2 pt-1.5 border-t border-slate-800 text-[11px] text-amber-300">
              <span>
                🏆 รันเทรนด์กำไรพีค +
                {sig.peak_gain_pct != null ? Number(sig.peak_gain_pct).toFixed(1) : '0.0'}% (คะแนนต้นทุนเบรก:{' '}
                {sig.initial_breakout_score ?? score})
              </span>
            </div>
          )}

          {bd && bd.penalty_reasons && bd.penalty_reasons.length > 0 && (
            <div className="mt-2 pt-1.5 border-t border-rose-900/50 space-y-1">
              <span className="text-[10px] uppercase font-bold tracking-wider text-rose-400 block">
                รายการหักคะแนน ({bd.penalty_pts} pts):
              </span>
              {bd.penalty_reasons.map((r, i) => (
                <div key={i} className="text-[11px] text-rose-300 flex items-center gap-1">
                  <span>⚠️</span>
                  <span>{r}</span>
                </div>
              ))}
            </div>
          )}

          <div className="absolute left-1/2 -bottom-1.5 -translate-x-1/2 w-3 h-3 bg-slate-900 border-r border-b border-slate-700 rotate-45" />
        </div>
      )}
    </div>
  );
};

const ScreenerTable: React.FC<ScreenerTableProps> = ({
  signals,
  loading,
  sortBy,
  order,
  portfolioSize = 10000,
  riskPct = 1.0,
  viewMode = 'simple',
  onSortChange,
  onOpenChart,
  onOpenCalculator,
  isWatchlisted,
  onToggleWatchlist,
}) => {
  if (loading) {
    return (
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-12 text-center shadow-sm">
        <div className="inline-block animate-spin h-8 w-8 border-4 border-blue-500 border-t-transparent rounded-full mb-3" />
        <p className="text-slate-400 text-sm">กำลังโหลดข้อมูลสัญญาณหุ้น Stage 2...</p>
      </div>
    );
  }

  if (signals.length === 0) {
    return (
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-12 text-center shadow-sm">
        <span className="text-4xl mb-3 block">🔍</span>
        <h3 className="text-slate-200 font-semibold text-lg mb-1">ไม่พบหุ้นที่ผ่านเกณฑ์</h3>
        <p className="text-slate-400 text-sm max-w-md mx-auto">
          ไม่พบหุ้นที่เข้าเงื่อนไข Weinstein Stage 2 Breakout ครบทุกข้อสำหรับรอบวันที่นี้และตัวกรองที่เลือก
        </p>
      </div>
    );
  }

  const columns = viewMode === 'detail' ? DETAIL_COLUMNS : SIMPLE_COLUMNS;
  const isDetail = viewMode === 'detail';

  return (
    <>
      {/* ------------------------------------------------------------------ */}
      {/* Desktop / tablet table                                             */}
      {/* ------------------------------------------------------------------ */}
      <div className="hidden md:block bg-slate-800/80 border border-slate-700/80 rounded-xl shadow-sm overflow-hidden">
        <div className="max-h-[72vh] overflow-auto">
          <table className="w-full text-left border-separate border-spacing-0 text-sm">
            <thead className="sticky top-0 z-20">
              <tr className="bg-slate-900 text-slate-400 text-xs uppercase tracking-wider font-semibold">
                {columns.map((col) => {
                  const isCurrentSort = sortBy === col.key;
                  return (
                    <th
                      key={col.key}
                      scope="col"
                      className={`py-3 px-4 select-none bg-slate-900 border-b border-slate-700 ${
                        col.align === 'right'
                          ? 'text-right'
                          : col.align === 'center'
                          ? 'text-center'
                          : 'text-left'
                      } ${col.sortable ? 'cursor-pointer hover:text-slate-200 transition-colors' : ''}`}
                      onClick={() => col.sortable && onSortChange(col.key)}
                    >
                      <div
                        className={`inline-flex flex-col ${
                          col.align === 'right'
                            ? 'items-end'
                            : col.align === 'center'
                            ? 'items-center'
                            : 'items-start'
                        }`}
                      >
                        <span
                          className={`inline-flex items-center gap-1 ${
                            col.align === 'right'
                              ? 'justify-end'
                              : col.align === 'center'
                              ? 'justify-center'
                              : 'justify-start'
                          }`}
                        >
                          <span>{col.label}</span>
                          {col.sortable && isCurrentSort && (
                            <span className="text-blue-400 text-xs font-bold">
                              {order === 'asc' ? '▲' : '▼'}
                            </span>
                          )}
                        </span>
                        {col.hint && (
                          <span className="text-[10px] normal-case tracking-normal font-normal text-slate-500">
                            {col.hint}
                          </span>
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {signals.map((sig) => {
                const watch = isWatchlisted(sig.ticker);
                const closePrice = Number(sig.close_price ?? sig.current_price ?? (sig as any).weekly_close ?? 0);
                const latestPrice = Number(sig.latest_price ?? closePrice);
                const latestBarDate = sig.latest_bar_date ?? sig.scan_date;
                const isNewerBar = Boolean(latestBarDate && sig.scan_date && latestBarDate > sig.scan_date);
                const changeSinceScan = sig.change_since_scan_pct;
                const entryPrice = Number(sig.entry_price ?? 0);
                const maxBuyPrice = Number(sig.max_buy_price ?? 0);
                const stopLossPrice = Number(sig.stop_loss_price ?? 0);
                const diffPct = Number(sig.diff_pct ?? 0);
                const diffPositive = diffPct >= 0;
                const mrsScore = Number(sig.mrs_score ?? 0);
                const mrsPositive = mrsScore > 0;
                const slope = Number(sig.sma_30w_slope ?? 0);
                const slopePositive = slope >= 0;
                const volSurge = Number(sig.volume_surge_ratio ?? 0);
                const statusVal = sig.status ?? (sig as any).entry_status ?? 'IN_BUY_ZONE';
                const { shares, capital } = computeShares(
                  closePrice,
                  entryPrice,
                  stopLossPrice,
                  portfolioSize,
                  riskPct,
                );
                const stopDistancePct =
                  latestPrice > 0 && stopLossPrice > 0
                    ? ((latestPrice - stopLossPrice) / latestPrice) * 100
                    : null;

                return (
                  <tr
                    key={sig.ticker}
                    className={`transition-colors text-slate-200 ${ROW_TONE[statusVal] ?? ''}`}
                  >
                    {/* Watchlist toggle */}
                    <td className="py-3 px-4 text-center border-b border-slate-700/40">
                      <button
                        onClick={() => onToggleWatchlist(sig)}
                        title={watch ? 'ลบออกจาก Watchlist' : 'เพิ่มใน Watchlist'}
                        className="text-lg leading-none hover:scale-125 transition-transform focus:outline-none"
                      >
                        {watch ? '⭐' : '☆'}
                      </button>
                    </td>

                    {/* Ticker & Name */}
                    <td className="py-3 px-4 border-b border-slate-700/40">
                      <div className="font-bold text-slate-100 flex items-center gap-1.5 flex-wrap">
                        <span>{sig.ticker}</span>
                        {sig.earnings_warning && (
                          <span
                            className="px-1.5 py-0.5 text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded font-semibold whitespace-nowrap animate-pulse"
                            title="วันประกาศผลการดำเนินงานใกล้ถึง"
                          >
                            {sig.earnings_warning}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400 truncate max-w-[180px]" title={sig.name}>
                        {sig.name}
                      </div>
                    </td>

                    {/* Quality Score & Grade Badge */}
                    <td className="py-3 px-4 text-center border-b border-slate-700/40">
                      <QualityScoreCell sig={sig} />
                    </td>

                    {/* Sector (detail only) */}
                    {isDetail && (
                      <td className="py-3 px-4 text-xs text-slate-400 border-b border-slate-700/40">
                        <span className="truncate block max-w-[120px]" title={sig.sector}>
                          {sig.sector || '—'}
                        </span>
                      </td>
                    )}

                    {/* Latest close (display only — scan math uses weekly_close) */}
                    <td className="py-3 px-4 text-right font-mono border-b border-slate-700/40">
                      <div className="font-semibold text-slate-100">${formatPrice(latestPrice)}</div>
                      <div className="text-[10px] text-slate-500 font-sans">
                        {isNewerBar ? `ล่าสุด ${formatDayMonth(latestBarDate)}` : `ปิด ${formatDayMonth(latestBarDate)}`}
                      </div>
                      {changeSinceScan != null && Math.abs(changeSinceScan) >= 0.005 && (
                        <div
                          className={`text-[10px] font-semibold ${
                            changeSinceScan >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                          title="เปลี่ยนแปลงจากราคาปิด ณ วันสแกน"
                        >
                          {changeSinceScan >= 0 ? '+' : ''}
                          {changeSinceScan.toFixed(2)}% ตั้งแต่สแกน
                        </div>
                      )}
                    </td>

                    {/* Entry Price */}
                    <td className="py-3 px-4 text-right font-mono text-emerald-400 font-medium border-b border-slate-700/40">
                      ${formatPrice(entryPrice)}
                    </td>

                    {/* Max Buy (detail only) */}
                    {isDetail && (
                      <td className="py-3 px-4 text-right font-mono text-amber-400/90 text-xs border-b border-slate-700/40">
                        ${formatPrice(maxBuyPrice)}
                      </td>
                    )}

                    {/* Stop Loss */}
                    <td className="py-3 px-4 text-right font-mono text-xs border-b border-slate-700/40">
                      <span className="text-rose-400/90 font-medium">${formatPrice(stopLossPrice)}</span>
                      {stopLossPrice >= entryPrice && entryPrice > 0 && (
                        <span
                          className="block text-[10px] text-emerald-400 font-semibold"
                          title="ยก Stop Loss ขึ้นมาจุดคุ้มทุน (Breakeven)"
                        >
                          🛡️ บังทุน
                        </span>
                      )}
                      {stopDistancePct != null && stopLossPrice < entryPrice && (
                        <span
                          className={`block text-[10px] font-sans ${
                            stopDistancePct < 0 ? 'text-rose-400 font-semibold' : 'text-slate-500'
                          }`}
                          title="ระยะห่างจากราคาล่าสุดถึงจุดตัดขาดทุน"
                        >
                          {stopDistancePct < 0 ? 'ต่ำกว่า stop ' : 'ห่าง '}
                          {Math.abs(stopDistancePct).toFixed(1)}%
                        </span>
                      )}
                    </td>

                    {/* Base Tightness % (detail only) */}
                    {isDetail && (
                      <td className="py-3 px-4 text-right font-mono text-xs border-b border-slate-700/40">
                        {sig.base_tightness_pct != null ? (
                          <span
                            className={
                              Number(sig.base_tightness_pct) <= 18
                                ? 'text-emerald-400 font-semibold'
                                : Number(sig.base_tightness_pct) <= 20
                                ? 'text-amber-400 font-medium'
                                : 'text-slate-400'
                            }
                            title={`กรอบบีบตัว 4 สัปดาห์: ${Number(sig.base_tightness_pct).toFixed(2)}%`}
                          >
                            {Number(sig.base_tightness_pct).toFixed(1)}%
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    )}

                    {/* ATR (detail only) */}
                    {isDetail && (
                      <td className="py-3 px-4 text-right font-mono text-xs text-slate-300 border-b border-slate-700/40">
                        {sig.atr_14w != null ? `$${Number(sig.atr_14w).toFixed(2)}` : '—'}
                      </td>
                    )}

                    {/* Recommended Shares (Position Sizing) */}
                    <td className="py-3 px-4 text-right font-mono text-xs border-b border-slate-700/40">
                      <span className="font-bold text-sky-400">
                        {shares.toLocaleString()}{' '}
                        <span className="text-[10px] text-slate-400 font-normal">หุ้น</span>
                      </span>
                      <div className="text-[10px] text-slate-400/80">
                        ${capital.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                      </div>
                    </td>

                    {/* Distance % (detail only) */}
                    {isDetail && (
                      <td
                        className={`py-3 px-4 text-right font-mono text-xs border-b border-slate-700/40 ${
                          diffPositive ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        <span className="font-semibold">
                          {diffPositive ? '+' : ''}
                          {diffPct.toFixed(2)}%
                        </span>
                        {sig.peak_gain_pct != null && Number(sig.peak_gain_pct) > diffPct && (
                          <span
                            className="block text-[10px] text-slate-400 font-normal"
                            title="กำไรสูงสุดที่เคยทำได้นับตั้งแต่เบรกเอาต์"
                          >
                            Peak: +{Number(sig.peak_gain_pct).toFixed(1)}%
                          </span>
                        )}
                      </td>
                    )}

                    {/* Status Badge */}
                    <td className="py-3 px-4 text-center border-b border-slate-700/40">
                      <StatusBadge status={statusVal} />
                    </td>

                    {/* Volume Surge (detail only) */}
                    {isDetail && (
                      <td className="py-3 px-4 text-right font-mono text-xs border-b border-slate-700/40">
                        <span className={volSurge >= 1.5 ? 'font-bold text-emerald-400' : 'text-slate-400'}>
                          {volSurge.toFixed(1)}x
                        </span>
                      </td>
                    )}

                    {/* Mansfield RS (detail only) */}
                    {isDetail && (
                      <td
                        className={`py-3 px-4 text-right font-mono text-xs font-semibold border-b border-slate-700/40 ${
                          mrsPositive ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {mrsPositive ? '+' : ''}
                        {mrsScore.toFixed(1)}
                      </td>
                    )}

                    {/* 30w SMA Slope (detail only) */}
                    {isDetail && (
                      <td
                        className={`py-3 px-4 text-right font-mono text-xs border-b border-slate-700/40 ${
                          slopePositive ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {slopePositive ? '+' : ''}
                        {slope.toFixed(1)}%
                      </td>
                    )}

                    {/* Actions buttons */}
                    <td className="py-3 px-4 text-center border-b border-slate-700/40">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          onClick={() => onOpenChart(sig.ticker)}
                          className="bg-blue-600/80 hover:bg-blue-600 text-white text-xs font-medium px-2.5 py-1 rounded-md transition-colors shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 whitespace-nowrap"
                        >
                          ดูกราฟ
                        </button>
                        {onOpenCalculator && (
                          <button
                            onClick={() => onOpenCalculator(entryPrice, stopLossPrice)}
                            title="คำนวณไม้และคุมความเสี่ยง"
                            className="bg-slate-700 hover:bg-slate-600 text-slate-200 text-xs px-2 py-1 rounded-md transition-colors"
                          >
                            🧮
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* Mobile cards                                                       */}
      {/* ------------------------------------------------------------------ */}
      <div className="md:hidden space-y-3">
        {signals.map((sig) => {
          const watch = isWatchlisted(sig.ticker);
          const closePrice = Number(sig.close_price ?? sig.current_price ?? (sig as any).weekly_close ?? 0);
          const latestPrice = Number(sig.latest_price ?? closePrice);
          const latestBarDate = sig.latest_bar_date ?? sig.scan_date;
          const isNewerBar = Boolean(latestBarDate && sig.scan_date && latestBarDate > sig.scan_date);
          const changeSinceScan = sig.change_since_scan_pct;
          const entryPrice = Number(sig.entry_price ?? 0);
          const stopLossPrice = Number(sig.stop_loss_price ?? 0);
          const statusVal = sig.status ?? (sig as any).entry_status ?? 'IN_BUY_ZONE';
          const { shares } = computeShares(closePrice, entryPrice, stopLossPrice, portfolioSize, riskPct);

          return (
            <div
              key={sig.ticker}
              className={`bg-slate-800/80 border border-slate-700/80 rounded-xl p-4 shadow-sm ${
                ROW_TONE[statusVal] ?? ''
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={() => onToggleWatchlist(sig)}
                      title={watch ? 'ลบออกจาก Watchlist' : 'เพิ่มใน Watchlist'}
                      className="text-base leading-none"
                    >
                      {watch ? '⭐' : '☆'}
                    </button>
                    <span className="font-bold text-lg text-slate-100">{sig.ticker}</span>
                    {sig.earnings_warning && (
                      <span className="px-1.5 py-0.5 text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded font-semibold">
                        {sig.earnings_warning}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400 truncate" title={sig.name}>
                    {sig.name}
                    {sig.sector ? ` · ${sig.sector}` : ''}
                  </div>
                </div>
                <StatusBadge status={statusVal} compact />
              </div>

              <div className="mt-3 flex items-end justify-between gap-3">
                <div>
                  <div className="text-xl font-mono font-bold text-slate-100">${formatPrice(latestPrice)}</div>
                  <div className="text-[11px] text-slate-500">
                    {isNewerBar ? `ปิดล่าสุด ${formatDayMonth(latestBarDate)}` : `ปิด ณ วันสแกน`}
                    {changeSinceScan != null && Math.abs(changeSinceScan) >= 0.005 && (
                      <span
                        className={`ml-1 font-semibold ${
                          changeSinceScan >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        ({changeSinceScan >= 0 ? '+' : ''}
                        {changeSinceScan.toFixed(2)}%)
                      </span>
                    )}
                  </div>
                </div>
                <QualityScoreCell sig={sig} showTooltip={false} />
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px]">
                <div className="bg-slate-900/70 rounded-lg py-1.5 border border-slate-700/50">
                  <div className="text-slate-500">Entry</div>
                  <div className="font-mono text-emerald-400 font-semibold">${formatPrice(entryPrice)}</div>
                </div>
                <div className="bg-slate-900/70 rounded-lg py-1.5 border border-slate-700/50">
                  <div className="text-slate-500">Stop</div>
                  <div className="font-mono text-rose-400 font-semibold">${formatPrice(stopLossPrice)}</div>
                </div>
                <div className="bg-slate-900/70 rounded-lg py-1.5 border border-slate-700/50">
                  <div className="text-slate-500">ไม้ซื้อ</div>
                  <div className="font-mono text-sky-400 font-semibold">{shares.toLocaleString()}</div>
                </div>
              </div>

              <div className="mt-3 flex gap-2">
                <button
                  onClick={() => onOpenChart(sig.ticker)}
                  className="flex-1 bg-blue-600/80 hover:bg-blue-600 text-white text-xs font-medium px-3 py-2 rounded-lg transition-colors"
                >
                  ดูกราฟ
                </button>
                {onOpenCalculator && (
                  <button
                    onClick={() => onOpenCalculator(entryPrice, stopLossPrice)}
                    className="bg-slate-700 hover:bg-slate-600 text-slate-200 text-xs px-3 py-2 rounded-lg transition-colors"
                  >
                    🧮 คำนวณไม้
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
};

export default ScreenerTable;
