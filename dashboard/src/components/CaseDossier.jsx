import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquare,
  Phone,
  PhoneCall,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { fetchWhatsAppChat } from '../lib/api';

const KIPPS_VOICEBOT_BASE_URL =
  'https://app.kipps.ai/iframe-voice-bot/e2c35fa1-a5d5-42a1-9d50-63b9f09c06cf/call';

function formatIstTime(ts) {
  if (!ts) return '';
  const raw = String(ts).trim();
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const isNaiveIso = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw);
  const normalized = !hasTz && isNaiveIso ? `${raw.replace(' ', 'T')}Z` : raw;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function extractMessages(conversationData) {
  if (!conversationData) return [];

  const conv = conversationData.conversation || conversationData;
  const candidates = [];

  if (Array.isArray(conv)) {
    candidates.push(...conv);
  } else if (Array.isArray(conv?.results)) {
    for (const item of conv.results) {
      if (Array.isArray(item?.messages)) {
        candidates.push(...item.messages);
      } else if (Array.isArray(item?.chat_history)) {
        candidates.push(...item.chat_history);
      } else if (item?.message || item?.text || item?.content || item?.body) {
        candidates.push(item);
      }
    }
  } else if (Array.isArray(conv?.messages)) {
    candidates.push(...conv.messages);
  } else if (Array.isArray(conv?.data)) {
    candidates.push(...conv.data);
  }

  return candidates.map((m, idx) => {
    const roleRaw = String(
      m.role || m.sender || m.sender_type || m.direction || m.from || ''
    ).toLowerCase();
    const isAgent =
      roleRaw.includes('assistant') ||
      roleRaw.includes('bot') ||
      roleRaw.includes('agent') ||
      roleRaw.includes('outbound') ||
      m.is_from_bot === true;

    const text =
      m.content ||
      m.message ||
      m.text ||
      m.body ||
      (typeof m === 'string' ? m : JSON.stringify(m));

    const ts = m.timestamp || m.created_at || m.sent_at || null;

    return {
      id: m.id || `msg-${idx}`,
      isAgent,
      text,
      timestamp: ts,
    };
  });
}

function getStageDisplay(activeCase) {
  if (activeCase.escalation) {
    return activeCase.escalation.resolved ? 'Stage_Resolved' : 'Stage_Escalated';
  }
  if (activeCase.status === 'SERVICE_BOOKED') return 'Stage_Booked';
  if (activeCase.status === 'RESOLVED') return 'Stage_Resolved';
  if (activeCase.status === 'ESCALATED') return 'Stage_Escalated';
  return 'Stage_New';
}

function StepperNode({ number, title, subtitle, state, action }) {
  // state: 'done' | 'warning' | 'pending'
  const circleStyles =
    state === 'done'
      ? 'bg-[#047857] border-[#047857] text-white'
      : state === 'warning'
      ? 'bg-[#FFFBEB] border-[#B45309] text-[#B45309]'
      : 'bg-white border-zinc-300 text-zinc-400';

  return (
    <div className="flex items-start gap-2.5 min-w-0">
      <div
        className={`h-6 w-6 shrink-0 rounded-full border flex items-center justify-center text-[11px] font-semibold ${circleStyles}`}
      >
        {state === 'done' ? (
          <Check className="h-3.5 w-3.5" />
        ) : state === 'warning' ? (
          <PhoneCall className="h-3 w-3" />
        ) : (
          number
        )}
      </div>
      <div className="min-w-0">
        <p className="text-xs font-semibold text-[#09090B] leading-tight">
          {title}
        </p>
        <p className="mt-0.5 text-[11px] text-[#71717A] truncate">{subtitle}</p>
        {action}
      </div>
    </div>
  );
}

