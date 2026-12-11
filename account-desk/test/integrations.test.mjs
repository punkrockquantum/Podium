import test from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrations, IntegrationError } from '../integrations.mjs';

const CLIENT = '11111111-2222-3333-4444-555555555555';
const env = { CURSOR_AGENT_ID: 'bc-existing', CURSOR_API_KEY: 'cursor-fixture', MS_CLIENT_ID: CLIENT, MS_TENANT_ID: 'contoso.onmicrosoft.com' };
const ORIGIN = 'https://api.cursor.com/v1/agents/bc-existing/runs';
const LOGIN = 'https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0';
const INBOX = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages';
const flow = { device_code: 'server-device-fixture', user_code: 'SHOW-ME', expires_in: 900, interval: 5,
  verification_uri: 'https://microsoft.com/devicelogin', message: 'do not proxy provider fields' };
const token = { access_token: 'graph-fixture', refresh_token: 'ignored-fixture', token_type: 'Bearer', scope: 'Mail.Read', expires_in: 3600 };
const run = { agentId: env.CURSOR_AGENT_ID, id: 'run-created', status: 'CREATING' };
const json = (body, status = 200) => Response.json(body, { status });
const item = id => ({ id, subject: `Updates ${id}`, receivedDateTime: '2026-01-02T03:04:05Z' });
const meta = m => ({ id: m.id, title: m.subject, date: m.receivedDateTime });
const matches = (code, status) => err => err instanceof IntegrationError && err.code === code && (!status || err.status === status);

function harness(overrides = {}) {
  const calls = [], queue = [];
  let time = Date.UTC(2026, 0, 1);
  const api = createIntegrations({
    env, now: () => time, ...overrides, fetchImpl: async (url, init) => {
      const request = { url: new URL(url), ...init, headers: new Headers(init.headers) };
      calls.push(request);
      if (!queue.length) throw new Error('Unplanned network request');
      const next = queue.shift();
      return typeof next === 'function' ? next(request) : next;
    },
  });
  return { api, calls, queue, advance: ms => { time += ms; } };
}
async function login(h) {
  h.queue.push(json(flow), json(token));
  await h.api.startMicrosoftSignIn();
  h.advance(5000);
  assert.deepEqual(await h.api.pollMicrosoftSignIn(), { status: 'connected' });
}
const deferred = () => Promise.withResolvers();

test('settings are local, patch atomically, have no baked-in target, and never echo the key', async () => {
  const { api, calls } = harness({ env: {} });
  assert.deepEqual(api.getSettings(), { cursorAgentId: '', cursorKeySet: false, microsoftClientId: '', microsoftTenant: '', microsoftConnected: false });
  await assert.rejects(api.sendFollowUp({ accountId: 'A', prompt: 'Requested' }), matches('cursor_settings'));
  await assert.rejects(api.startMicrosoftSignIn(), matches('microsoft_settings'));
  assert.throws(() => api.updateSettings({ cursorApiKey: 'secret', cursorAgentId: '../../v1/agents' }), matches('invalid_input'));
  assert.throws(() => api.updateSettings({ microsoftTenant: 'https://other.invalid' }), matches('invalid_input'));
  assert.throws(() => api.updateSettings({ cursorApiKey: 'fake\r\nHeader: value' }), matches('invalid_input'));
  assert.throws(() => api.updateSettings({ microsoftClientId: 'not-a-guid' }), matches('invalid_input'));
  assert.equal(api.getSettings().cursorKeySet, false);
  const settings = api.updateSettings({ cursorApiKey: 'write-only-fixture', cursorAgentId: 'bc-demo' });
  assert.equal(settings.cursorKeySet, true);
  assert.ok(!JSON.stringify(settings).includes('write-only-fixture'));
  assert.equal(api.updateSettings({ cursorAgentId: 'bc-other' }).cursorKeySet, true);
  assert.equal(api.updateSettings({ cursorApiKey: '' }).cursorKeySet, false);
  assert.equal(calls.length, 0);
});

