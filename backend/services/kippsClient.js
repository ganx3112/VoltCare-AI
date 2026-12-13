const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
const axios = require('axios');

const BASE_URL = (process.env.KIPPS_BASE_URL || 'https://backend.kipps.ai').replace(/\/+$/, '');
const API_KEY = process.env.KIPPS_API_KEY;

const kippsApi = axios.create({
  baseURL: BASE_URL,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
    ...(API_KEY ? { Authorization: `Api-Key ${API_KEY}` } : {}),
  },
});

function assertConfigured() {
  if (!process.env.KIPPS_API_KEY) {
    throw new Error('Missing KIPPS_API_KEY in environment');
  }
}

function normalizePhone(phoneNumber) {
  if (!phoneNumber) return '';
  const cleaned = String(phoneNumber).trim().replace(/[\s()-]/g, '');
  if (!cleaned) return '';
  return cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
}

function splitName(fullName) {
  if (!fullName || typeof fullName !== 'string') {
    return { first_name: undefined, last_name: undefined };
  }
  const parts = fullName.trim().split(/\s+/);
  const first_name = parts[0] || undefined;
  const last_name = parts.length > 1 ? parts.slice(1).join(' ') : undefined;
  return { first_name, last_name };
}

/**
 * Dynamically fetches all Kipps custom field definitions and returns a map keyed by field name.
 */
async function getCustomFieldsMap() {
  assertConfigured();
  const { data } = await kippsApi.get('/api/v1/contacts/custom-fields/');
  const list = Array.isArray(data) ? data : data?.results || [];
  const byName = {};
  for (const field of list) {
    if (field?.name) {
      byName[field.name] = field;
    }
  }
  return byName;
}

/**
 * Dynamically fetches all Kipps tags and returns a map keyed by tag name.
 */
async function getTagsMap() {
  assertConfigured();
  const { data } = await kippsApi.get('/api/v1/contacts/tags/');
  const list = Array.isArray(data) ? data : data?.results || [];
  const byName = {};
  for (const tag of list) {
    if (tag?.name) {
      byName[tag.name] = tag;
    }
  }
  return byName;
}

/**
 * Ensures all requested tag names exist in Kipps (creates missing ones via POST /api/v1/contacts/tags/)
 * and returns the updated tag map keyed by name.
 */
async function ensureTagsExist(tagNames = []) {
  const uniqueNames = [...new Set(tagNames.filter(Boolean).map((t) => String(t).trim()))];
  const tagsMap = await getTagsMap();

  for (const name of uniqueNames) {
    if (!tagsMap[name]) {
      try {
        const { data: created } = await kippsApi.post('/api/v1/contacts/tags/', { name });
        tagsMap[name] = created;
      } catch (err) {
        // Re-fetch in case of race condition / already exists
        const refreshed = await getTagsMap();
        if (refreshed[name]) {
          tagsMap[name] = refreshed[name];
        } else {
          throw err;
        }
      }
    }
  }
  return tagsMap;
}

/**
 * Looks up a Kipps contact by phone number using /api/v1/contacts/view-details/{phone_number}/,
 * falling back to /api/v1/contacts/contacts/?search=... if needed.
 */
async function getContactByPhone(phoneNumber) {
  assertConfigured();
  const normalized = normalizePhone(phoneNumber);
  if (!normalized) return null;

  try {
    const encodedPhone = encodeURIComponent(normalized);
    const { data } = await kippsApi.get(`/api/v1/contacts/view-details/${encodedPhone}/`);
    if (data && data.id) {
      return {
        ...data,
        phone_number: normalized,
        tags: Array.isArray(data.tags) ? data.tags : [],
        custom_fields: data.custom_fields || {},
      };
    }
  } catch (err) {
    if (err.response?.status && err.response.status !== 404) {
      throw err;
    }
  }

  // Fallback search by phone number
  const { data: searchData } = await kippsApi.get('/api/v1/contacts/contacts/', {
    params: { search: normalized, page_size: 10 },
  });
  const results = searchData?.results || [];
  const exact = results.find(
    (c) => normalizePhone(c.phone_number) === normalized
  );
  if (!exact) return null;

  return {
    ...exact,
    tags: Array.isArray(exact.tags)
      ? exact.tags.map((t) => (typeof t === 'string' ? t : t.name)).filter(Boolean)
      : [],
    custom_fields: exact.custom_fields || {},
  };
}

/**
 * Merges tags for PATCH updates since Kipps PATCH replaces the contact's tag array.
 * Any incoming Stage_* tag replaces existing Stage_* tags, while non-stage tags are preserved.
 */
function mergeContactTags(existingTags = [], incomingTags = []) {
  const cleanIncoming = incomingTags.filter(Boolean).map((t) => String(t).trim());
  const hasIncomingStage = cleanIncoming.some((t) => t.startsWith('Stage_'));

  const keptExisting = existingTags
    .filter(Boolean)
    .map((t) => (typeof t === 'string' ? t : t.name))
    .filter((t) => !(hasIncomingStage && t.startsWith('Stage_')));

  return [...new Set([...keptExisting, ...cleanIncoming])];
}

/**
 * Upserts a contact in Kipps Contacts with dynamic custom field validation & tag resolution.
 */
