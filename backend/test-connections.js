const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
const { createClient } = require('@supabase/supabase-js');
const axios = require('axios');

async function testSupabase() {
  console.log('--- Testing Supabase Connection ---');
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env');
    return;
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseKey);
    const { data, error } = await supabase
      .from('vehicles')
      .select('reg_number, owner_name, warranty_status');

    if (error) {
      console.error('Supabase query failed:', error.message);
      return;
    }

    console.log(`Supabase connected successfully! Rows returned: ${data.length}`);
    console.log('Sample data:', JSON.stringify(data.slice(0, 5), null, 2));
  } catch (err) {
    console.error('Supabase connection error:', err.message);
  }
}

async function testKippsAuth() {
  console.log('\n--- Testing Kipps.AI Connection ---');
  const baseUrl = (process.env.KIPPS_BASE_URL || 'https://backend.kipps.ai').replace(/\/+$/, '');
  const apiKey = process.env.KIPPS_API_KEY;

  if (!apiKey) {
    console.error('Missing KIPPS_API_KEY in .env');
    return;
  }

  const endpoint = `${baseUrl}/api/v1/contacts/custom-fields/`;
  const authAttempts = [
    {
      label: 'Authorization: Api-Key <key>',
      headers: { Authorization: `Api-Key ${apiKey}` },
    },
    {
      label: 'Authorization: Bearer <key>',
      headers: { Authorization: `Bearer ${apiKey}` },
    },
    {
      label: 'Authorization: Token <key>',
      headers: { Authorization: `Token ${apiKey}` },
    },
    {
      label: 'X-API-Key: <key>',
      headers: { 'X-API-Key': apiKey },
    },
  ];

  for (const attempt of authAttempts) {
    console.log(`Trying ${attempt.label}...`);
    try {
      const response = await axios.get(endpoint, {
        headers: attempt.headers,
        timeout: 15000,
      });

      const bodyString =
        typeof response.data === 'string'
          ? response.data
          : JSON.stringify(response.data);

      console.log(`SUCCESS with "${attempt.label}" (HTTP ${response.status})`);
      console.log('First 300 chars of response:');
      console.log(bodyString.slice(0, 300));
      return;
    } catch (err) {
      const status = err.response ? `HTTP ${err.response.status}` : err.code || 'Error';
      const detail = err.response?.data
        ? JSON.stringify(err.response.data).slice(0, 150)
        : err.message;
      console.log(`Failed with "${attempt.label}" (${status}): ${detail}`);
    }
  }

  console.error('All Kipps.AI auth header formats failed.');
}

async function fetchKippsSecuritySchemes() {
  console.log('\n--- Fetching Kipps.AI Schema securitySchemes ---');
  const baseUrl = (process.env.KIPPS_BASE_URL || 'https://backend.kipps.ai').replace(/\/+$/, '');
  const schemaUrl = `${baseUrl}/api/schema/`;

  try {
    const response = await axios.get(schemaUrl, {
      headers: { Accept: 'application/json' },
      timeout: 15000,
    });

    if (typeof response.data === 'object' && response.data !== null) {
      const schemes = response.data.components?.securitySchemes;
      if (schemes) {
        console.log('securitySchemes:');
        console.log(JSON.stringify(schemes, null, 2));
      } else {
        console.log('No components.securitySchemes found in JSON schema.');
      }
      return;
    }

    if (typeof response.data === 'string') {
      const match = response.data.match(/^(\s*)securitySchemes:\r?\n([\s\S]*?)(?=^\1\S|\Z)/m);
      if (match) {
        console.log(`securitySchemes:\n${match[2].trimEnd()}`);
      } else {
        console.log('securitySchemes section not found in schema text.');
      }
    }
  } catch (err) {
    const status = err.response ? `HTTP ${err.response.status}` : err.code || 'Error';
    const detail = err.response?.data
      ? JSON.stringify(err.response.data).slice(0, 150)
      : err.message;
    console.error(`Failed to fetch schema (${status}): ${detail}`);
  }
}

async function main() {
  await testSupabase();
  await testKippsAuth();
  await fetchKippsSecuritySchemes();
}

main();
