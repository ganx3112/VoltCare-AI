const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });

const crypto = require('crypto');
const express = require('express');
const cors = require('cors');

const supabase = require('./lib/supabaseClient');
const kippsClient = require('./services/kippsClient');
const followupScheduler = require('./services/followupScheduler');

const app = express();
const PORT = Number(process.env.PORT) || 5000;

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Request logging middleware
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    console.log(
      `[${new Date().toISOString()}] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${duration}ms)`
    );
  });
  next();
});

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

function createHttpError(status, message, details) {
  const err = new Error(message);
  err.status = status;
  if (details !== undefined) err.details = details;
  return err;
}

function generateJobCardId() {
  const digits = crypto.randomInt(1000, 9999);
  return `VC-2026-${digits}`;
}

function normalizeRegNumber(reg) {
  if (!reg) return '';
  return String(reg).replace(/\s+/g, '').toUpperCase();
}

function normalizeUrgency(urgency) {
  const val = String(urgency || '').trim().toUpperCase();
  if (val === 'L1_FAILED' || val === 'FAILED_L1') return 'L1_FAILED';
  if (val === 'HIGH_FRUSTRATION' || val === 'FRUSTRATED' || val === 'ANGRY') {
    return 'HIGH_FRUSTRATION';
  }
  return 'CRITICAL_SAFETY';
}

async function findVehicle({ reg_number, phone_number }) {
  const cleanReg = normalizeRegNumber(reg_number);
  const cleanPhone = kippsClient.normalizePhone(phone_number);

  if (cleanReg) {
    const { data, error } = await supabase
      .from('vehicles')
      .select('*')
      .ilike('reg_number', cleanReg)
      .maybeSingle();

    if (error) throw createHttpError(500, 'Failed to query vehicles', error.message);
    if (data) return data;
  }

  if (cleanPhone) {
    const { data, error } = await supabase
      .from('vehicles')
      .select('*')
      .eq('phone_number', cleanPhone)
      .maybeSingle();

    if (error) throw createHttpError(500, 'Failed to query vehicles by phone', error.message);
    if (data) return data;
  }

  return null;
}

/**
 * Resolves a phone number directly if provided, or looks up `owner_phone` / `phone_number`
 * from the Supabase `vehicles` table matching `reg_number` (trimmed, case-insensitive).
 */
async function resolvePhoneNumber(phone_number, reg_number) {
  const trimmedPhone = String(phone_number || '').trim();
  if (trimmedPhone) {
    return trimmedPhone;
  }

  const cleanReg = normalizeRegNumber(reg_number);
  if (!cleanReg) {
    return '';
  }

  const { data, error } = await supabase
    .from('vehicles')
    .select('*')
    .ilike('reg_number', cleanReg)
    .maybeSingle();

  if (error) {
    throw createHttpError(500, 'Failed to resolve phone number from vehicles', error.message);
  }

  const resolved = data?.owner_phone || data?.phone_number || '';
  return String(resolved).trim();
}

// Root status check
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'VoltCare AI Backend',
  });
});

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'voltcare-ai-backend',
    timestamp: new Date().toISOString(),
  });
});

// 1. Lookup Vehicle & Sync Kipps Contact (Stage_New)
app.post(
  '/api/tools/lookup-vehicle',
  asyncHandler(async (req, res) => {
    const { phone_number, reg_number, language } = req.body || {};

    if (!phone_number && !reg_number) {
      throw createHttpError(400, 'Either phone_number or reg_number is required');
    }

    const vehicle = await findVehicle({ reg_number, phone_number });

    if (!vehicle) {
      return res.status(404).json({
        found: false,
        message: 'Vehicle not found in VoltCare registry. Please verify the registration number.',
        reg_number: normalizeRegNumber(reg_number) || null,
      });
    }

    const effectivePhone = kippsClient.normalizePhone(phone_number || vehicle.phone_number);
    const effectiveLang = language || vehicle.preferred_language || 'Tanglish';

    const kippsResult = await kippsClient.upsertContact({
      phone_number: effectivePhone,
      name: vehicle.owner_name,
      language: effectiveLang,
      customFields: {
        vehicle_model: vehicle.vehicle_model,
        reg_number: vehicle.reg_number,
        warranty_status: vehicle.warranty_status,
      },
      tags: ['Stage_New'],
    });

    res.json({
      found: true,
      warranty_active: String(vehicle.warranty_status).toUpperCase() === 'ACTIVE',
      preferred_language: effectiveLang,
      vehicle: {
        id: vehicle.id,
        reg_number: vehicle.reg_number,
        owner_name: vehicle.owner_name,
        phone_number: effectivePhone,
        vehicle_model: vehicle.vehicle_model,
        purchase_date: vehicle.purchase_date,
        warranty_status: vehicle.warranty_status,
        warranty_expiry: vehicle.warranty_expiry,
        last_service_date: vehicle.last_service_date,
        odometer_km: vehicle.odometer_km,
      },
      kipps_sync: {
        action: kippsResult.action,
        contact_id: kippsResult.contact_id,
        stage: 'Stage_New',
      },
    });
  })
);

