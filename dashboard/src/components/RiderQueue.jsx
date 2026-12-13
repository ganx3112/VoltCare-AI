import React from 'react';
import { Search } from 'lucide-react';

const TABS = [
  { id: 'ALL', label: 'All' },
  { id: 'L3', label: 'L3 Urgent' },
  { id: 'L2', label: 'L2 Booked' },
  { id: 'L1', label: 'L1 Fixed' },
];

function getSeverityMeta(item) {
  if (item.severity === 'L3') {
    return {
      dot: 'bg-[#B91C1C]',
      text: 'text-[#B91C1C]',
      label: 'L3 Safety',
    };
  }
  if (item.severity === 'L2') {
    return {
      dot: 'bg-[#0F766E]',
      text: 'text-[#0F766E]',
      label: 'L2 Service',
    };
  }
  return {
    dot: 'bg-[#047857]',
    text: 'text-[#047857]',
    label: 'L1 Self-Fix',
  };
}

function getStageLabel(item) {
  if (item.escalation) {
    return item.escalation.resolved ? 'Resolved' : 'Escalated';
  }
  if (item.status === 'SERVICE_BOOKED') return 'Booked';
  if (item.status === 'RESOLVED') return 'Resolved';
  if (item.status === 'ESCALATED') return 'Escalated';
  return 'Open';
}

export default function RiderQueue({
  items,
  selectedKey,
  onSelect,
  searchQuery,
  onSearchChange,
  activeTab,
  onTabChange,
}) {
  return (
    <aside className="w-[380px] shrink-0 bg-white border-r border-zinc-200 flex flex-col overflow-hidden">
      {/* Search & Segmented Tabs */}
      <div className="p-3.5 border-b border-zinc-200 space-y-2.5 shrink-0">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search rider, reg no, job card..."
            className="w-full rounded-md border border-zinc-200 bg-[#F6F6F4] pl-8 pr-3 py-1.5 text-xs text-[#09090B] placeholder:text-zinc-400 focus:border-zinc-400 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-4 gap-1 rounded-md bg-zinc-100 p-0.5">
          {TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                className={`cursor-pointer rounded px-2 py-1 text-[11px] font-medium transition ${
                  isActive
                    ? 'bg-white text-[#09090B] shadow-xs'
                    : 'text-zinc-500 hover:text-[#09090B]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Ticket List */}
      <div className="flex-1 overflow-y-auto divide-y divide-zinc-100">
        {items.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-sm font-medium text-zinc-700">No matching cases</p>
            <p className="mt-1 text-xs text-[#71717A]">
              Try clearing your search or switching severity filter.
            </p>
          </div>
        ) : (
          items.map((item) => {
            const isSelected = item.key === selectedKey;
            const sev = getSeverityMeta(item);
            const stage = getStageLabel(item);
            const isActiveL3 = item.severity === 'L3' && !item.escalation?.resolved;

            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelect(item.key)}
                className={`w-full text-left px-4 py-3 cursor-pointer transition-colors border-l-[3px] ${
                  isSelected
                    ? isActiveL3
                      ? 'bg-[#F4F4F5] border-l-[#B91C1C]'
                      : 'bg-[#F4F4F5] border-l-[#09090B]'
                    : 'bg-white border-l-transparent hover:bg-zinc-50'
                }`}
              >
                {/* Line 1: Rider Name + Reg Plate */}
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold text-[#09090B]">
                    {item.owner_name || item.phone_number || 'Unknown Rider'}
                  </span>
                  {item.reg_number && (
                    <span className="shrink-0 rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-700">
                      {item.reg_number}
                    </span>
                  )}
                </div>

                {/* Line 2: 1-line truncated issue_summary */}
                <p className="mt-1 truncate text-xs text-[#71717A]">
                  {item.issue_summary}
                </p>

                {/* Line 3: Severity dot + label, Language pill, Stage label */}
                <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`inline-flex items-center gap-1.5 font-medium ${sev.text}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${sev.dot}`} />
                      {sev.label}
                    </span>
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600">
                      {item.language || 'Tanglish'}
                    </span>
                  </div>

                  <span
                    className={`shrink-0 font-medium ${
                      stage === 'Escalated'
                        ? 'text-[#B91C1C]'
                        : stage === 'Booked'
                        ? 'text-[#0F766E]'
                        : stage === 'Resolved'
                        ? 'text-[#047857]'
                        : 'text-zinc-500'
                    }`}
                  >
                    {stage}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