export default function CaseDossier({
  activeCase,
  onResolveEscalation,
  resolvingId,
  onRunNextFollowup,
  runningFollowupId,
}) {
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState(null);
  const [messages, setMessages] = useState([]);
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [voiceNonce, setVoiceNonce] = useState(() => Date.now());

  const openVoiceModal = () => {
    setVoiceNonce(Date.now());
    setVoiceModalOpen(true);
  };

  const loadChat = async (phone, signal) => {
    if (!phone) {
      setMessages([]);
      return;
    }
    setChatLoading(true);
    setChatError(null);
    try {
      const data = await fetchWhatsAppChat(phone, signal ? { signal } : {});
      if (!signal?.aborted) {
        setMessages(extractMessages(data));
      }
    } catch (err) {
      if (err.name === 'AbortError') return;
      setChatError(err.message || 'Unable to load WhatsApp transcript');
      setMessages([]);
    } finally {
      if (!signal?.aborted) {
        setChatLoading(false);
      }
    }
  };

  useEffect(() => {
    setVoiceModalOpen(false);
  }, [activeCase?.key]);

  useEffect(() => {
    if (!voiceModalOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setVoiceModalOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [voiceModalOpen]);

  const voiceIframeUrl = useMemo(() => {
    if (!activeCase || !voiceModalOpen) return '';
    const params = new URLSearchParams({
      caller_id: `voltcare-${activeCase.id || voiceNonce}`,
      phone_number: activeCase.phone_number || '+918270657565',
      caller_name: activeCase.owner_name || 'Rider',
      reg_number: activeCase.reg_number || '',
      vehicle_model: activeCase.vehicle_model || '',
    });
    return `${KIPPS_VOICEBOT_BASE_URL}?${params.toString()}`;
  }, [
    voiceModalOpen,
    voiceNonce,
    activeCase?.id,
    activeCase?.phone_number,
    activeCase?.owner_name,
    activeCase?.reg_number,
    activeCase?.vehicle_model,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    loadChat(activeCase?.phone_number, controller.signal);
    return () => controller.abort();
  }, [activeCase?.phone_number]);

  if (!activeCase) {
    return (
      <main className="flex-1 bg-[#F6F6F4] overflow-y-auto p-6 flex items-center justify-center">
        <div className="max-w-sm rounded-xl border border-[#E4E4E7] bg-white p-8 text-center shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <p className="text-sm font-semibold text-[#09090B]">
            Select a rider case from the queue
          </p>
          <p className="mt-1 text-xs text-[#71717A]">
            Vehicle telemetry, escalation controls, workflow progress, and live WhatsApp transcripts appear here.
          </p>
        </div>
      </main>
    );
  }

  const warrantyActive =
    String(activeCase.warranty_status || '').toUpperCase() === 'ACTIVE';
  const escalation = activeCase.escalation;
  const stageLabel = getStageDisplay(activeCase);
  const isResolving = escalation && resolvingId === escalation.id;

  const crmSaved = Boolean(activeCase.kipps_contact_id || activeCase.phone_number);
  const triageDone = Boolean(activeCase.ai_action_taken || activeCase.issue_summary);
  const f1Done = Boolean(activeCase.followup_1_sent);
  const f2Done = Boolean(activeCase.followup_2_sent);
  const voiceTriggered = Boolean(activeCase.voice_fallback_triggered);
  const isRunningFollowup = Boolean(activeCase.id && runningFollowupId === activeCase.id);
  const hasPendingFollowup = Boolean(activeCase.id && (!f1Done || !f2Done));
  const isStep4Active = voiceTriggered || f2Done;

  return (
    <main className="flex-1 bg-[#F6F6F4] overflow-y-auto p-6 space-y-5">
      {/* Card 1: Rider & Vehicle Dossier */}
      <section className="rounded-xl border border-[#E4E4E7] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="p-5 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-semibold tracking-tight text-[#09090B]">
                {activeCase.owner_name || activeCase.phone_number || 'Unknown Rider'}
              </h1>
              {activeCase.reg_number && (
                <span className="rounded border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-xs font-semibold text-[#09090B]">
                  {activeCase.reg_number}
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-zinc-600">
              {activeCase.vehicle_model || 'Electric Two-Wheeler'}
              {activeCase.service_slot
                ? ` · ${activeCase.service_slot.center_name} (${activeCase.service_slot.slot_date} ${activeCase.service_slot.slot_time})`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeCase.warranty_status && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                  warrantyActive
                    ? 'bg-[#ECFDF5] text-[#047857]'
                    : 'bg-[#FFFBEB] text-[#B45309]'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {warrantyActive ? 'Warranty Active' : 'Warranty Expired'}
              </span>
            )}

            {activeCase.job_card_id && (
              <span className="inline-flex items-center rounded-md bg-[#F0FDFA] px-2.5 py-1 font-mono text-xs font-semibold text-[#0F766E]">
                {activeCase.job_card_id}
              </span>
            )}

            <button
              type="button"
              onClick={openVoiceModal}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#E4E4E7] bg-white px-3 py-1.5 text-xs font-medium text-[#09090B] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:bg-zinc-50"
            >
              <Phone className="h-3.5 w-3.5 text-zinc-700" />
              Voice Callback
            </button>
          </div>
        </div>

        <div className="border-t border-zinc-100 bg-zinc-50/60 px-5 py-2.5 rounded-b-xl flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#71717A]">
          <span className="font-mono text-zinc-700">{activeCase.phone_number}</span>
          <span>·</span>
          <span>{activeCase.language || 'Tanglish'}</span>
          <span>·</span>
          <span className="text-[#047857] font-medium">Kipps CRM Synced</span>
          <span>·</span>
          <span className="font-mono text-zinc-700">{stageLabel}</span>
        </div>
      </section>

      {/* Card 2: L3 Safety Escalation Banner (ONLY when escalation exists) */}
      {escalation && (
        <section className="rounded-xl border border-[#FECACA] border-l-[3px] border-l-[#B91C1C] bg-[#FEF2F2] p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-[#B91C1C] shrink-0" />
              <h2 className="text-sm font-semibold text-[#B91C1C]">
                AI Stopped Automatically — Human Handoff Required
              </h2>
            </div>

            <div className="flex items-center gap-2">
              <span className="rounded border border-[#FECACA] bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-[#B91C1C]">
                {escalation.urgency}
              </span>
              {escalation.resolved && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#ECFDF5] px-2.5 py-0.5 text-xs font-semibold text-[#047857]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Resolved & Synced
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-[#FECACA]/70 bg-white p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                Trigger Reason
              </p>
              <p className="mt-1 text-sm text-[#09090B] leading-relaxed">
                {escalation.trigger_reason}
              </p>
            </div>

            <div className="rounded-lg border border-[#FECACA]/70 bg-white p-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#71717A]">
                Steps AI Already Tried
              </p>
              <p className="mt-1 text-sm text-zinc-700 leading-relaxed">
                {escalation.steps_already_tried || 'None recorded'}
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-[#FECACA]/80 bg-white p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#B91C1C]">
              AI Handoff Summary
            </p>
            <p className="mt-1 text-sm font-medium text-[#09090B] leading-relaxed">
              {escalation.ai_handoff_summary}
            </p>
          </div>

          {!escalation.resolved && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                disabled={isResolving}
                onClick={() => onResolveEscalation(escalation)}
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#09090B] px-4 py-2 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isResolving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                {isResolving ? 'Syncing to Kipps...' : 'Mark Resolved & Sync Kipps'}
              </button>
            </div>
          )}
        </section>
      )}

      {/* Card 3: Kipps Autonomous Workflow Progress Bar */}
      <section className="rounded-xl border border-[#E4E4E7] bg-white p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#71717A]">
            Kipps Autonomous Workflow Progress
          </h2>
          <div className="flex items-center gap-2.5">
            {hasPendingFollowup && onRunNextFollowup && (
              <button
                type="button"
                disabled={isRunningFollowup}
                onClick={() => onRunNextFollowup(activeCase)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#E4E4E7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#09090B] transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isRunningFollowup ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Send className="h-3 w-3 text-zinc-600" />
                )}
                {isRunningFollowup ? 'Running...' : 'Run Next Follow-up'}
              </button>
            )}
            <span className="font-mono text-[11px] text-[#71717A]">
              {activeCase.severity} Pipeline
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 items-start">
          <StepperNode
            number="1"
            title="1. Kipps CRM Saved"
            subtitle={
              crmSaved
                ? `Synced (${activeCase.reg_number || 'Contact'})`
                : 'Waiting sync'
            }
            state={crmSaved ? 'done' : 'pending'}
          />

          <StepperNode
            number="2"
            title="2. AI Triage & Action"
            subtitle={
              activeCase.severity === 'L2'
                ? activeCase.job_card_id || 'Slot booked'
                : activeCase.severity === 'L3'
                ? 'Handoff triggered'
                : triageDone
                ? 'Self-fix guided'
                : 'In triage'
            }
            state={triageDone ? 'done' : 'pending'}
          />

          <StepperNode
            number="3"
            title="3. Follow-up #1"
            subtitle={
              f1Done
                ? 'Sent via Kipps webhook'
                : activeCase.severity === 'L3'
                ? 'Paused for advisor'
                : 'Scheduled'
            }
            state={f1Done ? 'done' : 'pending'}
          />

          <StepperNode
            number="4"
            title="4. Follow-up #2 & Voice"
            subtitle={
              voiceTriggered
                ? 'Voicebot fallback active'
                : f2Done
                ? 'Sent'
                : 'Standby'
            }
            state={voiceTriggered ? 'warning' : f2Done ? 'done' : 'pending'}
            action={
              isStep4Active ? (
                <button
                  type="button"
                  onClick={openVoiceModal}
                  className="mt-1.5 inline-flex cursor-pointer items-center gap-1 rounded border border-[#E4E4E7] bg-zinc-50 px-2 py-0.5 text-[11px] font-medium text-[#09090B] transition hover:bg-zinc-100"
                >
                  <Phone className="h-2.5 w-2.5 text-zinc-700" />
                  Launch Voice Callback
                </button>
              ) : null
            }
          />
        </div>
      </section>

      {/* Card 4: Live WhatsApp Transcript */}
      <section className="rounded-xl border border-[#E4E4E7] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)] overflow-hidden">
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-zinc-600" />
            <h2 className="text-sm font-semibold text-[#09090B]">
              Live WhatsApp Transcript
            </h2>
            <span className="font-mono text-xs text-[#71717A]">
              {activeCase.phone_number}
            </span>
          </div>

          <button
            type="button"
            onClick={() => loadChat(activeCase.phone_number)}
            disabled={chatLoading}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-50 hover:text-[#09090B] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${chatLoading ? 'animate-spin' : ''}`} />
            Sync Chat
          </button>
        </div>

        <div className="p-5 max-h-80 overflow-y-auto">
          {chatLoading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#71717A]">
              <Loader2 className="h-4 w-4 animate-spin text-zinc-500" />
              Loading Kipps WhatsApp history...
            </div>
          ) : chatError ? (
            <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3.5 text-xs text-[#B91C1C]">
              {chatError}
            </div>
          ) : messages.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-200 bg-[#F6F6F4]/70 py-8 px-4 text-center">
              <Clock className="mx-auto h-5 w-5 text-zinc-400" />
              <p className="mt-2 text-xs font-medium text-zinc-700">
                No WhatsApp messages recorded yet for this contact
              </p>
              <p className="mt-0.5 text-[11px] text-[#71717A]">
                Messages exchanged with the Kipps WhatsApp Agent appear here automatically.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.isAgent ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[78%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
                      msg.isAgent
                        ? 'bg-[#ECFDF5] border border-emerald-200 text-[#09090B]'
                        : 'bg-zinc-100 border border-zinc-200 text-[#09090B]'
                    }`}
                  >
                    <div className="mb-1 flex items-center justify-between gap-4 text-[10px] font-semibold text-[#71717A]">
                      <span>
                        {msg.isAgent
                          ? 'VoltCare AI'
                          : activeCase.owner_name || 'Rider'}
                      </span>
                      {msg.timestamp && (
                        <span className="font-mono">
                          {formatIstTime(msg.timestamp)}
                        </span>
                      )}
                    </div>
                    <p className="whitespace-pre-wrap">{msg.text}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Kipps Voicebot Fallback Modal */}
      {voiceModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]"
          onClick={() => setVoiceModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Kipps Voicebot Callback"
            className="w-full max-w-[420px] rounded-xl border border-[#E4E4E7] bg-white shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-5 py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Phone className="h-4 w-4 text-[#09090B] shrink-0" />
                  <h3 className="text-sm font-semibold text-[#09090B] truncate">
                    {activeCase.owner_name || 'Rider'}
                  </h3>
                  {activeCase.reg_number && (
                    <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#09090B]">
                      {activeCase.reg_number}
                    </span>
                  )}
                </div>
                <p className="mt-1 font-mono text-xs text-[#71717A]">
                  {activeCase.phone_number || '+918270657565'}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setVoiceModalOpen(false)}
                aria-label="Close voice callback modal"
                className="inline-flex cursor-pointer items-center justify-center rounded-md border border-zinc-200 bg-white p-1 text-zinc-500 transition hover:bg-zinc-50 hover:text-[#09090B]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="bg-[#F6F6F4] p-4 flex justify-center">
              <div className="w-full max-w-[360px] overflow-hidden rounded-lg border border-[#E4E4E7] bg-white">
                <iframe
                  title="Kipps Voicebot Callback"
                  src={voiceIframeUrl}
                  allow="microphone"
                  className="block w-full h-[500px] border-0"
                />
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-zinc-200 bg-white px-5 py-3">
              <span className="text-[11px] text-[#71717A]">
                Kipps Voicebot Fallback · {activeCase.vehicle_model || 'VoltCare EV'}
              </span>
              <button
                type="button"
                onClick={() => setVoiceModalOpen(false)}
                className="inline-flex cursor-pointer items-center rounded-lg bg-[#09090B] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