// 2. Log L1 Self-Fix Resolution (Stage_Resolved + L1_SelfFix + 2 follow-ups)
app.post(
  '/api/tools/log-l1-resolution',
  asyncHandler(async (req, res) => {
    const {
      phone_number,
      reg_number,
      language,
      issue_summary,
      ai_action_taken,
      owner_name,
      vehicle_model,
      warranty_status,
    } = req.body || {};

    const resolvedPhone = await resolvePhoneNumber(phone_number, reg_number);

    if (!resolvedPhone || !issue_summary) {
      throw createHttpError(400, 'phone_number (or valid reg_number) and issue_summary are required');
    }

    const normalizedPhone = kippsClient.normalizePhone(resolvedPhone);
    const vehicle = await findVehicle({ reg_number, phone_number: normalizedPhone });

    const effectiveReg = vehicle?.reg_number || normalizeRegNumber(reg_number) || null;
    const effectiveOwner = owner_name || vehicle?.owner_name || null;
    const effectiveModel = vehicle_model || vehicle?.vehicle_model || null;
    const effectiveWarranty = warranty_status || vehicle?.warranty_status || null;
    const effectiveLang = language || vehicle?.preferred_language || 'Tanglish';

    const kippsResult = await kippsClient.upsertContact({
      phone_number: normalizedPhone,
      name: effectiveOwner,
      language: effectiveLang,
      customFields: {
        ...(effectiveModel ? { vehicle_model: effectiveModel } : {}),
        ...(effectiveReg ? { reg_number: effectiveReg } : {}),
        ...(effectiveWarranty ? { warranty_status: effectiveWarranty } : {}),
        issue_severity: 'L1',
      },
      tags: ['L1_SelfFix', 'Stage_Resolved'],
    });

    const { data: ticket, error: ticketError } = await supabase
      .from('tickets')
      .insert({
        phone_number: normalizedPhone,
        reg_number: effectiveReg,
        kipps_contact_id: kippsResult.contact_id,
        language: effectiveLang,
        severity: 'L1',
        issue_summary,
        ai_action_taken: ai_action_taken || 'Guided L1 self-fix troubleshooting completed',
        status: 'RESOLVED',
      })
      .select()
      .single();

    if (ticketError) {
      throw createHttpError(500, 'Failed to insert L1 ticket into Supabase', ticketError.message);
    }

    const followups = followupScheduler.scheduleFollowups({
      ticketId: ticket.id,
      phone_number: normalizedPhone,
      reg_number: effectiveReg,
      severity: 'L1',
      owner_name: effectiveOwner,
      vehicle_model: effectiveModel,
    });

    res.status(201).json({
      success: true,
      ticket,
      kipps_sync: {
        action: kippsResult.action,
        contact_id: kippsResult.contact_id,
        tags: ['L1_SelfFix', 'Stage_Resolved'],
        issue_severity: 'L1',
      },
      followups,
    });
  })
);