async function upsertContact({
  phone_number,
  name,
  language,
  customFields = {},
  tags = [],
  source = 'WHATSAPP',
}) {
  assertConfigured();
  const normalizedPhone = normalizePhone(phone_number);
  if (!normalizedPhone) {
    throw new Error('phone_number is required for Kipps contact upsert');
  }

  const [customFieldsMap, existingContact] = await Promise.all([
    getCustomFieldsMap(),
    getContactByPhone(normalizedPhone),
  ]);

  // Build validated custom_fields using dynamically fetched field names
  const filteredCustomFields = {};
  for (const [key, value] of Object.entries(customFields || {})) {
    if (value === undefined || value === null || value === '') continue;
    if (customFieldsMap[key]) {
      filteredCustomFields[key] = String(value);
    }
  }

  // Optionally store preferred language if a matching custom field exists in Kipps
  if (language && customFieldsMap.language) {
    filteredCustomFields.language = String(language);
  }

  const mergedTags = existingContact
    ? mergeContactTags(existingContact.tags, tags)
    : [...new Set((tags || []).filter(Boolean).map((t) => String(t).trim()))];

  // Dynamically resolve/create tag IDs by name
  const tagsMap = await ensureTagsExist(mergedTags);
  const resolvedTagIds = Object.fromEntries(
    mergedTags.filter((t) => tagsMap[t]).map((t) => [t, tagsMap[t].id])
  );
  const resolvedCustomFieldIds = Object.fromEntries(
    Object.keys(filteredCustomFields)
      .filter((k) => customFieldsMap[k])
      .map((k) => [k, customFieldsMap[k].id])
  );

  const { first_name, last_name } = splitName(name);

  if (existingContact?.id) {
    const patchPayload = {
      ...(first_name ? { first_name } : {}),
      ...(last_name ? { last_name } : {}),
      ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
      ...(Object.keys(filteredCustomFields).length > 0
        ? { custom_fields: filteredCustomFields }
        : {}),
    };

    const { data: updated } = await kippsApi.patch(
      `/api/v1/contacts/contacts/${existingContact.id}/`,
      patchPayload
    );

    return {
      action: 'updated',
      contact: updated,
      contact_id: updated.id,
      custom_field_ids: resolvedCustomFieldIds,
      tag_ids: resolvedTagIds,
    };
  }

  const createPayload = {
    phone_number: normalizedPhone,
    ...(first_name ? { first_name } : {}),
    ...(last_name ? { last_name } : {}),
    source,
    ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
    ...(Object.keys(filteredCustomFields).length > 0
      ? { custom_fields: filteredCustomFields }
      : {}),
  };

  const { data: created } = await kippsApi.post('/api/v1/contacts/contacts/', createPayload);

  return {
    action: 'created',
    contact: created,
    contact_id: created.id,
    custom_field_ids: resolvedCustomFieldIds,
    tag_ids: resolvedTagIds,
  };
}

/**
 * Triggers a Kipps campaign inbound webhook (/campaign/webhook/{campaign_uuid}/inbound/).
 * Gracefully skips if campaignUuid is missing or empty.
 */
async function triggerCampaignWebhook(campaignUuid, payload = {}) {
  if (!campaignUuid || !String(campaignUuid).trim()) {
    return {
      skipped: true,
      reason: 'Campaign UUID is not configured',
    };
  }

  assertConfigured();
  const cleanUuid = String(campaignUuid).trim();
  const body = {
    ...payload,
    ...(payload.phone_number ? { phone_number: normalizePhone(payload.phone_number) } : {}),
  };

  const { data, status } = await kippsApi.post(
    `/campaign/webhook/${encodeURIComponent(cleanUuid)}/inbound/`,
    body
  );

  return {
    skipped: false,
    status,
    data,
  };
}

/**
 * Fetches live WhatsApp conversation history by phone number from Kipps.
 * Tries stripped digits first (e.g. 918270657565), then falls back to +E.164 format.
 */
async function getWhatsAppConversation(phoneNumber) {
  assertConfigured();
  const digitsOnly = String(phoneNumber || '').replace(/\D/g, '');
  const plusFormat = normalizePhone(phoneNumber);

  if (!digitsOnly && !plusFormat) {
    throw new Error('phoneNumber is required');
  }

  const queries = [];
  if (digitsOnly) queries.push(digitsOnly);
  if (plusFormat && plusFormat !== digitsOnly) queries.push(plusFormat);

  let lastData = null;

  for (const searchQuery of queries) {
    const { data } = await kippsApi.get('/integrations/whatsapp-conversation-by-number/', {
      params: {
        search: searchQuery,
        agent: 'all',
        page: 1,
        page_size: 20,
      },
    });

    const resultCount = Array.isArray(data?.results) ? data.results.length : 0;
    const firstMsgCount = Array.isArray(data?.results?.[0]?.messages)
      ? data.results[0].messages.length
      : 0;

    console.log(
      `[KippsChat] search="${searchQuery}" keys=[${Object.keys(data || {}).join(', ')}] count=${data?.count ?? 0} results=${resultCount} messages=${firstMsgCount}`
    );

    lastData = data;
    if (resultCount > 0) {
      return data;
    }
  }

  return lastData;
}

module.exports = {
  kippsApi,
  normalizePhone,
  getCustomFieldsMap,
  getTagsMap,
  ensureTagsExist,
  getContactByPhone,
  upsertContact,
  triggerCampaignWebhook,
  getWhatsAppConversation,
};
