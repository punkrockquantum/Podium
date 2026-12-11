const CURSOR = 'https://api.cursor.com/v1/agents';
const LOGIN = 'https://login.microsoftonline.com';
const INBOX = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages';
const MAIL_SCOPE = 'https://graph.microsoft.com/Mail.Read';
const LIST_FIELDS = 'id,subject,receivedDateTime';
const IMMUTABLE = 'IdType="ImmutableId"';
const TEXT_LIMIT = 32_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const PATH_ID = /^[a-z\d][a-z\d_-]{0,199}$/i;
const DOMAIN = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/i;
const RUN_STATES = new Set(['CREATING', 'RUNNING', 'WAITING_FOR_BACKGROUND_WORK', 'FINISHED', 'ERROR', 'CANCELLED', 'EXPIRED']);

export class IntegrationError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'IntegrationError';
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) { throw new IntegrationError(status, code, message); }
function invalid(message) { fail(400, 'invalid_input', message); }
function malformed() { fail(502, 'provider_response', 'The provider returned an unexpected response.'); }
function uncertain() { fail(502, 'delivery_uncertain', 'Follow-up delivery could not be confirmed. Check the agent before resending.'); }
function stale() { fail(409, 'state_changed', 'The integration settings or active selection have changed.'); }
function signedOut() { fail(401, 'microsoft_sign_in', 'Sign in to Microsoft to search your Inbox.'); }
function validString(value, max) { return typeof value === 'string' && value.length > 0 && value.length <= max; }
function accountKey(value) {
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  if (!validString(value, 200) || value.trim() !== value || !value.trim()) invalid('Select an account.');
  return value;
}
function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}
function termForSearch(term) {
  term = typeof term === 'string' ? term.trim() : '';
  // Graph message search accepts KQL. Accept literal account names, addresses
  // and domains, not property predicates, boolean expressions or wildcards.
  if (term.length < 2 || term.length > 120 || !/^[\p{L}\p{N}@][\p{L}\p{M}\p{N} .@'’_&-]*$/u.test(term)
      || !/[\p{L}\p{N}]/u.test(term) || /(?:^| )(?:AND|OR|NOT|NEAR|ONEAR|XRANK)(?: |$)|&&| -\S/i.test(term)) {
    invalid('Use a literal account name, domain or address (2–120 characters).');
  }
  return term;
}
function validateSettings(settings) {
  const { cursorApiKey, cursorAgentId, microsoftClientId, microsoftTenant } = settings;
  if (cursorApiKey && !/^[\x21-\x7e]{1,4096}$/.test(cursorApiKey)) invalid('Invalid Cursor API key format.');
  if (cursorAgentId && !PATH_ID.test(cursorAgentId)) invalid('Invalid Cursor agent ID.');
  if (microsoftClientId && !UUID.test(microsoftClientId)) invalid('The Microsoft client ID must be an application GUID.');
  if (microsoftTenant && !(UUID.test(microsoftTenant) || /^(common|organizations|consumers)$/.test(microsoftTenant)
      || (microsoftTenant.length <= 253 && DOMAIN.test(microsoftTenant)))) invalid('Invalid Microsoft tenant.');
}
function messageMeta(message) {
  if (!validString(message?.id, 2048) || /[\u0000-\u001f\u007f]/.test(message.id) || ['.', '..'].includes(message.id)
      || typeof message.subject !== 'string' || !validString(message.receivedDateTime, 64)
      || !Number.isFinite(Date.parse(message.receivedDateTime))) malformed();
  return { id: message.id, title: message.subject.slice(0, 2048), date: message.receivedDateTime };
}
function safeNext(raw, first) {
  if (!validString(raw, 16_384)) return false;
  let url;
  try { url = new URL(raw); } catch { return false; }
  // Forward the provider's complete opaque link only when it preserves this
  // Inbox, projection and account filter. Never follow redirects with tokens.
  if (url.origin !== first.origin || url.pathname !== first.pathname || url.username || url.password || url.hash) return false;
  for (const [k, v] of first.searchParams) {
    if (url.searchParams.getAll(k).length !== 1 || url.searchParams.get(k) !== v) return false;
  }
  return [...url.searchParams.keys()].every(k => first.searchParams.has(k) || k === '$skip' || k === '$skiptoken');
}
function providerError(status) {
  if (status === 401 || status === 403) fail(status, 'provider_auth', 'The provider refused access. Check the credentials and permissions.');
  if (status === 404) fail(404, 'provider_not_found', 'The requested provider resource was not found.');
  if (status === 429) fail(429, 'provider_rate_limit', 'The provider rate limit was reached. Try later.');
  fail(502, 'provider_error', 'The provider could not complete the request.');
}

export function createIntegrations({ fetchImpl = fetch, env = process.env, now = Date.now, timeoutMs = 12_000 } = {}) {
  let settings = {
    cursorApiKey: env.CURSOR_API_KEY ?? '', cursorAgentId: env.CURSOR_AGENT_ID ?? '',
    microsoftClientId: env.MS_CLIENT_ID ?? '', microsoftTenant: env.MS_TENANT_ID ?? '',
  };
  validateSettings(settings);
  let runs = new Map();
  const newSession = () => ({ pending: null, token: null, searches: new Map() });
  let ms = newSession();

  async function request(url, init, { devicePoll = false, sending = false } = {}) {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const res = await fetchImpl(String(url), { ...init, signal, redirect: 'error', credentials: 'omit', cache: 'no-store' });
      if (!res.ok && !(devicePoll && res.status === 400)) {
        await res.body?.cancel();
        if (sending && res.status === 409) fail(409, 'agent_busy', 'The agent is busy; no follow-up was accepted.');
        if (!sending || res.status < 500) providerError(res.status);
        uncertain();
      }
      const chunks = [];
      let total = 0;
      for await (const chunk of res.body) {
        total += chunk.byteLength;
        if (total > MAX_RESPONSE_BYTES) throw new RangeError();
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (data === null || typeof data !== 'object' || Array.isArray(data)) {
        if (sending) uncertain();
        malformed();
      }
      return { status: res.status, data };
    } catch (error) {
      if (error instanceof IntegrationError) throw error;
      if (sending) uncertain();
      if (signal.aborted) fail(504, 'provider_timeout', 'The provider request timed out.');
      fail(502, 'provider_response', 'The provider could not return a usable response.');
    }
  }

  function connected(session = ms) {
    if (session.token && session.token.expiresAt <= now()) {
      session.token = null;
      session.searches.clear();
    }
    return !!session.token;
  }
  function getSettings() {
    const { cursorAgentId, microsoftClientId, microsoftTenant } = settings;
    return { cursorAgentId, cursorKeySet: !!settings.cursorApiKey, microsoftClientId, microsoftTenant, microsoftConnected: connected() };
  }
  function updateSettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) invalid('Expected integration settings.');
    const next = { ...settings };
    for (const [key, value] of Object.entries(patch)) {
      if (!Object.hasOwn(settings, key) || typeof value !== 'string') invalid('Invalid integration settings field.');
      next[key] = value.trim();
    }
    validateSettings(next);
    if (next.cursorApiKey !== settings.cursorApiKey || next.cursorAgentId !== settings.cursorAgentId) runs = new Map();
    if (next.microsoftClientId !== settings.microsoftClientId || next.microsoftTenant !== settings.microsoftTenant) ms = newSession();
    settings = next;
    return getSettings();
  }
  function cursorEndpoint() {
    if (!settings.cursorApiKey || !settings.cursorAgentId) fail(409, 'cursor_settings', 'Configure a Cursor API key and existing agent ID.');
    return `${CURSOR}/${settings.cursorAgentId}/runs`;
  }
  const cursorHeaders = () => ({ Authorization: `Bearer ${settings.cursorApiKey}`, 'Content-Type': 'application/json' });
  async function sendFollowUp({ accountId, prompt } = {}) {
    const account = accountKey(accountId);
    if (!validString(prompt, 64_000) || !prompt.trim()) invalid('Provide a non-empty follow-up of at most 64,000 characters.');
    const active = runs;
    const { data } = await request(cursorEndpoint(), {
      method: 'POST', headers: cursorHeaders(), body: JSON.stringify({ mode: 'plan', prompt: { text: prompt } }),
    }, { sending: true });
    const run = data.run;
    if (active !== runs || !validString(run?.id, 200) || !PATH_ID.test(run.id) || run.agentId !== settings.cursorAgentId
        || !RUN_STATES.has(run.status) || active.has(run.id)) {
      uncertain();
    }
    remember(runs, run.id, { account, prompt }, 128);
    return { runId: run.id, status: run.status };
  }
  async function getFollowUp({ accountId, runId } = {}) {
    const account = accountKey(accountId);
    const active = runs;
    const submitted = active.get(runId);
    if (submitted?.account !== account) fail(404, 'unknown_run', 'No follow-up for this account and run.');
    const { data } = await request(`${cursorEndpoint()}/${runId}`, { method: 'GET', headers: cursorHeaders() });
    if (active !== runs || active.get(runId) !== submitted) stale();
    if (data.id !== runId || data.agentId !== settings.cursorAgentId || !RUN_STATES.has(data.status)) malformed();
    const reply = data.status === 'FINISHED' && typeof data.result === 'string' ? data.result : null;
    return { runId, status: data.status, ...(reply ? { prompt: submitted.prompt } : {}),
      reply: reply?.slice(0, TEXT_LIMIT).toWellFormed() ?? null, truncated: (reply?.length ?? 0) > TEXT_LIMIT };
  }

  async function entra(part, fields, options) {
    const url = `${LOGIN}/${settings.microsoftTenant}/oauth2/v2.0/${part}`;
    return request(url, { method: 'POST', body: new URLSearchParams({ client_id: settings.microsoftClientId, ...fields }) }, options);
  }
  function disconnectMicrosoft() { ms = newSession(); return getSettings(); }
  async function startMicrosoftSignIn() {
    if (!settings.microsoftTenant || !settings.microsoftClientId) fail(409, 'microsoft_settings', 'Configure your Microsoft public-client ID and tenant.');
    const session = ms = newSession();
    const { data } = await entra('devicecode', { scope: MAIL_SCOPE });
    if (session !== ms) stale();
    if (!validString(data.device_code, 8192) || !validString(data.user_code, 64) || !/^[A-Z\d-]+$/i.test(data.user_code)
      || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) malformed();
    const interval = data.interval ?? 5;
    if (!Number.isSafeInteger(interval) || interval <= 0 || interval > 3600) malformed();
    const retryAfterMs = interval * 1000;
    const expiresAt = now() + Math.min(data.expires_in, 3600) * 1000;
    session.pending = { code: data.device_code, retryAfterMs, expiresAt, next: now() + retryAfterMs, polling: false };
    return { userCode: data.user_code, verificationUri: 'https://microsoft.com/devicelogin', expiresAt, retryAfterMs };
  }
  async function pollMicrosoftSignIn() {
    const session = ms;
    if (connected(session)) return { status: 'connected' };
    const p = session.pending;
    if (!p) fail(409, 'no_sign_in', 'Start Microsoft device sign-in first.');
    if (now() >= p.expiresAt) {
      session.pending = null;
      fail(410, 'sign_in_expired', 'The sign-in code expired. Start sign-in again.');
    }
    if (p.polling || now() < p.next) return { status: 'pending', retryAfterMs: p.polling ? p.retryAfterMs : p.next - now() };
    p.polling = true;
    try {
      const { status, data } = await entra('token', {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: p.code,
      }, { devicePoll: true });
      if (ms !== session || session.pending !== p) stale();
      if (status === 400 && ['authorization_pending', 'slow_down'].includes(data.error)) {
        if (data.error === 'slow_down') p.retryAfterMs += 5000;
        return { status: 'pending', retryAfterMs: p.retryAfterMs };
      }
      session.pending = null;
      if (status === 400) {
        if (data.error === 'expired_token') fail(410, 'sign_in_expired', 'The sign-in code expired. Start sign-in again.');
        fail(403, 'sign_in_refused', 'Microsoft did not authorize sign-in. Start sign-in again.');
      }
      if (typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer' || !validString(data.access_token, 65_536)
          || !/^[\x21-\x7e]+$/.test(data.access_token) || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) malformed();
      if (typeof data.scope !== 'string' || !data.scope.toLowerCase().split(/\s+/).some(s => s === 'mail.read' || s === MAIL_SCOPE.toLowerCase())) {
        fail(403, 'mail_permission', 'Delegated Mail.Read was not granted.');
      }
      session.token = { value: data.access_token, expiresAt: now() + Math.min(data.expires_in, 86_400) * 1000 };
      return { status: 'connected' };
    } finally {
      p.polling = false;
      p.next = now() + p.retryAfterMs;
    }
  }
  async function graph(session, url, prefer) {
    if (ms !== session) stale();
    if (!connected(session)) signedOut();
    try {
      const { data } = await request(url, { method: 'GET', headers: { Authorization: `Bearer ${session.token.value}`, Prefer: prefer } });
      if (ms !== session) stale();
      if (!connected(session)) signedOut();
      return data;
    } catch (error) {
      if (error.status === 401 && ms === session) { ms = newSession(); signedOut(); }
      throw error;
    }
  }
  async function searchInbox({ accountId, term } = {}) {
    const account = accountKey(accountId);
    const literal = termForSearch(term);
    const session = ms;
    if (!connected(session)) signedOut();
    const search = { ids: new Set(), expiresAt: 0 };
    remember(session.searches, account, search, 32);
    const first = new URL(INBOX);
    first.search = new URLSearchParams({ $search: `"${literal}"`, $select: LIST_FIELDS, $top: '10' });
    let url = first.href, truncated = false;
    const seen = new Set(), messages = new Map();
    for (let page = 0; page < 3; page++) {
      seen.add(url);
      const data = await graph(session, url, IMMUTABLE);
      if (ms !== session || session.searches.get(account) !== search) stale();
      if (!Array.isArray(data.value)) malformed();
      for (const item of data.value) {
        if (messages.size >= 30) { truncated = true; break; }
        const meta = messageMeta(item);
        messages.set(meta.id, meta);
      }
      const next = data['@odata.nextLink'];
      if (!next) break;
      if (page === 2 || messages.size >= 30 || seen.has(next) || !safeNext(next, first)) { truncated = true; break; }
      url = next;
    }
    search.ids = new Set(messages.keys());
    search.expiresAt = now() + 10 * 60_000;
    return { messages: [...messages.values()], truncated };
  }
  async function readInboxMessage({ accountId, id } = {}) {
    const account = accountKey(accountId);
    const session = ms;
    if (!connected(session)) signedOut();
    const search = session.searches.get(account);
    if (!search?.ids.has(id) || search.expiresAt <= now()) fail(404, 'unknown_message', 'Select a message from a recent search for this account.');
    const url = new URL(`${INBOX}/${encodeURIComponent(id)}`);
    url.searchParams.set('$select', `${LIST_FIELDS},body`);
    const item = await graph(session, url, `${IMMUTABLE}, outlook.body-content-type="text"`);
    if (ms !== session || session.searches.get(account) !== search || search.expiresAt <= now()) stale();
    if (item.id !== id || typeof item.body?.contentType !== 'string' || item.body.contentType.toLowerCase() !== 'text'
        || typeof item.body.content !== 'string') malformed();
    return { ...messageMeta(item), text: item.body.content.slice(0, TEXT_LIMIT).toWellFormed(), truncated: item.body.content.length > TEXT_LIMIT };
  }

  return { getSettings, updateSettings, sendFollowUp, getFollowUp, startMicrosoftSignIn, pollMicrosoftSignIn,
    disconnectMicrosoft, searchInbox, readInboxMessage };
}