test('Cursor sends one requested follow-up to an existing agent and reads only its locally tracked run', async () => {
  const { api, calls, queue } = harness();
  queue.push(json({ run, conversation: 'not returned' }, 201), json({ ...run, status: 'RUNNING', result: 'not terminal' }),
    json({ ...run, status: 'FINISHED', result: 'Only this reply', git: { branches: ['unrelated'] } }));
  const prompt = '  Please summarize the selected notes.\n';
  const ref = await api.sendFollowUp({ accountId: 1, prompt });
  assert.deepEqual(ref, { runId: run.id, status: 'CREATING' });
  assert.equal(calls[0].url.href, ORIGIN);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.get('authorization'), 'Bearer cursor-fixture');
  assert.deepEqual(JSON.parse(calls[0].body), { mode: 'plan', prompt: { text: prompt } });
  await assert.rejects(api.getFollowUp({ accountId: 'B', runId: run.id }), matches('unknown_run'));
  await assert.rejects(api.getFollowUp({ accountId: 1, runId: '../other' }), matches('unknown_run'));
  assert.equal(calls.length, 1);
  assert.deepEqual(await api.getFollowUp({ accountId: '1', ...ref }), { runId: run.id, status: 'RUNNING', reply: null, truncated: false });
  assert.deepEqual(await api.getFollowUp({ accountId: 1, ...ref }), { runId: run.id, status: 'FINISHED', prompt, reply: 'Only this reply', truncated: false });
  assert.deepEqual(calls.slice(1).map(c => [c.method, c.url.href]), [['GET', `${ORIGIN}/${run.id}`], ['GET', `${ORIGIN}/${run.id}`]]);
  for (const c of calls) {
    assert.equal(c.redirect, 'error');
    assert.ok(c.signal instanceof AbortSignal);
  }
  api.updateSettings({ cursorApiKey: 'different-key' });
  await assert.rejects(api.getFollowUp({ accountId: 1, ...ref }), matches('unknown_run'));
});

test('Cursor fail-closed attribution, safe errors and no retries after ambiguous delivery', async () => {
  const { api, calls, queue } = harness();
  const input = { accountId: 'A', prompt: 'explicit' };
  await assert.rejects(api.sendFollowUp({ accountId: 'A', prompt: '  ' }), matches('invalid_input'));
  for (const [response, code] of [
    [json(null), 'delivery_uncertain'],
    [json({ run: { ...run, agentId: 'bc-unrelated' } }), 'delivery_uncertain'],
    [json({ run: { ...run, id: '../other' } }), 'delivery_uncertain'],
    [json({ error: 'sensitive-fixture' }, 409), 'agent_busy'],
    [json({ error: 'sensitive-fixture' }, 401), 'provider_auth'],
    [json({ error: 'sensitive-fixture' }, 504), 'delivery_uncertain'],
    [() => { throw new Error('sensitive-fixture'); }, 'delivery_uncertain'],
  ]) {
    const count = calls.length;
    queue.push(response);
    await assert.rejects(api.sendFollowUp(input), err => matches(code)(err) && !String(err).includes('sensitive-fixture'));
    assert.equal(calls.length, count + 1);
  }
  queue.push(json({ run }), json({ ...run, id: 'wrong', status: 'FINISHED', result: 'unrelated' }));
  const ref = await api.sendFollowUp(input);
  await assert.rejects(api.getFollowUp({ accountId: 'A', ...ref }), matches('provider_response'));
  queue.push(json({ ...run, status: 'FINISHED', result: 'x'.repeat(32_002) }));
  const reply = await api.getFollowUp({ accountId: 'A', ...ref });
  assert.equal(reply.reply.length, 32_000);
  assert.equal(reply.truncated, true);
});

test('Entra uses the device grant, public client and only delegated Mail.Read; poll timing is enforced', async () => {
  const h = harness();
  h.queue.push(json({ ...flow, verification_uri: 'https://unexpected.invalid' }), json({ error: 'authorization_pending' }, 400),
    json({ error: 'slow_down' }, 400), json(token));
  const display = await h.api.startMicrosoftSignIn();
  assert.deepEqual(display, { userCode: flow.user_code, verificationUri: 'https://microsoft.com/devicelogin',
    expiresAt: Date.UTC(2026, 0, 1) + 900_000, retryAfterMs: 5000 });
  assert.equal(h.calls[0].url.href, `${LOGIN}/devicecode`);
  assert.deepEqual(Object.fromEntries(h.calls[0].body), { client_id: CLIENT, scope: 'https://graph.microsoft.com/Mail.Read' });
  assert.deepEqual(await h.api.pollMicrosoftSignIn(), { status: 'pending', retryAfterMs: 5000 });
  assert.equal(h.calls.length, 1);
  h.advance(5000);
  assert.deepEqual(await h.api.pollMicrosoftSignIn(), { status: 'pending', retryAfterMs: 5000 });
  h.advance(5000);
  assert.deepEqual(await h.api.pollMicrosoftSignIn(), { status: 'pending', retryAfterMs: 10_000 });
  h.advance(9000);
  assert.deepEqual(await h.api.pollMicrosoftSignIn(), { status: 'pending', retryAfterMs: 1000 });
  h.advance(1000);
  assert.deepEqual(await h.api.pollMicrosoftSignIn(), { status: 'connected' });
  assert.deepEqual(await h.api.pollMicrosoftSignIn(), { status: 'connected' });
  assert.equal(h.calls.length, 4);
  for (const c of h.calls.slice(1)) {
    assert.equal(c.url.href, `${LOGIN}/token`);
    assert.equal(c.method, 'POST');
    assert.equal(c.redirect, 'error');
    assert.deepEqual(Object.fromEntries(c.body), { client_id: CLIENT,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: flow.device_code });
  }
  assert.equal(h.api.getSettings().microsoftConnected, true);
  assert.ok(!JSON.stringify(h.api.getSettings()).includes('fixture'));
  h.advance(3_600_000);
  assert.equal(h.api.getSettings().microsoftConnected, false);
  await assert.rejects(h.api.searchInbox({ accountId: 'A', term: 'Contoso' }), matches('microsoft_sign_in'));
  assert.equal(h.calls.length, 4);
});

