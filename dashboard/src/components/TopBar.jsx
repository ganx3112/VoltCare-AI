import React from 'react';
import { RefreshCw } from 'lucide-react';

export default function TopBar({
  kpis,
  isRealtimeLive,
  refreshing,
  onRefresh,
}) {
  const urgentCount = kpis?.l3_active_escalations || 0;

  return (
    <header className="h-14 shrink-0 bg-white border-b border-zinc-200 px-6 flex items-center justify-between gap-4">
      {/* Left: Brand */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="h-7 w-7 rounded-md bg-[#09090B] flex items-center justify-center shrink-0">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            className="h-4 w-4 text-white"
            aria-hidden="true"
          >
            <path
              d="M13 2L4.5 13.5H11.5L10.5 22L19.5 10.5H12.5L13 2Z"
              fill="currentColor"
            />
          </svg>
        </div>
        <div className="flex items-center gap-2 text-sm whitespace-nowrap">
          <span className="font-semibold tracking-tight text-[#09090B]">
            VoltCare
          </span>
          <span className="text-zinc-300">/</span>
          <span className="text-zinc-500 text-sm">EV Service Desk</span>
        </div>
      </div>

      {/* Center: Inline Telemetry Strip */}
      <div className="hidden md:flex items-center gap-4 text-xs">
        <div className="flex items-center gap-2">
          <span className="text-[#71717A] font-medium">Self-Fixed</span>
          <span className="font-mono font-semibold text-[#047857] bg-[#ECFDF5] px-2 py-0.5 rounded tabular-nums">
            {kpis?.l1_deflected ?? 0}
          </span>
        </div>

        <div className="h-4 w-px bg-zinc-200" />

        <div className="flex items-center gap-2">
          <span className="text-[#71717A] font-medium">Booked</span>
          <span className="font-mono font-semibold text-[#0F766E] bg-[#F0FDFA] px-2 py-0.5 rounded tabular-nums">
            {kpis?.l2_booked ?? 0}
          </span>
        </div>

        <div className="h-4 w-px bg-zinc-200" />

        <div className="flex items-center gap-2">
          <span className="text-[#71717A] font-medium">Urgent L3</span>
          <span
            className={`font-mono font-semibold px-2 py-0.5 rounded tabular-nums ${
              urgentCount > 0
                ? 'bg-[#FEF2F2] text-[#B91C1C] border border-[#FECACA]'
                : 'bg-zinc-100 text-zinc-600'
            }`}
          >
            {urgentCount}
          </span>
        </div>

        <div className="h-4 w-px bg-zinc-200" />

        <div className="flex items-center gap-2">
          <span className="text-[#71717A] font-medium">Open Bays</span>
          <span className="font-mono font-semibold text-[#09090B] bg-zinc-100 px-2 py-0.5 rounded tabular-nums">
            {kpis?.available_service_slots ?? 0}
          </span>
        </div>
      </div>

      {/* Right: Connection Status & Refresh */}
      <div className="flex items-center gap-3 shrink-0">
        <div className="inline-flex items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-700">
          <span className="h-2 w-2 rounded-full bg-[#047857]" />
          <span>{isRealtimeLive ? 'Realtime Live' : 'API Connected'}</span>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label="Refresh dashboard"
          title="Refresh"
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-600 transition hover:bg-zinc-50 hover:text-[#09090B] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>
    </header>
  );
}