// 3. Book L2 Service Slot (Stage_Booked + L2_ServiceBooked + job_card_id + 2 follow-ups)
app.post(
  '/api/tools/book-service-slot',
  asyncHandler(async (req, res) => {
    const {
      phone_number,
      reg_number,
      language,
      issue_summary,
      ai_action_taken,
      preferred_city,
    } = req.body || {};

    const resolvedPhone = await resolvePhoneNumber(phone_number, reg_number);

    if (!resolvedPhone || !issue_summary) {
      throw createHttpError(400, 'phone_number (or valid reg_number) and issue_summary are required');
    }

    const normalizedPhone = kippsClient.normalizePhone(resolvedPhone);
    const vehicle = await findVehicle({ reg_number, phone_number: normalizedPhone });

    const effectiveReg = vehicle?.reg_number || normalizeRegNumber(reg_number);
    if (!effectiveReg) {
      throw createHttpError(400, 'reg_number is required (or phone_number must match a registered vehicle)');
    }

    const effectiveLang = language || vehicle?.preferred_language || 'Tanglish';
    const warrantyStatus = vehicle?.warranty_status || 'UNKNOWN';

    // Find nearest available slot (preferring city if specified)
    let candidateSlot = null;
    let fallbackCityUsed = false;

    if (preferred_city) {
      const { data: citySlots, error: cityErr } = await supabase
        .from('service_slots')
        .select('*')
        .eq('is_booked', false)
        .ilike('city', preferred_city.trim())
        .order('slot_date', { ascending: true })
        .order('slot_time', { ascending: true })
        .limit(1);

      if (cityErr) throw createHttpError(500, 'Failed to query city service slots', cityErr.message);
      if (citySlots?.length) {
        candidateSlot = citySlots[0];
      }
    }

    if (!candidateSlot) {
      const { data: anySlots, error: anyErr } = await supabase
        .from('service_slots')
        .select('*')
        .eq('is_booked', false)
        .order('slot_date', { ascending: true })
        .order('slot_time', { ascending: true })
        .limit(1);

      if (anyErr) throw createHttpError(500, 'Failed to query available service slots', anyErr.message);
      if (!anySlots?.length) {
        throw createHttpError(409, 'No available service slots remaining');
      }
      candidateSlot = anySlots[0];
      if (preferred_city) fallbackCityUsed = true;
    }

    const jobCardId = generateJobCardId();

    const { data: bookedSlot, error: bookErr } = await supabase
      .from('service_slots')
      .update({
        is_booked: true,
        booked_reg_number: effectiveReg,
        job_card_id: jobCardId,
      })
      .eq('id', candidateSlot.id)
      .eq('is_booked', false)
      .select()
      .single();

    if (bookErr || !bookedSlot) {
      throw createHttpError(409, 'Selected service slot was just booked; please retry', bookErr?.message);
    }

    const kippsResult = await kippsClient.upsertContact({
      phone_number: normalizedPhone,
      name: vehicle?.owner_name,
      language: effectiveLang,
      customFields: {
        ...(vehicle?.vehicle_model ? { vehicle_model: vehicle.vehicle_model } : {}),
        reg_number: effectiveReg,
        warranty_status: warrantyStatus,
        issue_severity: 'L2',
        job_card_id: jobCardId,
      },
      tags: ['L2_ServiceBooked', 'Stage_Booked'],
    });

    const { data: ticket, error: ticketErr } = await supabase
      .from('tickets')
      .insert({
        job_card_id: jobCardId,
        phone_number: normalizedPhone,
        reg_number: effectiveReg,
        kipps_contact_id: kippsResult.contact_id,
        language: effectiveLang,
        severity: 'L2',
        issue_summary,
        ai_action_taken:
          ai_action_taken ||
          `Booked slot at ${bookedSlot.center_name} (${bookedSlot.city}) on ${bookedSlot.slot_date} at ${bookedSlot.slot_time}`,
        status: 'SERVICE_BOOKED',
      })
      .select()
      .single();

    if (ticketErr) {
      throw createHttpError(500, 'Slot booked but failed to insert ticket', ticketErr.message);
    }

    const followups = followupScheduler.scheduleFollowups({
      ticketId: ticket.id,
      phone_number: normalizedPhone,
      reg_number: effectiveReg,
      severity: 'L2',
      owner_name: vehicle?.owner_name,
      vehicle_model: vehicle?.vehicle_model,
      job_card_id: jobCardId,
    });

    res.status(201).json({
      success: true,
      job_card_id: jobCardId,
      warranty_status: warrantyStatus,
      warranty_covered: String(warrantyStatus).toUpperCase() === 'ACTIVE',
      fallback_city_used: fallbackCityUsed,
      slot: bookedSlot,
      ticket,
      kipps_sync: {
        action: kippsResult.action,
        contact_id: kippsResult.contact_id,
        tags: ['L2_ServiceBooked', 'Stage_Booked'],
        issue_severity: 'L2',
        job_card_id: jobCardId,
      },
      followups,
    });
  })
);

