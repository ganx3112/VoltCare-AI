const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });

const assert = require('assert');
const axios = require('axios');

const { app } = require('./server');
const supabase = require('./lib/supabaseClient');
const kippsClient = require('./services/kippsClient');
const followupScheduler = require('./services/followupScheduler');

const SHOULD_CLEANUP = process.argv.includes('--cleanup');

function logPass(label, details = '') {
  console.log(`✅ PASS: ${label}${details ? ` — ${details}` : ''}`);
}

async function main() {
  let server;
  const createdTicketIds = [];
  const createdEscalationIds = [];
  const createdContactIds = new Set();
  let bookedSlotId = null;

  try {
    server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const http = axios.create({ baseURL: baseUrl, timeout: 20000, proxy: false });

    console.log(`\n🚀 VoltCare AI E2E Test Server running on ${baseUrl}\n`);

    // 0. Health check
    const healthRes = await http.get('/health');
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.data.status, 'ok');
    logPass('GET /health', JSON.stringify(healthRes.data));

    // 1. Lookup Vehicle (TN09EV4521 - Ganesh Kumar)
    console.log('\n--- 1. Testing POST /api/tools/lookup-vehicle ---');
    const lookupRes = await http.post('/api/tools/lookup-vehicle', {
      phone_number: '+918270657565',
      reg_number: 'TN09EV4521',
      language: 'Tamil',
    });
    assert.strictEqual(lookupRes.status, 200);
    assert.strictEqual(lookupRes.data.found, true);
    assert.strictEqual(lookupRes.data.warranty_active, true);
    assert.strictEqual(lookupRes.data.vehicle.reg_number, 'TN09EV4521');
    assert.ok(lookupRes.data.kipps_sync?.contact_id, 'Expected Kipps contact_id');
    createdContactIds.add(lookupRes.data.kipps_sync.contact_id);

    const kippsAfterLookup = await kippsClient.getContactByPhone('+918270657565');
    assert.ok(kippsAfterLookup, 'Expected contact in Kipps after lookup');
    assert.ok(
      kippsAfterLookup.tags.includes('Stage_New'),
      `Expected Stage_New tag, got: ${JSON.stringify(kippsAfterLookup.tags)}`
    );
    assert.strictEqual(kippsAfterLookup.custom_fields.reg_number, 'TN09EV4521');
    assert.strictEqual(kippsAfterLookup.custom_fields.vehicle_model, 'Ather 450X Gen 3');
    assert.strictEqual(kippsAfterLookup.custom_fields.warranty_status, 'ACTIVE');
    logPass(
      'POST /api/tools/lookup-vehicle',
      `Kipps contact ${kippsAfterLookup.id} synced with Stage_New & vehicle custom fields`
    );

    // 2. Log L1 Resolution (TN09EV4521)
    console.log('\n--- 2. Testing POST /api/tools/log-l1-resolution ---');
    const l1Res = await http.post('/api/tools/log-l1-resolution', {
      phone_number: '+918270657565',
      reg_number: 'TN09EV4521',
      language: 'Tamil',
      issue_summary: 'Scooter not shifting to Drive mode — side-stand sensor & kill-switch check',
      ai_action_taken: 'Guided owner to retract side stand, toggle motor kill switch, and power-cycle ignition.',
    });
    assert.strictEqual(l1Res.status, 201);
    assert.strictEqual(l1Res.data.success, true);
    assert.strictEqual(l1Res.data.ticket.severity, 'L1');
    assert.strictEqual(l1Res.data.ticket.status, 'RESOLVED');
    assert.strictEqual(l1Res.data.followups.scheduled, true);
    createdTicketIds.push(l1Res.data.ticket.id);
    createdContactIds.add(l1Res.data.kipps_sync.contact_id);

    const { data: dbL1Ticket, error: dbL1Err } = await supabase
      .from('tickets')
      .select('*')
      .eq('id', l1Res.data.ticket.id)
      .single();
    assert.ifError(dbL1Err);
    assert.strictEqual(dbL1Ticket.severity, 'L1');
    assert.strictEqual(dbL1Ticket.reg_number, 'TN09EV4521');

    const kippsAfterL1 = await kippsClient.getContactByPhone('+918270657565');
    assert.ok(kippsAfterL1.tags.includes('L1_SelfFix'), 'Expected L1_SelfFix tag');
    assert.ok(kippsAfterL1.tags.includes('Stage_Resolved'), 'Expected Stage_Resolved tag');
    assert.ok(!kippsAfterL1.tags.includes('Stage_New'), 'Stage_New should be replaced by Stage_Resolved');
    assert.strictEqual(kippsAfterL1.custom_fields.issue_severity, 'L1');
    logPass(
      'POST /api/tools/log-l1-resolution',
      `Supabase ticket ${dbL1Ticket.id} + Kipps tags ${JSON.stringify(kippsAfterL1.tags)}`
    );

    // 3. Book Service Slot (TN01EV8832 - Priya Selvam, EXPIRED warranty)
    console.log('\n--- 3. Testing POST /api/tools/book-service-slot ---');
    const l2Res = await http.post('/api/tools/book-service-slot', {
      phone_number: '+919888888888',
      reg_number: 'TN01EV8832',
      language: 'Tanglish',
      preferred_city: 'Chennai',
      issue_summary: 'Sudden 30% range drop and slow fast-charging above 60%',
      ai_action_taken: 'Checked EXPIRED warranty and booked nearest Chennai hub BMS inspection slot.',
    });
    assert.strictEqual(l2Res.status, 201);
    assert.strictEqual(l2Res.data.success, true);
    assert.match(l2Res.data.job_card_id, /^VC-2026-\d{4}$/);
    assert.strictEqual(l2Res.data.warranty_status, 'EXPIRED');
    assert.strictEqual(l2Res.data.warranty_covered, false);
    assert.strictEqual(l2Res.data.slot.is_booked, true);
    assert.strictEqual(l2Res.data.followups.scheduled, true);
    bookedSlotId = l2Res.data.slot.id;
    createdTicketIds.push(l2Res.data.ticket.id);
    createdContactIds.add(l2Res.data.kipps_sync.contact_id);

    const [{ data: dbSlot, error: dbSlotErr }, { data: dbL2Ticket, error: dbL2Err }] =
      await Promise.all([
        supabase.from('service_slots').select('*').eq('id', bookedSlotId).single(),
        supabase.from('tickets').select('*').eq('id', l2Res.data.ticket.id).single(),
      ]);
    assert.ifError(dbSlotErr);
    assert.ifError(dbL2Err);
    assert.strictEqual(dbSlot.is_booked, true);
    assert.strictEqual(dbSlot.booked_reg_number, 'TN01EV8832');
    assert.strictEqual(dbSlot.job_card_id, l2Res.data.job_card_id);
    assert.strictEqual(dbL2Ticket.severity, 'L2');
    assert.strictEqual(dbL2Ticket.job_card_id, l2Res.data.job_card_id);

    const kippsAfterL2 = await kippsClient.getContactByPhone('+919888888888');
    assert.ok(kippsAfterL2.tags.includes('L2_ServiceBooked'), 'Expected L2_ServiceBooked tag');
    assert.ok(kippsAfterL2.tags.includes('Stage_Booked'), 'Expected Stage_Booked tag');
    assert.strictEqual(kippsAfterL2.custom_fields.issue_severity, 'L2');
    assert.strictEqual(kippsAfterL2.custom_fields.job_card_id, l2Res.data.job_card_id);
    assert.strictEqual(kippsAfterL2.custom_fields.warranty_status, 'EXPIRED');
    logPass(
      'POST /api/tools/book-service-slot',
      `Job card ${l2Res.data.job_card_id}, slot ${dbSlot.center_name} (${dbSlot.slot_date} ${dbSlot.slot_time}), Kipps synced`
    );

    // 4. Trigger Escalation (KA05EV1104 - Arjun Mehta, L3 Safety Emergency)
    console.log('\n--- 4. Testing POST /api/tools/trigger-escalation ---');
    const l3Res = await http.post('/api/tools/trigger-escalation', {
      phone_number: '+919777777777',
      reg_number: 'KA05EV1104',
      language: 'Hindi',
      urgency: 'CRITICAL',
      trigger_reason: 'Battery overheating warning with smoke smell from underseat pack',
      steps_already_tried: 'Instructed rider to stop immediately, switch off main MCB, and stay 10m away.',
      ai_handoff_summary: 'CRITICAL thermal hazard on TVS iQube S (KA05EV1104). Rider safe on roadside; needs immediate RSA flatbed dispatch.',
    });
    assert.strictEqual(l3Res.status, 201);
    assert.strictEqual(l3Res.data.success, true);
    assert.strictEqual(l3Res.data.ticket.severity, 'L3');
    assert.strictEqual(l3Res.data.escalation.resolved, false);
    createdTicketIds.push(l3Res.data.ticket.id);
    createdEscalationIds.push(l3Res.data.escalation.id);
    createdContactIds.add(l3Res.data.kipps_sync.contact_id);

    const [{ data: dbL3Ticket, error: dbL3TErr }, { data: dbEsc, error: dbEscErr }] =
      await Promise.all([
        supabase.from('tickets').select('*').eq('id', l3Res.data.ticket.id).single(),
        supabase.from('escalations').select('*').eq('id', l3Res.data.escalation.id).single(),
      ]);
    assert.ifError(dbL3TErr);
    assert.ifError(dbEscErr);
    assert.strictEqual(dbL3Ticket.severity, 'L3');
    assert.strictEqual(dbEsc.urgency, 'CRITICAL_SAFETY');
    assert.strictEqual(dbEsc.resolved, false);
    assert.strictEqual(dbEsc.reg_number, 'KA05EV1104');

    const kippsAfterL3 = await kippsClient.getContactByPhone('+919777777777');
    assert.ok(kippsAfterL3.tags.includes('L3_SafetyEmergency'), 'Expected L3_SafetyEmergency tag');
    assert.ok(kippsAfterL3.tags.includes('Stage_Escalated'), 'Expected Stage_Escalated tag');
    assert.strictEqual(kippsAfterL3.custom_fields.issue_severity, 'L3');
    logPass(
      'POST /api/tools/trigger-escalation',
      `Escalation ${dbEsc.id} in Supabase + Kipps tags ${JSON.stringify(kippsAfterL3.tags)}`
    );

    // 5. Verify Dashboard Overview, Chat & Escalation Resolution
    console.log('\n--- 5. Testing Dashboard Endpoints ---');
    const overviewRes = await http.get('/api/dashboard/overview');
    assert.strictEqual(overviewRes.status, 200);
    assert.ok(overviewRes.data.kpis.l1_deflected >= 1);
    assert.ok(overviewRes.data.kpis.l2_booked >= 1);
    assert.ok(overviewRes.data.kpis.l3_active_escalations >= 1);
    logPass('GET /api/dashboard/overview', JSON.stringify(overviewRes.data.kpis));

    const chatRes = await http.get(`/api/dashboard/chat/${encodeURIComponent('+918270657565')}`);
    assert.strictEqual(chatRes.status, 200);
    logPass('GET /api/dashboard/chat/:phone', 'Live Kipps WhatsApp endpoint responded 200');

    const resolveRes = await http.post(`/api/dashboard/escalations/${dbEsc.id}/resolve`, {
      assigned_advisor: 'Vikram (Senior EV Advisor)',
    });
    assert.strictEqual(resolveRes.status, 200);
    assert.strictEqual(resolveRes.data.escalation.resolved, true);

    const kippsAfterResolve = await kippsClient.getContactByPhone('+919777777777');
    assert.ok(kippsAfterResolve.tags.includes('Stage_Resolved'), 'Expected Stage_Resolved tag');
    assert.ok(kippsAfterResolve.tags.includes('L3_SafetyEmergency'), 'Expected L3_SafetyEmergency preserved');
    logPass(
      'POST /api/dashboard/escalations/:id/resolve',
      `Escalation resolved & Kipps tags updated to ${JSON.stringify(kippsAfterResolve.tags)}`
    );

    if (SHOULD_CLEANUP) {
      console.log('\n--- Cleaning up test records (--cleanup) ---');
      if (bookedSlotId) {
        await supabase
          .from('service_slots')
          .update({ is_booked: false, booked_reg_number: null, job_card_id: null })
          .eq('id', bookedSlotId);
      }
      if (createdEscalationIds.length) {
        await supabase.from('escalations').delete().in('id', createdEscalationIds);
      }
      if (createdTicketIds.length) {
        await supabase.from('tickets').delete().in('id', createdTicketIds);
      }
      for (const cid of createdContactIds) {
        await kippsClient.kippsApi.delete(`/api/v1/contacts/contacts/${cid}/`);
      }
      logPass('Cleanup complete');
    }

    console.log('\n🎉 ALL E2E TESTS PASSED SUCCESSFULLY!');
  } finally {
    followupScheduler.clearAllFollowups();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

main().catch((err) => {
  console.error('\n❌ E2E TEST FAILED:', err.response?.data || err.message || err);
  process.exit(1);
});
