#!/usr/bin/env node
// Idempotent Keycloak seed for the PoC (no dependencies; Node >= 18 fetch).
// Prereqs: Keycloak running (see run-keycloak.sh), bootstrap admin available.
// Sets demo-user passwords + fixed client secrets from env (local PoC defaults
// mirror env.example dummy values), grants the core-admin-service service
// account its realm-management roles, ensures API client scopes exist, creates
// realm "core" from realm/core-realm.json if missing, and prints the values to
// paste into the other repos' local env files.
// Re-running is safe: users/clients/scopes are looked up first, never duplicated.
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Load ../.env when present (copy of env.example, git-ignored). Values already
// set in the shell win (process.loadEnvFile never overrides existing vars).
try {
  process.loadEnvFile(join(dirname(fileURLToPath(import.meta.url)), '..', '.env'));
} catch {
  // No local env file — fall back to shell env / documented PoC defaults.
}

const BASE = (process.env.KEYCLOAK_BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const ADMIN = process.env.KEYCLOAK_ADMIN ?? 'admin';
const adminPw = process.env.KEYCLOAK_ADMIN_PASSWORD ?? 'admin';
const REALM = 'core';

const CLIENT_SECRETS = {
  'core-app': process.env.CORE_APP_CLIENT_SECRET ?? 'core-app-dev-secret-change-me',
  'integrator-platform': process.env.INTEGRATOR_CLIENT_SECRET ?? 'integrator-dev-secret-change-me',
  'core-admin-service': process.env.CORE_ADMIN_SERVICE_SECRET ?? 'core-admin-dev-secret-change-me',
};
const USERS = [
  { username: 'alice@example.com', email: 'alice@example.com', firstName: 'Alice', lastName: 'Demo', pw: process.env.SEED_ALICE_PASSWORD ?? 'alice-dev-password' },
  { username: 'bob@example.com', email: 'bob@example.com', firstName: 'Bob', lastName: 'Demo', pw: process.env.SEED_BOB_PASSWORD ?? 'bob-dev-password' },
];
const API_SCOPES = ['profile:read', 'accounts:read', 'transactions:read', 'transactions:write', 'installations:write'];

async function fetchAdminJwt() {
  const res = await fetch(`${BASE}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: ADMIN, password: adminPw }),
  });
  if (!res.ok) throw new Error(`bootstrap admin token failed (${res.status}): ${await res.text()}`);
  return (await res.json()).access_token;
}

let adminJwt;
async function api(path, init = {}) {
  const res = await fetch(`${BASE}/admin/realms/${REALM}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${adminJwt}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> ${res.status}: ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function clientById(clientId) {
  const found = await api(`/clients?clientId=${encodeURIComponent(clientId)}`);
  return found?.[0] ?? null;
}

async function main() {
  adminJwt = await fetchAdminJwt();
  const realmRes = await fetch(`${BASE}/admin/realms/${REALM}`, { headers: { authorization: `Bearer ${adminJwt}` } });
  if (!realmRes.ok) {
    // Fallback (verified on 26.8.2: start-dev --import-realm did not import from
    // $KC_HOME/import): create the realm from realm/core-realm.json via Admin API.
    const realmJson = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'realm', 'core-realm.json'), 'utf8'));
    const createRes = await fetch(`${BASE}/admin/realms`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminJwt}`, 'content-type': 'application/json' },
      body: JSON.stringify(realmJson),
    });
    if (!createRes.ok) throw new Error(`realm creation failed (${createRes.status}): ${await createRes.text()}`);
    console.log(`created realm "${REALM}" from realm/core-realm.json`);
  }

  // Custom consent UI (Option 1, design §3.4): select the core-consent theme
  // staged by run-keycloak.sh into $KC_HOME/themes. Safe to re-run. If the
  // theme files are not staged yet, login/consent pages would fail to render,
  // so warn loudly but do not fail the rest of the seed.
  const CONSENT_THEME = 'core-consent';
  try {
    const currentRealm = await api('');
    if ((currentRealm.loginTheme ?? '') !== CONSENT_THEME) {
      await api('', { method: 'PUT', body: JSON.stringify({ realm: REALM, loginTheme: CONSENT_THEME }) });
      console.log(`set realm loginTheme=${CONSENT_THEME} (restart via run-keycloak.sh if the theme is not staged yet)`);
    }
  } catch (e) {
    console.warn(`WARNING: could not set loginTheme=${CONSENT_THEME}: ${e.message}`);
  }

  // API client scopes (realm creation normally creates these; ensure anyway).
  const existingScopes = await api('/client-scopes');
  const scopeNames = new Set(existingScopes.map((s) => s.name));
  for (const name of API_SCOPES) {
    if (!scopeNames.has(name)) {
      await api('/client-scopes', {
        method: 'POST',
        body: JSON.stringify({ name, protocol: 'openid-connect', attributes: { 'include.in.token.scope': 'true', 'display.on.consent.screen': 'true', 'consent.screen.text': name } }),
      });
      console.log(`created client scope ${name}`);
    }
  }

  // Demo users + passwords.
  const userIds = {};
  for (const u of USERS) {
    let found = await api(`/users?username=${encodeURIComponent(u.username)}`);
    let user = found?.[0];
    if (!user) {
      await api('/users', { method: 'POST', body: JSON.stringify({ username: u.username, email: u.email, firstName: u.firstName, lastName: u.lastName, enabled: true, emailVerified: true }) });
      found = await api(`/users?username=${encodeURIComponent(u.username)}`);
      user = found[0];
      console.log(`created user ${u.username}`);
    }
    await api(`/users/${user.id}/reset-password`, { method: 'PUT', body: JSON.stringify({ type: 'password', value: u.pw, temporary: false }) });
    userIds[u.email] = user.id;
  }

  // Grant demo users the realm role "offline_access" (Keycloak 26.8.2 gate:
  // TokenManager.getAccess intersects DEEP USER role mappings with scope
  // mappings; without this role on the user, offline tokens are refused with
  // "Offline tokens not allowed for the user or client" even when the
  // offline_access client scope + consent are present. Verified by smoke tests.)
  const offlineRole = await api('/roles/offline_access');
  for (const u of USERS) {
    const uid = userIds[u.email];
    const currentRoles = await api(`/users/${uid}/role-mappings/realm`);
    if (!(currentRoles ?? []).some((r) => r.name === 'offline_access')) {
      await api(`/users/${uid}/role-mappings/realm`, { method: 'POST', body: JSON.stringify([{ id: offlineRole.id, name: offlineRole.name }]) });
      console.log(`granted offline_access realm role to ${u.username}`);
    }
  }

  // Fixed client secrets (local PoC values from env / env.example defaults).
  const clientUuids = {};
  for (const [clientId, cred] of Object.entries(CLIENT_SECRETS)) {
    const client = await clientById(clientId);
    if (!client) throw new Error(`client ${clientId} missing - realm creation incomplete?`);
    clientUuids[clientId] = client.id;
    await api(`/clients/${client.id}`, { method: 'PUT', body: JSON.stringify({ ...client, secret: cred }) });
  }

  // Fixed clients: ensure aud=core-api hardcoded mapper (realm creation via
  // Admin API drops 'oidc-audience-resolver' mappers on 26.8.2; verified).
  // aud is ACCESS-token only: id.token.claim=true would overwrite ID-token aud
  // (expected = client_id) with core-api (verified Phase 6 integration).
  // Also ensure a user-property mapper stamping `sub` on access tokens:
  // Keycloak 26.8.2 access tokens otherwise carry NO sub claim (verified),
  // which design §6 delegated-token contract (sub = user uuid) requires.
  for (const fixedId of ['core-app', 'integrator-platform']) {
    const fixed = await clientById(fixedId);
    const models = await api(`/clients/${fixed.id}/protocol-mappers/models`);
    const names = new Set((models ?? []).map((m) => m.name));
    if (!names.has('aud-core-api')) {
      await api(`/clients/${fixed.id}/protocol-mappers/models`, {
        method: 'POST',
        body: JSON.stringify({ name: 'aud-core-api', protocol: 'openid-connect', protocolMapper: 'oidc-hardcoded-claim-mapper', consentRequired: false, config: { 'claim.name': 'aud', 'claim.value': 'core-api', 'jsonType.label': 'String', 'id.token.claim': 'false', 'access.token.claim': 'true' } }),
      });
      console.log(`added aud-core-api mapper to ${fixedId}`);
    }
    if (!names.has('sub')) {
      await api(`/clients/${fixed.id}/protocol-mappers/models`, {
        method: 'POST',
        body: JSON.stringify({ name: 'sub', protocol: 'openid-connect', protocolMapper: 'oidc-usermodel-property-mapper', consentRequired: false, config: { 'claim.name': 'sub', 'jsonType.label': 'String', 'user.attribute': 'id', 'id.token.claim': 'false', 'access.token.claim': 'true', 'userinfo.token.claim': 'false', 'introspection.token.claim': 'true' } }),
      });
      console.log(`added sub mapper to ${fixedId}`);
    }
  }

  // core-admin-service service-account roles (realm-management client roles).
  const realmMgmt = await clientById('realm-management');
  const adminClient = await clientById('core-admin-service');
  const saUser = await api(`/clients/${adminClient.id}/service-account-user`);
  // KC 26.8.2: admin-service token needs kc-admin-api as a DEFAULT client scope
  // plus the realm-admin role (added above) or Admin API calls 401/403
  // (verified in Phase 2 integration; master-token smoke tests masked this).
  if (!(adminClient.defaultClientScopes ?? []).includes('kc-admin-api')) {
    // NOTE: PUT /clients/{id} ignores defaultClientScopes on 26.8.2 — use the
    // dedicated endpoint PUT /clients/{id}/default-client-scopes/{scopeId}.
    const allScopes = await api('/client-scopes');
    const kcScope = (allScopes ?? []).find((s) => s.name === 'kc-admin-api');
    if (!kcScope) throw new Error('kc-admin-api client scope missing in realm');
    await api(`/clients/${adminClient.id}/default-client-scopes/${kcScope.id}`, { method: 'PUT', body: '{}' });
    console.log('added kc-admin-api default scope to core-admin-service');
  }
  const wanted = ['manage-clients', 'view-clients', 'view-users', 'query-clients', 'query-users', 'manage-users', 'realm-admin'];
  const available = await api(`/clients/${realmMgmt.id}/roles`);
  const availableNames = new Set(available.map((r) => r.name));
  const toAssign = wanted.filter((n) => availableNames.has(n)).map((name) => ({ id: available.find((r) => r.name === name).id, name }));
  const current = await api(`/users/${saUser.id}/role-mappings/clients/${realmMgmt.id}`).catch(() => []);
  const have = new Set((current ?? []).map((r) => r.name));
  const missing = toAssign.filter((r) => !have.has(r.name));
  if (missing.length) {
    await api(`/users/${saUser.id}/role-mappings/clients/${realmMgmt.id}`, { method: 'POST', body: JSON.stringify(missing) });
  }
  console.log(`core-admin-service roles: ${[...have, ...missing.map((r) => r.name)].sort().join(', ')}`);

  console.log('\nSeed complete. Values for local env files (local PoC only):');
  console.log(JSON.stringify({ clientUuids, userIds, secrets: CLIENT_SECRETS }, null, 2));
}

main().catch((e) => { console.error(e.message); process.exit(1); });