// 4. Trigger L3 Safety / Escalation (Stage_Escalated + L3_SafetyEmergency + Realtime escalations + optional RSA webhook)
app.post(
  '/api/tools/trigger-escalation',
  asyncHandler(async (req, res) => {
    const {
      phone_number,
      reg_number,
      language,
      urgency,
      trigger_reason,
      issue_summary,
      reason,
      steps_already_tried,
      ai_handoff_summary,
      assigned_advisor,
    } = req.body || {};

    const resolvedPhone = await resolvePhoneNumber(phone_number, reg_number);
    const effectiveReason = [trigger_reason, issue_summary, reason]
      .map((val) => (typeof val === 'string' ? val.trim() : val))
      .find(Boolean);

    if (!resolvedPhone || !effectiveReason) {
      throw createHttpError(
        400,
        'phone_number (or valid reg_number) and trigger_reason (or issue_summary / reason) are required'
      );
    }

    const normalizedPhone = kippsClient.normalizePhone(resolvedPhone);
    const vehicle = await findVehicle({ reg_number, phone_number: normalizedPhone });

    const effectiveReg = vehicle?.reg_number || normalizeRegNumber(reg_number) || null;
    const effectiveOwner = vehicle?.owner_name || req.body?.owner_name || 'Unknown Owner';
    const effectiveModel = vehicle?.vehicle_model || req.body?.vehicle_model || 'Unknown EV';
    const effectiveWarranty = vehicle?.warranty_status || req.body?.warranty_status || 'UNKNOWN';
    const effectiveLang = language || vehicle?.preferred_language || 'Tanglish';
    const effectiveUrgency = normalizeUrgency(urgency);
    const effectiveHandoff =
      ai_handoff_summary ||
      `L3 escalation triggered for ${effectiveModel} (${effectiveReg || 'N/A'}). Reason: ${effectiveReason}`;

    const kippsResult = await kippsClient.upsertContact({
      phone_number: normalizedPhone,
      name: vehicle?.owner_name || req.body?.owner_name,
      language: effectiveLang,
      customFields: {
        ...(vehicle?.vehicle_model || req.body?.vehicle_model
          ? { vehicle_model: effectiveModel }
          : {}),
        ...(effectiveReg ? { reg_number: effectiveReg } : {}),
        ...(effectiveWarranty !== 'UNKNOWN' ? { warranty_status: effectiveWarranty } : {}),
        issue_severity: 'L3',
      },
      tags: ['L3_SafetyEmergency', 'Stage_Escalated'],
    });

    const { data: ticket, error: ticketErr } = await supabase
      .from('tickets')
      .insert({
        phone_number: normalizedPhone,
        reg_number: effectiveReg,
        kipps_contact_id: kippsResult.contact_id,
        language: effectiveLang,
        severity: 'L3',
        issue_summary: effectiveReason,
        ai_action_taken: steps_already_tried || effectiveHandoff,
        status: 'ESCALATED',
      })
      .select()
      .single();

    if (ticketErr) {
      throw createHttpError(500, 'Failed to insert L3 ticket', ticketErr.message);
    }

    const { data: escalation, error: escErr } = await supabase
      .from('escalations')
      .insert({
        ticket_id: ticket.id,
        phone_number: normalizedPhone,
        reg_number: effectiveReg,
        owner_name: effectiveOwner,
        vehicle_model: effectiveModel,
        warranty_status: effectiveWarranty,
        urgency: effectiveUrgency,
        trigger_reason: effectiveReason,
        steps_already_tried: steps_already_tried || 'None — immediate safety escalation',
        ai_handoff_summary: effectiveHandoff,
        assigned_advisor: assigned_advisor || 'Unassigned',
        resolved: false,
      })
      .select()
      .single();

    if (escErr) {
      throw createHttpError(500, 'Ticket created but failed to insert escalation', escErr.message);
    }

    const rsaCampaignUuid =
      process.env.KIPPS_RSA_WEBHOOK_UUID || process.env.KIPPS_VOICEBOT_CAMPAIGN_UUID;
    const rsaWebhook = await kippsClient.triggerCampaignWebhook(rsaCampaignUuid, {
      phone_number: normalizedPhone,
      first_name: effectiveOwner,
      reg_number: effectiveReg,
      vehicle_model: effectiveModel,
      warranty_status: effectiveWarranty,
      urgency: effectiveUrgency,
      trigger_reason: effectiveReason,
      ticket_id: ticket.id,
      escalation_id: escalation.id,
    });

    res.status(201).json({
      success: true,
      ticket,
      escalation,
      kipps_sync: {
        action: kippsResult.action,
        contact_id: kippsResult.contact_id,
        tags: ['L3_SafetyEmergency', 'Stage_Escalated'],
        issue_severity: 'L3',
      },
      rsa_webhook: rsaWebhook,
    });
  })
);

