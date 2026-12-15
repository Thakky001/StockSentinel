/**
 * FilterBar - Search input, Sector dropdown, and Status badge tabs for the screener dashboard.
 */

import React, { useState, useEffect, useRef } from 'react';

interface FilterBarProps {
  search: string;
  onSearchChange: (search: string) => void;
  sector: string;
  onSectorChange: (sector: string) => void;
  status: string;
  onStatusChange: (status: string) => void;
  availableSectors: string[];
  /** Per-status counts for the current date/sector/search filter. */
  statusCounts?: Record<string, number>;
}

const ACTIONABLE_STATUSES = ['IN_BUY_ZONE', 'PROFIT_RUN', 'TRAILING_WARNING'];

const STATUS_TABS = [
  { id: '', label: 'ทุกสถานะ', badgeColor: 'text-slate-300' },
  { id: 'ACTIONABLE', label: '✅ เฉพาะที่ใช้งานได้', badgeColor: 'text-emerald-400' },
  { id: 'IN_BUY_ZONE', label: '🟢 โซนซื้อได้เปรียบ', badgeColor: 'text-emerald-400' },
  { id: 'EXTENDED', label: '🟡 วิ่งเกินโซน (+5%)', badgeColor: 'text-amber-400' },
  { id: 'PROFIT_RUN', label: '🔵 รันเทรนด์กำไร (+15%)', badgeColor: 'text-sky-400' },
  { id: 'TRAILING_WARNING', label: '🟠 เตือนล็อกกำไร', badgeColor: 'text-orange-400' },
  { id: 'BELOW_ENTRY', label: '⚪ จ่อเบรกแนวต้าน', badgeColor: 'text-slate-400' },
  { id: 'STOPPED_OUT', label: '🔴 หลุด Stop Loss', badgeColor: 'text-rose-400' },
];

const countForTab = (id: string, counts: Record<string, number>): number => {
  if (id === '') return Object.values(counts).reduce((sum, n) => sum + n, 0);
  if (id === 'ACTIONABLE') {
    return ACTIONABLE_STATUSES.reduce((sum, key) => sum + (counts[key] ?? 0), 0);
  }
  return counts[id] ?? 0;
};

const FilterBar: React.FC<FilterBarProps> = ({
  search,
  onSearchChange,
  sector,
  onSectorChange,
  status,
  onStatusChange,
  availableSectors,
  statusCounts = {},
}) => {
  const [localSearch, setLocalSearch] = useState(search);
  const onSearchChangeRef = useRef(onSearchChange);

  // Keep ref updated without triggering effects
  useEffect(() => {
    onSearchChangeRef.current = onSearchChange;
  }, [onSearchChange]);

  // Sync external search updates back to localSearch
  useEffect(() => {
    setLocalSearch(search);
  }, [search]);

  // Debounce search input by 300ms — only trigger when input actually differs from search prop
  useEffect(() => {
    if (localSearch === search) {
      return;
    }
    const handler = setTimeout(() => {
      onSearchChangeRef.current(localSearch);
    }, 300);
    return () => clearTimeout(handler);
  }, [localSearch, search]);

  // Suppress the "(0)" noise while the first page is still loading.
  const hasCounts = Object.keys(statusCounts).length > 0;

  return (
    <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-4 mb-6 shadow-sm flex flex-col gap-4">
      {/* Top row: Search input and Sector dropdown */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        {/* Search Input */}
        <div className="relative flex-1 max-w-md">
          <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400 text-sm">
            🔍
          </span>
          <input
            type="text"
            placeholder="ค้นหาชื่อย่อหุ้น หรือชื่อบริษัท..."
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 text-slate-100 text-sm rounded-lg pl-9 pr-3 py-2 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-colors"
          />
          {localSearch && (
            <button
              type="button"
              onClick={() => {
                setLocalSearch('');
                onSearchChangeRef.current('');
              }}
              className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-200 text-xs"
            >
              ✕
            </button>
          )}
        </div>

        {/* Sector dropdown */}
        <div className="flex items-center gap-2">
          <label htmlFor="sector-filter" className="text-xs text-slate-400 font-medium whitespace-nowrap">
            กลุ่มอุตสาหกรรม:
          </label>
          <select
            id="sector-filter"
            value={sector}
            onChange={(e) => onSectorChange(e.target.value)}
            className="bg-slate-900 border border-slate-700 text-slate-100 text-sm rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent min-w-[160px]"
          >
            <option value="">ทุกกลุ่มอุตสาหกรรม</option>
            {availableSectors.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Bottom row: Status tabs */}
      <div className="flex flex-wrap gap-2 border-t border-slate-700/60 pt-3">
        {STATUS_TABS.map((tab) => {
          const isActive = status === tab.id;
          const count = countForTab(tab.id, statusCounts);
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onStatusChange(tab.id)}
              className={`text-xs sm:text-sm font-medium px-3 py-1.5 rounded-lg transition-all inline-flex items-center gap-1.5 ${
                isActive
                  ? 'bg-blue-600 text-white shadow-sm ring-1 ring-blue-400'
                  : 'bg-slate-900/60 text-slate-400 hover:text-slate-200 hover:bg-slate-900 border border-slate-700/50'
              }`}
            >
              <span>{tab.label}</span>
              {hasCounts && (
                <span
                  className={`text-[10px] sm:text-xs font-mono font-bold px-1.5 py-0.5 rounded-md ${
                    isActive
                      ? 'bg-blue-900/60 text-blue-100'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default FilterBar;