test('denial, missing permission and expiration end device sign-in without exposing provider errors', async () => {
  const h = harness();
  for (const [response, code] of [
    [json({ error: 'authorization_declined', error_description: 'sensitive-fixture' }, 400), 'sign_in_refused'],
    [json({ error: 'expired_token' }, 400), 'sign_in_expired'],
    [json({ ...token, scope: 'User.Read' }), 'mail_permission'],
    [json({ ...token, token_type: 'unexpected' }), 'provider_response'],
  ]) {
    h.queue.push(json(flow), response);
    await h.api.startMicrosoftSignIn();
    h.advance(5000);
    await assert.rejects(h.api.pollMicrosoftSignIn(), err => matches(code)(err) && !String(err).includes('fixture'));
    await assert.rejects(h.api.pollMicrosoftSignIn(), matches('no_sign_in'));
    assert.equal(h.api.getSettings().microsoftConnected, false);
  }
  h.queue.push(json(flow));
  await h.api.startMicrosoftSignIn();
  h.advance(900_000);
  await assert.rejects(h.api.pollMicrosoftSignIn(), matches('sign_in_expired'));
  await assert.rejects(h.api.pollMicrosoftSignIn(), matches('no_sign_in'));
});

test('manual filtered Inbox searches project metadata; only explicitly selected IDs can return plain text', async () => {
  const h = harness();
  await login(h);
  for (const term of ['', ' ', '*', 'from:anyone', '" OR "', 'Contoso OR anything', 'Contoso -exclude', 'one\nterm']) {
    await assert.rejects(h.api.searchInbox({ accountId: 'A', term }), matches('invalid_input'));
  }
  await assert.rejects(h.api.searchInbox({ term: 'Contoso' }), matches('invalid_input'));
  assert.equal(h.calls.length, 2);
  const a = item('ID+A/A=='), b = item('ID-B');
  h.queue.push(({ url }) => {
    const next = new URL(url);
    next.searchParams.set('$skiptoken', 'opaque+value=');
    return json({ value: [{ ...a, body: 'not selected', toRecipients: ['unrelated'] }], '@odata.nextLink': next.href });
  }, json({ value: [a, b] }));
  const found = await h.api.searchInbox({ accountId: 'A', term: 'Contoso Inc.' });
  assert.deepEqual(found, { messages: [meta(a), meta(b)], truncated: false });
  for (const c of h.calls.slice(2)) {
    assert.equal(c.url.origin + c.url.pathname, INBOX);
    assert.equal(c.url.searchParams.get('$search'), '"Contoso Inc."');
    assert.equal(c.url.searchParams.get('$select'), 'id,subject,receivedDateTime');
    assert.equal(c.url.searchParams.get('$top'), '10');
    assert.equal(c.headers.get('authorization'), 'Bearer graph-fixture');
    assert.equal(c.headers.get('prefer'), 'IdType="ImmutableId"');
    assert.equal(c.method, 'GET');
    assert.equal(c.redirect, 'error');
  }
  assert.equal(h.calls[3].url.searchParams.get('$skiptoken'), 'opaque+value=');
  await assert.rejects(h.api.readInboxMessage({ accountId: 'B', id: a.id }), matches('unknown_message'));
  await assert.rejects(h.api.readInboxMessage({ accountId: 'A', id: 'arbitrary' }), matches('unknown_message'));
  assert.equal(h.calls.length, 4);
  const body = 'Mail body'.repeat(5000);
  h.queue.push(json({ ...a, body: { contentType: 'Text', content: body }, attachments: ['excluded'] }));
  const selected = await h.api.readInboxMessage({ accountId: 'A', id: a.id });
  assert.deepEqual(selected, { ...meta(a), text: body.slice(0, 32_000), truncated: true });
  const c = h.calls.at(-1);
  assert.equal(c.url.origin + c.url.pathname, `${INBOX}/${encodeURIComponent(a.id)}`);
  assert.equal(c.url.searchParams.get('$select'), 'id,subject,receivedDateTime,body');
  assert.equal(c.headers.get('prefer'), 'IdType="ImmutableId", outlook.body-content-type="text"');
  assert.equal(c.method, 'GET');
  h.queue.push(json({ ...b, body: { contentType: 'text', content: 'wrong ID' } }),
    json({ ...a, body: { contentType: 'html', content: '<iframe>' } }));
  for (let i = 0; i < 2; i++) await assert.rejects(h.api.readInboxMessage({ accountId: 'A', id: a.id }), matches('provider_response'));
  h.advance(600_000);
  await assert.rejects(h.api.readInboxMessage({ accountId: 'A', id: a.id }), matches('unknown_message'));
});