// 5. Dashboard Overview (KPIs + recent tickets & escalations)
app.get(
  '/api/dashboard/overview',
  asyncHandler(async (req, res) => {
    const [ticketsRes, escalationsRes, slotsRes, vehiclesRes] = await Promise.all([
      supabase.from('tickets').select('*').order('created_at', { ascending: false }).limit(50),
      supabase.from('escalations').select('*').order('created_at', { ascending: false }).limit(50),
      supabase.from('service_slots').select('*'),
      supabase.from('vehicles').select('*'),
    ]);

    if (ticketsRes.error) {
      throw createHttpError(500, 'Failed to fetch tickets', ticketsRes.error.message);
    }
    if (escalationsRes.error) {
      throw createHttpError(500, 'Failed to fetch escalations', escalationsRes.error.message);
    }
    if (slotsRes.error) {
      throw createHttpError(500, 'Failed to fetch service slots', slotsRes.error.message);
    }
    if (vehiclesRes.error) {
      throw createHttpError(500, 'Failed to fetch vehicles', vehiclesRes.error.message);
    }

    const tickets = ticketsRes.data || [];
    const escalations = escalationsRes.data || [];
    const slots = slotsRes.data || [];
    const vehicles = vehiclesRes.data || [];

    const vehicleByReg = new Map();
    const vehicleByPhone = new Map();
    for (const v of vehicles) {
      const normReg = normalizeRegNumber(v.reg_number);
      const normPhone = kippsClient.normalizePhone(v.phone_number);
      if (normReg) vehicleByReg.set(normReg, v);
      if (normPhone) vehicleByPhone.set(normPhone, v);
    }

    const slotByJobCard = new Map();
    for (const s of slots) {
      if (s.job_card_id) slotByJobCard.set(s.job_card_id, s);
    }

    const escalationByTicketId = new Map();
    for (const esc of escalations) {
      if (esc.ticket_id) escalationByTicketId.set(esc.ticket_id, esc);
    }

    const matchVehicle = (regNumber, phoneNumber) => {
      const normReg = normalizeRegNumber(regNumber);
      const normPhone = kippsClient.normalizePhone(phoneNumber);
      return (
        (normReg && vehicleByReg.get(normReg)) ||
        (normPhone && vehicleByPhone.get(normPhone)) ||
        null
      );
    };

    const enrichedTickets = tickets.map((t) => {
      const v = matchVehicle(t.reg_number, t.phone_number);
      const esc = escalationByTicketId.get(t.id);
      const slot = t.job_card_id ? slotByJobCard.get(t.job_card_id) || null : null;

      return {
        ...t,
        owner_name: t.owner_name || v?.owner_name || esc?.owner_name || null,
        vehicle_model: t.vehicle_model || v?.vehicle_model || esc?.vehicle_model || null,
        warranty_status: t.warranty_status || v?.warranty_status || esc?.warranty_status || null,
        ...(slot
          ? {
              service_slot: {
                center_name: slot.center_name,
                city: slot.city,
                slot_date: slot.slot_date,
                slot_time: slot.slot_time,
              },
            }
          : {}),
      };
    });

    const enrichedEscalations = escalations.map((e) => {
      const v = matchVehicle(e.reg_number, e.phone_number);
      return {
        ...e,
        owner_name: e.owner_name || v?.owner_name || null,
        vehicle_model: e.vehicle_model || v?.vehicle_model || null,
        warranty_status: e.warranty_status || v?.warranty_status || null,
      };
    });

    const l1Deflected = tickets.filter((t) => t.severity === 'L1').length;
    const l2Booked = tickets.filter((t) => t.severity === 'L2').length;
    const l3ActiveEscalations = escalations.filter((e) => !e.resolved).length;
    const resolvedEscalations = escalations.filter((e) => e.resolved).length;
    const availableSlots = slots.filter((s) => !s.is_booked).length;

    res.json({
      kpis: {
        l1_deflected: l1Deflected,
        l2_booked: l2Booked,
        l3_active_escalations: l3ActiveEscalations,
        resolved_escalations: resolvedEscalations,
        total_tickets: tickets.length,
        available_service_slots: availableSlots,
      },
      recent_tickets: enrichedTickets.slice(0, 20),
      recent_escalations: enrichedEscalations.slice(0, 20),
    });
  })
);

