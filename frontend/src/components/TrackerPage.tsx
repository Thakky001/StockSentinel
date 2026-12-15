/**
 * TrackerPage — per-position paper-trade P&L for every tracked breakout.
 *
 * Answers the question the screener table cannot: which signal is up, which
 * one hit its stop, and how much each position made or lost in dollars and R.
 */

import React, { useMemo, useState } from 'react';
import type { TrackerPosition } from '../types/index.ts';
import { useTracker } from '../hooks/useTracker.ts';
import StatusBadge from './StatusBadge.tsx';
import { formatDateLabel } from '../utils/dateFormat.ts';

interface TrackerPageProps {
  onOpenChart: (ticker: string) => void;
}

type StatusFilter = 'all' | 'open' | 'closed';

const formatR = (value: number | null): string => {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}R`;
};

const formatMoney = (value: number): string => {
  const sign = value < 0 ? '−' : value > 0 ? '+' : '';
  return `${sign}$${Math.abs(value).toLocaleString(undefined, {
    maximumFractionDigits: 0,
  })}`;
};

const formatPct = (value: number): string => `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;

const exitReasonLabel = (reason: 'STOP_LOSS' | 'TREND_BREAK' | null): string =>
  reason === 'TREND_BREAK' ? 'หลุด SMA 30w' : reason === 'STOP_LOSS' ? 'หลุด stop' : '';

const rTone = (value: number | null): string => {
  if (value == null) return 'text-slate-400';
  if (value > 0) return 'text-emerald-400';
  if (value < 0) return 'text-rose-400';
  return 'text-slate-300';
};

