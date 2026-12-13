const supabase = require('../lib/supabaseClient');
const kippsClient = require('./kippsClient');

const activeTimers = new Map();

function getFollowupDelays() {
  const followup1DelayMs = Number(process.env.FOLLOWUP_1_DELAY_MS) || 60000;
  const followup2DelayMs = Number(process.env.FOLLOWUP_2_DELAY_MS) || 120000;
  return { followup1DelayMs, followup2DelayMs };
}

function clearFollowups(ticketId) {
  const timers = activeTimers.get(ticketId);
  if (timers) {
    clearTimeout(timers.t1);
    clearTimeout(timers.t2);
    activeTimers.delete(ticketId);
  }
}

function clearAllFollowups() {
  for (const ticketId of activeTimers.keys()) {
    clearFollowups(ticketId);
  }
}

async function runFollowup1({
  ticketId,
  phone_number,
  reg_number,
  severity,
  owner_name,
  vehicle_model,
  job_card_id,
}) {
  const followupType =
    severity === 'L2' ? 'PRE_SERVICE_CHECKLIST' : 'L1_HEALTH_CHECK';

  try {
    const { error } = await supabase
      .from('tickets')
      .update({
        followup_1_sent: true,
        updated_at: new Date().toISOString(),
      })
      .eq('id', ticketId);

    if (error) {
      console.error(`[Followup1] Supabase update failed for ${ticketId}:`, error.message);
    }

    const webhookRes = await kippsClient.triggerCampaignWebhook(
      process.env.KIPPS_FOLLOWUP_CAMPAIGN_UUID,
      {
        phone_number,
        first_name: owner_name || undefined,
        ticket_id: ticketId,
        reg_number,
        vehicle_model,
        severity,
        job_card_id: job_card_id || undefined,
        followup_stage: 1,
        followup_type: followupType,
      }
    );

    console.log(
      `[Followup1] Ticket ${ticketId} (${followupType}) processed:`,
      webhookRes.skipped ? 'webhook skipped (UUID unset)' : 'webhook triggered'
    );
  } catch (err) {
    console.error(`[Followup1] Error for ticket ${ticketId}:`, err.message);
  }
}

async function runFollowup2({
  ticketId,
  phone_number,
  reg_number,
  severity,
  owner_name,
  vehicle_model,
  job_card_id,
}) {
  const followupType =
    severity === 'L2' ? 'PREVENTIVE_SERVICE_REMINDER' : 'SATISFACTION_RATING';

  try {
    const { data: ticket, error: fetchErr } = await supabase
      .from('tickets')
      .select('id, status')
      .eq('id', ticketId)
      .single();

    if (fetchErr) {
      console.error(`[Followup2] Ticket fetch failed for ${ticketId}:`, fetchErr.message);
      return;
    }

    const shouldTriggerVoiceFallback = ticket?.status !== 'CUSTOMER_REPLIED';

    const { error: updateErr } = await supabase
      .from('tickets')
      .update({
        followup_2_sent: true,
        voice_fallback_triggered: shouldTriggerVoiceFallback,
        updated_at: new Date().toISOString(),
      })
      .eq('id', ticketId);

    if (updateErr) {
      console.error(`[Followup2] Supabase update failed for ${ticketId}:`, updateErr.message);
    }

    const campaignUuid =
      process.env.KIPPS_VOICEBOT_CAMPAIGN_UUID || process.env.KIPPS_FOLLOWUP_CAMPAIGN_UUID;

    const webhookRes = await kippsClient.triggerCampaignWebhook(campaignUuid, {
      phone_number,
      first_name: owner_name || undefined,
      ticket_id: ticketId,
      reg_number,
      vehicle_model,
      severity,
      job_card_id: job_card_id || undefined,
      followup_stage: 2,
      followup_type: followupType,
      voice_fallback_triggered: shouldTriggerVoiceFallback,
    });

    console.log(
      `[Followup2] Ticket ${ticketId} (${followupType}, voice_fallback=${shouldTriggerVoiceFallback}) processed:`,
      webhookRes.skipped ? 'webhook skipped (UUID unset)' : 'webhook triggered'
    );
  } catch (err) {
    console.error(`[Followup2] Error for ticket ${ticketId}:`, err.message);
  } finally {
    activeTimers.delete(ticketId);
  }
}

/**
 * Schedules automated Follow-up 1 and Follow-up 2 timers for a ticket.
 */
function scheduleFollowups(params) {
  const { ticketId } = params;
  if (!ticketId) {
    throw new Error('ticketId is required to schedule follow-ups');
  }

  clearFollowups(ticketId);
  const { followup1DelayMs, followup2DelayMs } = getFollowupDelays();

  const t1 = setTimeout(() => {
    runFollowup1(params);
  }, followup1DelayMs);

  const t2 = setTimeout(() => {
    runFollowup2(params);
  }, followup2DelayMs);

  // Allow short-lived test scripts to exit cleanly without hanging on background timers
  if (typeof t1.unref === 'function') t1.unref();
  if (typeof t2.unref === 'function') t2.unref();

  activeTimers.set(ticketId, { t1, t2 });

  return {
    scheduled: true,
    ticket_id: ticketId,
    followup_1_delay_ms: followup1DelayMs,
    followup_2_delay_ms: followup2DelayMs,
  };
}

module.exports = {
  scheduleFollowups,
  clearFollowups,
  clearAllFollowups,
  getFollowupDelays,
};