// 6. Live Kipps WhatsApp Conversation History
app.get(
  '/api/dashboard/chat/:phone',
  asyncHandler(async (req, res) => {
    const { phone } = req.params;
    const normalizedPhone = kippsClient.normalizePhone(phone);
    if (!normalizedPhone) {
      throw createHttpError(400, 'Phone parameter is required');
    }

    const conversation = await kippsClient.getWhatsAppConversation(phone);
    res.json({
      phone_number: normalizedPhone,
      conversation,
    });
  })
);

// 7. Resolve Escalation + Move Kipps Contact to Stage_Resolved
app.post(
  '/api/dashboard/escalations/:id/resolve',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const { assigned_advisor } = req.body || {};

    const updateFields = { resolved: true };
    if (assigned_advisor) {
      updateFields.assigned_advisor = assigned_advisor;
    }

    const { data: escalation, error: escErr } = await supabase
      .from('escalations')
      .update(updateFields)
      .eq('id', id)
      .select()
      .single();

    if (escErr || !escalation) {
      throw createHttpError(404, `Escalation ${id} not found`, escErr?.message);
    }

    if (escalation.ticket_id) {
      const { error: ticketErr } = await supabase
        .from('tickets')
        .update({
          status: 'RESOLVED',
          updated_at: new Date().toISOString(),
        })
        .eq('id', escalation.ticket_id);

      if (ticketErr) {
        console.error('Failed to update linked ticket status:', ticketErr.message);
      }
    }

    let kippsSync = null;
    if (escalation.phone_number) {
      const kippsResult = await kippsClient.upsertContact({
        phone_number: escalation.phone_number,
        name: escalation.owner_name,
        tags: ['Stage_Resolved'],
      });
      kippsSync = {
        action: kippsResult.action,
        contact_id: kippsResult.contact_id,
        stage: 'Stage_Resolved',
      };
    }

    res.json({
      success: true,
      escalation,
      kipps_sync: kippsSync,
    });
  })
);

