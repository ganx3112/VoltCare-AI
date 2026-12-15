import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import { fetchDashboardOverview, resolveEscalation, runNextFollowup } from './lib/api';
import { supabase } from './lib/supabase';
import TopBar from './components/TopBar';
import RiderQueue from './components/RiderQueue';
import CaseDossier from './components/CaseDossier';

export default function App() {
  const [overview, setOverview] = useState({
    kpis: {
      l1_deflected: 0,
      l2_booked: 0,
      l3_active_escalations: 0,
      resolved_escalations: 0,
      total_tickets: 0,
      available_service_slots: 0,
    },
    recent_tickets: [],
    recent_escalations: [],
  });
  const [refreshing, setRefreshing] = useState(false);
  const [realtimeStatus, setRealtimeStatus] = useState('CONNECTING');
  const [selectedKey, setSelectedKey] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState('ALL');
  const [resolvingId, setResolvingId] = useState(null);
  const [runningFollowupId, setRunningFollowupId] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type, id: Date.now() });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const loadOverview = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setRefreshing(true);
      try {
        const data = await fetchDashboardOverview();
        setOverview(data);
      } catch (err) {
        showToast(err.message || 'Failed to refresh service desk data', 'error');
      } finally {
        setRefreshing(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  // Supabase Realtime subscription on escalations & tickets
  useEffect(() => {
    if (!supabase) return undefined;

    const channel = supabase
      .channel('voltcare-service-desk')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'escalations' },
        (payload) => {
          loadOverview({ silent: true });
          if (payload.eventType === 'INSERT') {
            showToast('New L3 escalation received in live queue');
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tickets' },
        (payload) => {
          loadOverview({ silent: true });
          if (payload.eventType === 'UPDATE') {
            showToast('Ticket follow-up status updated');
          }
        }
      )
      .subscribe((status) => {
        setRealtimeStatus(status);
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadOverview, showToast]);

  // Deduplicate tickets + escalations into unified Rider Queue items
  const queueItems = useMemo(() => {
    const tickets = overview.recent_tickets || [];
    const escalations = overview.recent_escalations || [];

    const escByTicketId = new Map();
    for (const esc of escalations) {
      if (esc.ticket_id) {
        escByTicketId.set(esc.ticket_id, esc);
      }
    }

    const combined = tickets.map((t) => ({
      ...t,
      key: `ticket-${t.id}`,
      escalation: escByTicketId.get(t.id) || null,
    }));

    // Include any escalation whose ticket isn't already in recent_tickets
    const seenTicketIds = new Set(tickets.map((t) => t.id));
    for (const esc of escalations) {
      if (!esc.ticket_id || !seenTicketIds.has(esc.ticket_id)) {
        combined.push({
          id: esc.ticket_id || esc.id,
          key: `esc-${esc.id}`,
          phone_number: esc.phone_number,
          reg_number: esc.reg_number,
          owner_name: esc.owner_name,
          vehicle_model: esc.vehicle_model,
          warranty_status: esc.warranty_status,
          severity: 'L3',
          language: 'Tanglish',
          issue_summary: esc.trigger_reason,
          ai_action_taken: esc.steps_already_tried,
          status: esc.resolved ? 'RESOLVED' : 'ESCALATED',
          created_at: esc.created_at,
          escalation: esc,
        });
      }
    }

    // Prioritize active unresolved L3 escalations first, then newest created_at
    return combined.sort((a, b) => {
      const aActiveL3 = a.severity === 'L3' && !a.escalation?.resolved ? 1 : 0;
      const bActiveL3 = b.severity === 'L3' && !b.escalation?.resolved ? 1 : 0;
      if (aActiveL3 !== bActiveL3) return bActiveL3 - aActiveL3;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
  }, [overview]);

  // Filter queue by search & tab
  const filteredQueueItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return queueItems.filter((item) => {
      if (activeTab !== 'ALL' && item.severity !== activeTab) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        item.owner_name,
        item.reg_number,
        item.job_card_id,
        item.phone_number,
        item.vehicle_model,
        item.issue_summary,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [queueItems, activeTab, searchQuery]);

  // Auto-select first unresolved L3 escalation (or first item) on initial load or when selection disappears
  useEffect(() => {
    if (queueItems.length === 0) {
      setSelectedKey(null);
      return;
    }
    const stillExists = queueItems.some((item) => item.key === selectedKey);
    if (!selectedKey || !stillExists) {
      const firstUnresolvedL3 = queueItems.find(
        (item) => item.severity === 'L3' && !item.escalation?.resolved
      );
      setSelectedKey((firstUnresolvedL3 || queueItems[0]).key);
    }
  }, [queueItems, selectedKey]);

  const activeCase = useMemo(
    () => queueItems.find((item) => item.key === selectedKey) || null,
    [queueItems, selectedKey]
  );

  const handleResolveEscalation = async (escalation) => {
    setResolvingId(escalation.id);
    try {
      await resolveEscalation(escalation.id);

      setOverview((prev) => ({
        ...prev,
        kpis: {
          ...prev.kpis,
          l3_active_escalations: Math.max(0, (prev.kpis.l3_active_escalations || 1) - 1),
          resolved_escalations: (prev.kpis.resolved_escalations || 0) + 1,
        },
        recent_escalations: prev.recent_escalations.map((item) =>
          item.id === escalation.id ? { ...item, resolved: true } : item
        ),
        recent_tickets: prev.recent_tickets.map((t) =>
          t.id === escalation.ticket_id ? { ...t, status: 'RESOLVED' } : t
        ),
      }));

      showToast(
        `Resolved ${escalation.owner_name || escalation.reg_number} — Kipps moved to Stage_Resolved`
      );
    } catch (err) {
      showToast(err.message || 'Failed to resolve escalation', 'error');
    } finally {
      setResolvingId(null);
    }
  };

  const handleRunNextFollowup = async (ticket) => {
    if (!ticket?.id) return;
    setRunningFollowupId(ticket.id);
    try {
      const result = await runNextFollowup(ticket.id);
      if (result?.ticket) {
        setOverview((prev) => {
          const exists = prev.recent_tickets.some((t) => t.id === result.ticket.id);
          return {
            ...prev,
            recent_tickets: exists
              ? prev.recent_tickets.map((t) =>
                  t.id === result.ticket.id ? { ...t, ...result.ticket } : t
                )
              : [result.ticket, ...prev.recent_tickets],
          };
        });
      }

      if (result?.already_completed) {
        showToast('All automated follow-up steps are already completed');
      } else {
        showToast(
          `Follow-up #${result.step_executed} completed — ${result.followup_tag} synced to Kipps`
        );
      }
    } catch (err) {
      showToast(err.message || 'Failed to run next follow-up step', 'error');
    } finally {
      setRunningFollowupId(null);
    }
  };

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-[#F6F6F4] text-[#09090B]">
      <TopBar
        kpis={overview.kpis}
        isRealtimeLive={realtimeStatus === 'SUBSCRIBED'}
        refreshing={refreshing}
        onRefresh={() => loadOverview()}
      />

      <div className="flex-1 flex overflow-hidden">
        <RiderQueue
          items={filteredQueueItems}
          selectedKey={selectedKey}
          onSelect={setSelectedKey}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          activeTab={activeTab}
          onTabChange={setActiveTab}
        />

        <CaseDossier
          activeCase={activeCase}
          onResolveEscalation={handleResolveEscalation}
          resolvingId={resolvingId}
          onRunNextFollowup={handleRunNextFollowup}
          runningFollowupId={runningFollowupId}
        />
      </div>

      {/* Subtle Bottom-Right Toast */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium text-[#09090B] shadow-md">
          {toast.type === 'error' ? (
            <AlertCircle className="h-4 w-4 text-[#B91C1C] shrink-0" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-[#047857] shrink-0" />
          )}
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}