const TrackerPage: React.FC<TrackerPageProps> = ({ onOpenChart }) => {
  const { data, loading, error, refetch } = useTracker();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [sector, setSector] = useState('');
  const [sortKey, setSortKey] = useState('r_desc');

  const summary = data?.summary;

  const sectors = useMemo(() => {
    const set = new Set<string>();
    data?.positions.forEach((p) => {
      if (p.sector) set.add(p.sector);
    });
    return Array.from(set).sort();
  }, [data]);

  const positions = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();

    let rows = data.positions.filter((p) => {
      if (statusFilter === 'open' && p.is_closed) return false;
      if (statusFilter === 'closed' && !p.is_closed) return false;
      if (sector && p.sector !== sector) return false;
      if (q && !p.ticker.toLowerCase().includes(q) && !(p.name ?? '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    const [key, order] = sortKey.split('_') as [string, 'asc' | 'desc'];
    rows = [...rows].sort((a, b) => {
      let va: number | string;
      let vb: number | string;
      if (key === 'ticker') {
        va = a.ticker;
        vb = b.ticker;
      } else if (key === 'pnl') {
        va = a.pnl_dollars;
        vb = b.pnl_dollars;
      } else if (key === 'days') {
        va = a.days_held;
        vb = b.days_held;
      } else if (key === 'date') {
        va = a.breakout_date;
        vb = b.breakout_date;
      } else {
        va = a.r_multiple ?? (order === 'asc' ? Infinity : -Infinity);
        vb = b.r_multiple ?? (order === 'asc' ? Infinity : -Infinity);
      }
      if (typeof va === 'string' || typeof vb === 'string') {
        return order === 'asc'
          ? String(va).localeCompare(String(vb))
          : String(vb).localeCompare(String(va));
      }
      return order === 'asc' ? va - vb : vb - va;
    });

    return rows;
  }, [data, statusFilter, sector, search, sortKey]);

  if (loading) {
    return (
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-12 text-center shadow-sm">
        <div className="inline-block animate-spin h-8 w-8 border-4 border-blue-500 border-t-transparent rounded-full mb-3" />
        <p className="text-slate-400 text-sm">กำลังคำนวณกำไร/ขาดทุนของทุกไม้...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-rose-950/60 border border-rose-800 text-rose-200 rounded-xl p-6">
        <h2 className="font-semibold mb-1">โหลดข้อมูลพอร์ตไม่ได้</h2>
        <p className="text-xs text-rose-300/90">{error}</p>
        <button
          onClick={refetch}
          className="mt-3 bg-rose-700 hover:bg-rose-600 text-white text-xs px-3 py-1.5 rounded-md"
        >
          ลองใหม่
        </button>
      </div>
    );
  }

  if (!data || data.data_source === 'empty' || !summary) {
    return (
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-12 text-center">
        <span className="text-4xl mb-3 block">📭</span>
        <h3 className="text-slate-200 font-semibold text-lg mb-1">ยังไม่มีไม้ให้ติดตาม</h3>
        <p className="text-slate-400 text-sm max-w-md mx-auto">
          ระบบจะเริ่มบันทึก entry/stop และติดตามกำไรขาดทุนให้หลังจากการสแกนรอบแรกที่พบหุ้นผ่านเกณฑ์
        </p>
      </div>
    );
  }

  const totalTone = summary.total_r >= 0 ? 'text-emerald-400' : 'text-rose-400';

  return (
    <div>
      {/* Header */}
      <div className="mb-5 flex flex-col lg:flex-row lg:items-end justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-100 flex items-center gap-2">
            <span>💼 พอร์ตตามสัญญาณ</span>
            <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
              PAPER TRACKER
            </span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-3xl">
            กำไร/ขาดทุนของทุกไม้ที่ระบบเคยส่งสัญญาณ พร้อมราคาเข้า จุดตัดขาดทุน และผลตอบแทนเป็น R
          </p>
        </div>
        <div className="flex items-center gap-2 self-start lg:self-auto">
          <span className="text-xs bg-slate-800 border border-slate-700 px-3 py-1.5 rounded-lg text-slate-300 font-mono">
            ณ ราคาปิด {formatDateLabel(data.as_of)}
          </span>
          <button
            onClick={refetch}
            className="text-xs bg-slate-700 hover:bg-slate-600 text-slate-200 px-3 py-1.5 rounded-lg"
            title="คำนวณใหม่จากข้อมูลล่าสุด"
          >
            ↻ รีเฟรช
          </button>
        </div>
      </div>

      {/* How to read it */}
      <div className="mb-5 bg-slate-800/60 border border-slate-700/70 rounded-xl p-3 text-[11px] sm:text-xs text-slate-400 leading-relaxed">
        <b className="text-slate-300">วิธีอ่าน:</b> 1 ไม้ = จำนวนหุ้นตาม risk 1% ของพอร์ต $10,000 ·
        <b className="text-slate-300"> R</b> = (ราคาที่ใช้คิด − entry) ÷ (entry − initial stop) ·
        <b className="text-slate-300"> ไม้ที่ปิดแล้ว</b> = ราคาปิดสัปดาห์แรกที่หลุด stop หรือหลุด SMA 30 สัปดาห์ (ไม่ใช่ราคา stop เป๊ะ เพราะอาจ gap) ·
        ปิดแล้วจะนับเป็นปิดตลอดไป แม้ราคาจะฟื้นกลับมา (สถานะสแกนล่าสุดอาจต่างจากสถานะเทรด) ·
        <b className="text-amber-300">ระบบยังไม่มีเป้าขายทำกำไร</b> — ไม้จะปิดเมื่อหลุด stop หรือหลุด SMA 30w เท่านั้น (TRAILING_WARNING เป็นเพียงคำเตือน) ·
        ตัวเลขทั้งหมดเป็น <b className="text-amber-300">paper tracking</b> จาก signal ไม่ใช่พอร์ตจริง และยังไม่หักค่าคอมมิชชัน/ภาษี
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 mb-5">
        <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">เปิดอยู่</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-100">{summary.open_count}</span>
            <span className="text-xs text-slate-400">ไม้</span>
          </div>
          <div className={`mt-2 text-sm font-mono font-semibold ${rTone(summary.open_r)}`}>
            {formatR(summary.open_r)}
            <span className="ml-2 text-xs font-normal text-slate-400">{formatMoney(summary.open_pnl)}</span>
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">กำไร/ขาดทุนที่ยังไม่ปิด (unrealized)</div>
        </div>

        <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">ปิดแล้ว (เคยหลุด stop)</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-100">{summary.closed_count}</span>
            <span className="text-xs text-slate-400">ไม้</span>
          </div>
          <div className={`mt-2 text-sm font-mono font-semibold ${rTone(summary.realized_r)}`}>
            {formatR(summary.realized_r)}
            <span className="ml-2 text-xs font-normal text-slate-400">{formatMoney(summary.realized_pnl)}</span>
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            win rate {summary.win_rate != null ? `${summary.win_rate}%` : '—'} · PF{' '}
            {summary.profit_factor != null ? summary.profit_factor.toFixed(2) : '—'}
          </div>
        </div>

        <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">รวมทั้งพอร์ต</div>
          <div className={`mt-1 text-2xl font-bold font-mono ${totalTone}`}>{formatR(summary.total_r)}</div>
          <div className={`mt-1 text-sm font-mono ${totalTone}`}>{formatMoney(summary.total_pnl)}</div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            {summary.total} ไม้ · กำไร {summary.in_profit_count} / ขาดทุน {summary.in_loss_count}
          </div>
        </div>

        <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">ไม้ที่กำไร / ขาดทุน</div>
          <div className="mt-2 flex items-center gap-3">
            <div>
              <div className="text-xl font-bold text-emerald-400">{summary.in_profit_count}</div>
              <div className="text-[10px] text-slate-500">กำไร</div>
            </div>
            <div className="h-8 w-px bg-slate-700" />
            <div>
              <div className="text-xl font-bold text-rose-400">{summary.in_loss_count}</div>
              <div className="text-[10px] text-slate-500">ขาดทุน</div>
            </div>
          </div>
          <div className="text-[10px] text-slate-500 mt-1">
            เฉลี่ยชนะ {summary.avg_win_r != null ? `${summary.avg_win_r.toFixed(2)}R` : '—'} · แพ้{' '}
            {summary.avg_loss_r != null ? `${summary.avg_loss_r.toFixed(2)}R` : '—'}
          </div>
        </div>

        <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">ดีที่สุด / แย่ที่สุด</div>
          <div className="mt-1.5 space-y-1 text-xs font-mono">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-300">{summary.best?.ticker ?? '—'}</span>
              <span className="text-emerald-400 font-semibold">{formatR(summary.best?.r_multiple ?? null)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-300">{summary.worst?.ticker ?? '—'}</span>
              <span className="text-rose-400 font-semibold">{formatR(summary.worst?.r_multiple ?? null)}</span>
            </div>
          </div>
          <div className="text-[10px] text-slate-500 mt-1">Best / Worst ตาม R (รวมไม้ที่ยังเปิด)</div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-3 mb-4 flex flex-col md:flex-row md:flex-wrap gap-3 md:items-center">
        <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-900/70 p-0.5 text-xs self-start">
          {(
            [
              { id: 'all', label: `ทั้งหมด ${summary.total}` },
              { id: 'open', label: `เปิดอยู่ ${summary.open_count}` },
              { id: 'closed', label: `ปิดแล้ว ${summary.closed_count}` },
            ] as { id: StatusFilter; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                statusFilter === tab.id
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative flex-1 max-w-sm">
          <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-slate-500 text-sm">🔍</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหา ticker หรือชื่อบริษัท..."
            className="w-full bg-slate-900 border border-slate-700 text-slate-100 text-sm rounded-lg pl-9 pr-3 py-1.5 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <select
          value={sector}
          onChange={(e) => setSector(e.target.value)}
          className="bg-slate-900 border border-slate-700 text-slate-100 text-sm rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="">ทุกกลุ่มอุตสาหกรรม</option>
          {sectors.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <select
          value={sortKey}
          onChange={(e) => setSortKey(e.target.value)}
          className="bg-slate-900 border border-slate-700 text-slate-100 text-sm rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="r_desc">R มาก → น้อย</option>
          <option value="r_asc">R น้อย → มาก</option>
          <option value="pnl_desc">กำไร $ มาก → น้อย</option>
          <option value="pnl_asc">กำไร $ น้อย → มาก</option>
          <option value="days_desc">ถือนานสุด</option>
          <option value="date_desc">เข้าใหม่สุด</option>
          <option value="ticker_asc">ชื่อ A → Z</option>
        </select>

        <div className="text-xs text-slate-500 md:ml-auto">{positions.length} ไม้ที่แสดง</div>
      </div>

      {/* Desktop table */}
      <div className="hidden md:block bg-slate-800/80 border border-slate-700/80 rounded-xl shadow-sm overflow-hidden">
        <div className="max-h-[68vh] overflow-auto">
          <table className="w-full text-left border-separate border-spacing-0 text-sm">
            <thead className="sticky top-0 z-20">
              <tr className="bg-slate-900 text-slate-400 text-xs uppercase tracking-wider font-semibold">
                {[
                  { label: 'หุ้น / ชื่อบริษัท', align: 'left' },
                  { label: 'สถานะ', align: 'center' },
                  { label: 'Entry', align: 'right' },
                  { label: 'ราคาที่ใช้คิด', align: 'right' },
                  { label: 'Stop', align: 'right' },
                  { label: 'กำไร / ขาดทุน', align: 'right' },
                  { label: '', align: 'center' },
                ].map((col) => (
                  <th
                    key={col.label}
                    className={`py-3 px-3 bg-slate-900 border-b border-slate-700 whitespace-nowrap ${
                      col.align === 'right'
                        ? 'text-right'
                        : col.align === 'center'
                        ? 'text-center'
                        : 'text-left'
                    }`}
                  >
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {positions.map((p) => (
                <PositionRow key={p.ticker} p={p} onOpenChart={onOpenChart} />
              ))}
            </tbody>
          </table>
        </div>
        {positions.length === 0 && (
          <div className="p-10 text-center text-sm text-slate-400">ไม่พบไม้ตามตัวกรองที่เลือก</div>
        )}
      </div>

      {/* Mobile cards */}
      <div className="md:hidden space-y-3">
        {positions.map((p) => {
          const tone = (p.r_multiple ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400';
          return (
            <div
              key={p.ticker}
              className={`bg-slate-800/80 border border-slate-700/80 rounded-xl p-4 ${
                (p.r_multiple ?? 0) >= 0 ? 'bg-emerald-500/[0.03]' : 'bg-rose-500/[0.03]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-lg text-slate-100">{p.ticker}</div>
                  <div className="text-xs text-slate-400 truncate">
                    {p.name}
                    {p.sector ? ` · ${p.sector}` : ''}
                  </div>
                </div>
                <StatusBadge status={p.status} compact />
              </div>

              <div className="mt-3 flex items-end justify-between">
                <div>
                  <div className={`text-xl font-mono font-bold ${tone}`}>{formatMoney(p.pnl_dollars)}</div>
                  <div className={`text-xs font-mono ${tone}`}>
                    {formatR(p.r_multiple)} · {formatPct(p.pnl_pct)}
                  </div>
                </div>
                <div className="text-right text-[11px] text-slate-400">
                  <div>
                    {p.is_closed ? `ออก ${formatDateLabel(p.exit_date)}` : `ถือ ${p.days_held} วัน`}
                  </div>
                  <div className="font-mono">
                    entry ${p.entry_price.toFixed(2)} → ${p.mark_price.toFixed(2)}
                  </div>
                  {p.is_closed && (
                    <div className="text-amber-400/90">{exitReasonLabel(p.exit_reason)}</div>
                  )}
                  {p.is_closed && p.current_status !== 'STOPPED_OUT' && (
                    <div className="text-slate-500">ตอนนี้ ${p.current_price.toFixed(2)} (ฟื้นแล้ว)</div>
                  )}
                </div>
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px]">
                <div className="bg-slate-900/70 rounded-lg py-1.5 border border-slate-700/50">
                  <div className="text-slate-500">Stop</div>
                  <div className="font-mono text-rose-400">${p.active_stop_loss.toFixed(2)}</div>
                </div>
                <div className="bg-slate-900/70 rounded-lg py-1.5 border border-slate-700/50">
                  <div className="text-slate-500">ไม้</div>
                  <div className="font-mono text-sky-400">{p.shares.toLocaleString()}</div>
                </div>
                <div className="bg-slate-900/70 rounded-lg py-1.5 border border-slate-700/50">
                  <div className="text-slate-500">Peak</div>
                  <div className="font-mono text-slate-300">+{p.peak_gain_pct.toFixed(1)}%</div>
                </div>
              </div>

              <button
                onClick={() => onOpenChart(p.ticker)}
                className="mt-3 w-full bg-blue-600/80 hover:bg-blue-600 text-white text-xs font-medium px-3 py-2 rounded-lg"
              >
                ดูกราฟ
              </button>
            </div>
          );
        })}
        {positions.length === 0 && (
          <div className="p-10 text-center text-sm text-slate-400 bg-slate-800/60 rounded-xl">
            ไม่พบไม้ตามตัวกรองที่เลือก
          </div>
        )}
      </div>
    </div>
  );
};

const PositionRow: React.FC<{ p: TrackerPosition; onOpenChart: (ticker: string) => void }> = ({
  p,
  onOpenChart,
}) => {
  const tone = (p.r_multiple ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400';
  return (
    <tr
      className={`text-slate-200 hover:bg-slate-700/30 transition-colors ${
        (p.r_multiple ?? 0) >= 0 ? 'bg-emerald-500/[0.02]' : 'bg-rose-500/[0.02]'
      }`}
    >
      <td className="py-2.5 px-3 border-b border-slate-700/40">
        <div className="font-bold text-slate-100">{p.ticker}</div>
        <div className="text-[11px] text-slate-400 truncate max-w-[190px]">{p.name}</div>
        <div className="text-[10px] text-slate-500 truncate max-w-[190px]">
          {p.sector ? `${p.sector} · ` : ''}เข้า {formatDateLabel(p.breakout_date)}
        </div>
      </td>
      <td className="py-2.5 px-3 text-center border-b border-slate-700/40">
        <StatusBadge status={p.status} compact short />
      </td>
      <td className="py-2.5 px-3 text-right font-mono border-b border-slate-700/40 whitespace-nowrap">
        <div className="text-emerald-400">${p.entry_price.toFixed(2)}</div>
        <div className="text-[10px] text-slate-500">{p.shares.toLocaleString()} หุ้น</div>
      </td>
      <td className="py-2.5 px-3 text-right font-mono border-b border-slate-700/40 whitespace-nowrap">
        <div className="text-slate-100">${p.mark_price.toFixed(2)}</div>
        <div className="text-[10px] text-slate-500">
          {p.is_closed ? `ออก ${formatDateLabel(p.exit_date)}` : 'ล่าสุด'} · {p.days_held} วัน
        </div>
        {p.is_closed ? (
          <div className="text-[10px] text-amber-400/90">{exitReasonLabel(p.exit_reason)}</div>
        ) : (
          <div className="text-[10px] text-slate-500">peak +{p.peak_gain_pct.toFixed(1)}%</div>
        )}
        {p.is_closed && p.current_status !== 'STOPPED_OUT' && (
          <div className="text-[10px] text-slate-500">ตอนนี้ ${p.current_price.toFixed(2)} (ฟื้นแล้ว)</div>
        )}
      </td>
      <td className="py-2.5 px-3 text-right font-mono text-xs border-b border-slate-700/40 whitespace-nowrap">
        <div className="text-rose-400">${p.active_stop_loss.toFixed(2)}</div>
        <div className="text-[10px] text-slate-500">เริ่ม ${p.initial_stop_loss.toFixed(2)}</div>
      </td>
      <td className={`py-2.5 px-3 text-right font-mono border-b border-slate-700/40 whitespace-nowrap ${tone}`}>
        <div className="font-semibold">{formatMoney(p.pnl_dollars)}</div>
        <div className="text-[10px]">
          {formatR(p.r_multiple)} · {formatPct(p.pnl_pct)}
        </div>
      </td>
      <td className="py-2.5 px-3 text-center border-b border-slate-700/40">
        <button
          onClick={() => onOpenChart(p.ticker)}
          className="bg-blue-600/80 hover:bg-blue-600 text-white text-xs font-medium px-2.5 py-1 rounded-md whitespace-nowrap"
        >
          ดูกราฟ
        </button>
      </td>
    </tr>
  );
};

export default TrackerPage;