// 8. Execute Next Automated Follow-up Step (Followup_1_Sent -> Followup_2_Sent) & Sync to Kipps
app.post(
  '/api/dashboard/tickets/:id/run-followup',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!id) {
      throw createHttpError(400, 'Ticket id is required');
    }

    const { data: ticket, error: ticketErr } = await supabase
      .from('tickets')
      .select('*')
      .eq('id', id)
      .single();

    if (ticketErr || !ticket) {
      throw createHttpError(404, `Ticket ${id} not found`, ticketErr?.message);
    }

    if (ticket.followup_1_sent && ticket.followup_2_sent) {
      return res.json({
        success: true,
        already_completed: true,
        step_executed: null,
        followup_tag: null,
        ticket,
        kipps_sync: null,
      });
    }

    const isStep1 = !ticket.followup_1_sent;
    const stepExecuted = isStep1 ? 1 : 2;
    const followupTag = isStep1 ? 'Followup_1_Sent' : 'Followup_2_Sent';
    const followupType = isStep1
      ? ticket.severity === 'L2'
        ? 'PRE_SERVICE_CHECKLIST'
        : 'L1_HEALTH_CHECK'
      : ticket.severity === 'L2'
      ? 'PREVENTIVE_SERVICE_REMINDER'
      : 'SATISFACTION_RATING';

    const shouldTriggerVoiceFallback = !isStep1 && ticket.status !== 'CUSTOMER_REPLIED';

    const updateFields = isStep1
      ? {
          followup_1_sent: true,
          updated_at: new Date().toISOString(),
        }
      : {
          followup_2_sent: true,
          voice_fallback_triggered: shouldTriggerVoiceFallback,
          updated_at: new Date().toISOString(),
        };

    const { data: updatedTicket, error: updateErr } = await supabase
      .from('tickets')
      .update(updateFields)
      .eq('id', id)
      .select()
      .single();

    if (updateErr || !updatedTicket) {
      throw createHttpError(500, 'Failed to update ticket follow-up status', updateErr?.message);
    }

    if (!isStep1) {
      followupScheduler.clearFollowups(ticket.id);
    }

    const vehicle = await findVehicle({
      reg_number: ticket.reg_number,
      phone_number: ticket.phone_number,
    });
    const targetPhone = ticket.phone_number || vehicle?.owner_phone || vehicle?.phone_number || '';
    const ownerName = vehicle?.owner_name || null;
    const vehicleModel = vehicle?.vehicle_model || null;

    let kippsSync = null;
    if (targetPhone) {
      const kippsResult = await kippsClient.upsertContact({
        phone_number: targetPhone,
        name: ownerName,
        language: ticket.language || vehicle?.preferred_language,
        customFields: {
          ...(vehicleModel ? { vehicle_model: vehicleModel } : {}),
          ...(ticket.reg_number ? { reg_number: ticket.reg_number } : {}),
          followup_note: `${followupTag} (${followupType})`,
        },
        tags: [followupTag],
      });
      kippsSync = {
        action: kippsResult.action,
        contact_id: kippsResult.contact_id,
        tag: followupTag,
      };
    }

    const campaignUuid = isStep1
      ? process.env.KIPPS_FOLLOWUP_CAMPAIGN_UUID
      : process.env.KIPPS_VOICEBOT_CAMPAIGN_UUID || process.env.KIPPS_FOLLOWUP_CAMPAIGN_UUID;

    let webhookResult = { skipped: true, reason: 'Campaign UUID is not configured' };
    if (targetPhone && campaignUuid) {
      try {
        webhookResult = await kippsClient.triggerCampaignWebhook(campaignUuid, {
          phone_number: targetPhone,
          first_name: ownerName || undefined,
          ticket_id: ticket.id,
          reg_number: ticket.reg_number,
          vehicle_model: vehicleModel || undefined,
          severity: ticket.severity,
          job_card_id: ticket.job_card_id || undefined,
          followup_stage: stepExecuted,
          followup_type: followupType,
          ...(isStep1 ? {} : { voice_fallback_triggered: shouldTriggerVoiceFallback }),
        });
      } catch (webhookErr) {
        console.error(`[ManualFollowup${stepExecuted}] Webhook error for ${ticket.id}:`, webhookErr.message);
        webhookResult = { skipped: false, error: webhookErr.message };
      }
    }

    res.json({
      success: true,
      already_completed: false,
      step_executed: stepExecuted,
      followup_tag: followupTag,
      followup_type: followupType,
      ticket: updatedTicket,
      kipps_sync: kippsSync,
      webhook: webhookResult,
    });
  })
);

// 404 fallback
app.use((req, res) => {
  res.status(404).json({
    error: true,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// Centralized error handler
app.use((err, req, res, next) => {
  const status = err.status || err.response?.status || 500;
  const details = err.details || err.response?.data || undefined;
  console.error(`[ERROR] ${req.method} ${req.originalUrl} -> ${status}:`, err.message);
  if (details) {
    console.error('[ERROR DETAILS]:', typeof details === 'string' ? details : JSON.stringify(details));
  }

  res.status(status).json({
    error: true,
    message: err.message || 'Internal server error',
    ...(details ? { details } : {}),
  });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`VoltCare AI backend listening on http://localhost:${PORT}`);
  });
}

module.exports = { app };
