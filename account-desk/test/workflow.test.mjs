import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { get as httpGet } from 'node:http';
import { createModel } from '../model.mjs';
import { createIntegrations } from '../integrations.mjs';
import { createSuggestions } from '../suggestions.mjs';
import { previewFile } from '../import.mjs';
import { dashboardServer } from '../server.mjs';

async function app(t) {
  const db = createModel(':memory:', { seed: false }), calls = [];
  const ai = createSuggestions({ env: {}, fetchImpl: async (url, opts) => {
    calls.push({ url, opts });
    return Response.json({ choices: [{ message: { content: JSON.stringify({ sites: 0, mw: 2.5, active: 0.1, fabric: 'Live', press: 'no', score: 9 }) } }] });
  } });
  const server = dashboardServer({ db, ai, integrations: createIntegrations({ env: {} }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path);
  const post = (path, data, headers = {}) => fetch(base + path, { method: 'POST', headers: {
    'Content-Type': 'application/json', 'X-Account-Atlas': '1', ...headers,
  }, body: JSON.stringify(data) });
  return { base, post, get, calls };
}

test('new account, reviewed observations, context-only evidence and retries round-trip through HTTP', async t => {
  const { get, post } = await app(t);
  const { id } = await (await post('/api/accounts', { name: 'Example' })).json();
  const other = await (await post('/api/accounts', { name: 'Other example' })).json();
  const draft = { type: 'prompt', title: 'Review', date: '2026-01-03', text: 'Sites: 3; MW: 4.5' };
  assert.deepEqual(await (await post('/api/suggest', { text: draft.text })).json(), { facts: { sites: 3, mw: 4.5 } });
  assert.deepEqual((await (await get(`/api/accounts/${id}`)).json()).events, []);
  const saved = await (await post(`/api/accounts/${id}/events`, { ...draft, facts: { mw: 4.5 } })).json();
  assert.equal(saved.duplicate, false);
  await post(`/api/accounts/${id}/events`, { ...draft, type: 'note', text: 'Next review scheduled.' });
  assert.equal((await (await post(`/api/accounts/${id}/events`, { ...draft, facts: { mw: 4.5 } })).json()).duplicate, true);
  const { events } = await (await get(`/api/accounts/${id}`)).json();
  assert.deepEqual(events.map(e => e.facts), [{ mw: 4.5 }, {}]);
  assert.deepEqual((await (await get(`/api/accounts/${other.id}`)).json()).events, []);
});

test('HTML and MIME imports keep useful text and layout without executable content, attachments or duplicate mail', async t => {
  const { base, post } = await app(t);
  const { id } = await (await post('/api/accounts', { name: 'Example' })).json();
  const file = (name, data) => fetch(base + '/api/preview-file', { method: 'POST', headers: {
    'Content-Type': 'application/octet-stream', 'X-Account-Atlas': '1', 'X-File-Name': encodeURIComponent(name),
  }, body: data });
  const html = '<h1>Overview</h1><table><tr><th>Sites</th><th>MW</th></tr><tr><td>4</td><td>12</td></tr></table><script>hidden</script><img src="https://example.invalid/a">';
  const baseline = await (await file('delivery.html', html)).json();
  assert.equal(baseline.type, 'baseline');
  assert.match(baseline.text, /Sites \| MW \|\n4 \| 12/);
  assert.doesNotMatch(baseline.text, /hidden|src|example\.invalid/);
  const eml = [
    'Subject: =?UTF-8?B?UG93ZXIgcmV2aWV3?=', 'Date: Tue, 02 Jun 2026 10:00:00 +0000', 'Message-ID: <001@example.invalid>',
    'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=example', '', '--example', 'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '', Buffer.from('Sites: 3').toString('base64'), '--example',
    'Content-Type: text/plain; name=ignored.txt', 'Content-Disposition: attachment; filename=ignored.txt', '', 'Ignored attachment', '--example--',
  ].join('\r\n');
  const mail = await (await file('message.eml', eml)).json();
  assert.equal(mail.title, 'Power review'); assert.equal(mail.date, '2026-06-02'); assert.equal(mail.type, 'email');
  assert.equal(mail.text.trim(), 'Sites: 3');
  assert.equal((await (await post(`/api/accounts/${id}/events`, mail)).json()).duplicate, false);
  const retry = await (await file('renamed.eml', eml)).json();
  assert.equal((await (await post(`/api/accounts/${id}/events`, retry)).json()).duplicate, true);
  assert.equal((await file('notes.pdf', 'not supported')).status, 415);
  assert.equal((await file('scripts.html', '<script>only()</script>')).status, 400);
  await assert.rejects(previewFile('oversize.txt', Buffer.alloc(1048577)), { status: 413 });
});

test('external extraction requires explicit selection and configuration; returned suggestions are bounded and typed', async t => {
  const { post, get, calls } = await app(t);
  assert.equal((await post('/api/suggest', { text: 'Sites: 0', provider: 'api' })).status, 409);
  const secret = 'fixture-only-not-a-real-key';
  const configured = await (await post('/api/settings/ai', { key: secret, model: 'example-model' })).json();
  assert.equal(configured.ai.keySet, true); assert.ok(!JSON.stringify(configured).includes(secret));
  assert.equal((await post('/api/settings/ai', { endpoint: 'https://other.invalid' })).status, 400);
  await post('/api/suggest', { text: 'Sites: 0' });
  assert.equal(calls.length, 0);
  const { facts } = await (await post('/api/suggest', { text: 'Review text', provider: 'api' })).json();
  assert.deepEqual(facts, { mw: 2.5, sites: 0, fabric: 'Live' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(JSON.parse(calls[0].opts.body).messages[1].content, 'Review text');
  await post('/api/settings', { cursorAgentId: 'bc-example', cursorApiKey: secret });
  const settings = await (await get('/api/settings')).text();
  assert.ok(!settings.includes(secret));
  assert.equal(JSON.parse(settings).cursorKeySet, true);
  await post('/api/settings/ai', { key: '' });
  assert.equal((await post('/api/suggest', { text: 'Review text', provider: 'api' })).status, 409);
});

test('private local routes reject cross-origin writes, never serve the data directory, and report unconfigured connections', async t => {
  const { base, post, get } = await app(t);
  const { id } = await (await post('/api/accounts', { name: 'Example' })).json();
  assert.equal((await post('/api/accounts', { name: 'Rejected' }, { Origin: 'https://example.invalid' })).status, 403);
  assert.equal((await post('/api/settings', {}, { 'X-Account-Atlas': '' })).status, 403);
  assert.equal((await post('/api/settings', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  // fetch manages Host itself; exercise the server's actual header validation.
  const [untrusted] = await once(httpGet(base + '/api/accounts', { headers: { Host: 'example.invalid' } }), 'response');
  untrusted.resume();
  assert.equal(untrusted.statusCode, 403);
  assert.equal((await get('/accounts.sqlite')).status, 404);
  const result = await get('/api/accounts');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal((await result.json()).accounts.length, 1);
  assert.equal((await post(`/api/accounts/${id}/cursor`, { prompt: 'Review' })).status, 409);
  assert.equal((await post(`/api/accounts/${id}/mail/search`, { term: 'Example' })).status, 401);
  assert.equal((await post(`/api/accounts/${id + 1}/mail/search`, { term: 'Example' })).status, 404);
});