test('paging is bounded, and changed host, path, projection, search or extra parameters never receive a token', async () => {
  const h = harness();
  await login(h);
  for (const mutate of [
    url => { url.hostname = 'evil.invalid'; }, url => { url.pathname = '/v1.0/me/messages'; },
    url => { url.searchParams.delete('$search'); }, url => { url.searchParams.set('$search', '"different"'); },
    url => { url.searchParams.set('$select', 'body'); }, url => { url.searchParams.set('$expand', 'attachments'); },
    url => { url.username = 'wrong'; }, url => { url.searchParams.append('$search', '*'); },
  ]) {
    const count = h.calls.length;
    h.queue.push(({ url }) => {
      const next = new URL(url);
      mutate(next);
      return json({ value: [], '@odata.nextLink': next.href });
    });
    assert.deepEqual(await h.api.searchInbox({ accountId: 'A', term: 'contoso.com' }), { messages: [], truncated: true });
    assert.equal(h.calls.length, count + 1);
  }
  const count = h.calls.length;
  for (let page = 0; page < 3; page++) {
    h.queue.push(({ url }) => {
      const next = new URL(url);
      next.searchParams.set('$skip', String((page + 1) * 10));
      return json({ value: Array.from({ length: 10 }, (_, i) => item(`ID-${page}-${i}`)), '@odata.nextLink': next.href });
    });
  }
  const page = await h.api.searchInbox({ accountId: 'A', term: 'contoso.com' });
  assert.equal(page.messages.length, 30);
  assert.equal(page.truncated, true);
  assert.equal(h.calls.length, count + 3);
  h.queue.push(json({ value: [] }));
  await h.api.searchInbox({ accountId: 'A', term: 'new domain' });
  await assert.rejects(h.api.readInboxMessage({ accountId: 'A', id: 'ID-0-0' }), matches('unknown_message'));
});

test('an in-flight sign-in cannot be revived after disconnect, nor a read returned after a new search', async () => {
  const h = harness();
  const deferredToken = deferred();
  h.queue.push(json(flow), () => deferredToken.promise);
  await h.api.startMicrosoftSignIn();
  h.advance(5000);
  const poll = h.api.pollMicrosoftSignIn();
  assert.deepEqual(await h.api.pollMicrosoftSignIn(), { status: 'pending', retryAfterMs: 5000 });
  h.api.disconnectMicrosoft();
  deferredToken.resolve(json(token));
  await assert.rejects(poll, matches('state_changed'));
  assert.equal(h.api.getSettings().microsoftConnected, false);

  await login(h);
  h.queue.push(json({ value: [item('ID-A')] }));
  await h.api.searchInbox({ accountId: 'A', term: 'contoso.com' });
  const deferredBody = deferred();
  h.queue.push(() => deferredBody.promise, json({ value: [] }));
  const read = h.api.readInboxMessage({ accountId: 'A', id: 'ID-A' });
  await h.api.searchInbox({ accountId: 'A', term: 'Elsewhere' });
  deferredBody.resolve(json({ ...item('ID-A'), body: { contentType: 'text', content: 'old selection' } }));
  await assert.rejects(read, matches('state_changed'));
  h.api.updateSettings({ microsoftTenant: 'organizations' });
  assert.equal(h.api.getSettings().microsoftConnected, false);
});

test('Graph 401 clears access, oversized responses and network timeouts have safe errors', async () => {
  const h = harness({ timeoutMs: 30 });
  await login(h);
  h.queue.push(() => new Response('x'.repeat(2 * 1024 * 1024 + 1)), ({ signal }) => new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout test failed')), 1000);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  }), json({ error: 'private upstream error' }, 401));
  const search = () => h.api.searchInbox({ accountId: 'A', term: 'contoso.com' });
  await assert.rejects(search(), matches('provider_response', 502));
  await assert.rejects(search(), matches('provider_timeout', 504));
  await assert.rejects(search(), matches('microsoft_sign_in', 401));
  assert.equal(h.api.getSettings().microsoftConnected, false);
  const count = h.calls.length;
  await assert.rejects(search(), matches('microsoft_sign_in'));
  assert.equal(h.calls.length, count);
});
