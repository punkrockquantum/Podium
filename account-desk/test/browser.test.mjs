import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { findChrome, launchChrome } from '../../tests/helpers/chrome.js';
import { createModel } from '../model.mjs';
import { createIntegrations } from '../integrations.mjs';
import { createSuggestions } from '../suggestions.mjs';
import { dashboardServer } from '../server.mjs';

test('browser: create account, review a prompt, upload backdated notes and drill into evidence', { skip: !findChrome() }, async t => {
  const db = createModel(':memory:');
  const server = dashboardServer({ db, integrations: createIntegrations({ env: {} }), ai: createSuggestions({ env: {} }) });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const browser = await launchChrome({ width: 1280, height: 900 }); t.after(() => browser.close());
  const page = await browser.page();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const wait = expr => page.waitFor(expr);
  const clickText = text => page.evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)} && b.offsetWidth && !b.disabled);
    if (!b) throw new Error('Button unavailable: ' + ${JSON.stringify(text)}); b.click();
  })()`);
  const capture = async label => {
    await clickText('Add update'); await clickText(label);
    await wait("document.querySelector('.capture-dialog[open] .capture-body')?.childElementCount > 0");
  };
  await page.goto(url);
  await wait("document.querySelector('#card-connectivity')?.textContent.includes('Service Fabric MCP')");
  await page.click('[aria-label="Create a new account"]');
  await page.type('.capture-dialog input', 'Test account');
  await clickText('Create account');
  await wait("document.querySelector('.account-hero h1')?.textContent === 'Test account'");
  assert.match(await page.evaluate("document.querySelector('#card-power').textContent"), /Unknown/);
  await capture('Prompt update');
  await page.type('.capture-dialog textarea', 'Sites: 3; MW: 4.5; Service Fabric: Live');
  await clickText('Review update');
  await wait("document.querySelector('[data-metric=mw]')?.value === '4.5'");
  await page.type('[data-metric=sites]', '0');
  await page.type('.capture-dialog input[type=date]', '2026-03-01');
  await clickText('Save to account');
  await wait("document.querySelector('#card-power [aria-label^=\"Site count: 0 sites\"]')");
  await capture('Upload meeting notes');
  await page.evaluate(`(() => {
    const transfer = new DataTransfer(); transfer.items.add(new File(['MW: 1.5'], 'early-review.md'));
    const file = document.querySelector('.capture-dialog input[type=file]'); file.files = transfer.files; file.dispatchEvent(new Event('change'));
  })()`);
  await clickText('Preview source'); await wait("document.querySelector('[data-metric=mw]')?.value === '1.5'");
  await page.type('.capture-dialog input[type=date]', '2026-01-01');
  await clickText('Save to account');
  await wait("document.querySelector('.hero-meta')?.textContent.includes('2 records')");
  await page.click('#card-power [aria-label^="Power capacity: 4.5"]');
  await wait("document.querySelector('#atlas-detail[open] .record-list')?.textContent.includes('early-review.md')");
  await clickText('early-review.md');
  assert.equal(await page.evaluate("document.querySelector('.evidence-text').textContent"), 'MW: 1.5');
  await page.click('[aria-label="Close detail"]');
  await page.click('[aria-label="Settings"]');
  await wait("document.querySelector('.capture-dialog input[type=password]')");
  await page.type('.capture-dialog input[type=text]', 'bc-test');
  await page.type('.capture-dialog input[type=password]', 'local-fixture');
  await clickText('Save Cursor settings');
  await wait("document.querySelector('.capture-notice').textContent.includes('saved')");
  assert.equal(await page.evaluate("document.querySelector('.capture-dialog input[type=password]').value"), '');
  await clickText('Close');
  await capture('Import email');
  assert.match(await page.evaluate("document.querySelector('.capture-body').textContent"), /Outlook is not connected/);
  await clickText('Close');
  const mobile = await browser.page({ width: 390, height: 844, touch: true });
  await mobile.goto(await page.evaluate('location.href'));
  await mobile.waitFor("document.querySelector('#card-connectivity')");
  assert.equal(await mobile.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.deepEqual([...page.errors, ...mobile.errors], []);
});

test('browser: explicitly send a Cursor prompt and import a selected Outlook message with mocked providers', { skip: !findChrome() }, async t => {
  const db = createModel(':memory:', { seed: false }), a = db.createAccount('Example Exchange');
  const calls = [], run = { id: 'run-test', agentId: 'bc-example' };
  let time = Date.now();
  const integrations = createIntegrations({
    env: { CURSOR_AGENT_ID: run.agentId, CURSOR_API_KEY: 'test-only', MS_TENANT_ID: 'organizations',
      MS_CLIENT_ID: '11111111-2222-3333-4444-555555555555' }, now: () => time,
    fetchImpl: async (target, options) => {
      const u = new URL(target); calls.push([u.hostname, u.pathname]);
      if (u.hostname === 'api.cursor.com' && options.method === 'POST') return Response.json({ run: { ...run, status: 'CREATING' } });
      if (u.hostname === 'api.cursor.com') return Response.json({ ...run, status: 'FINISHED', result: 'MW: 2.5' });
      if (u.pathname.endsWith('/devicecode')) return Response.json({ device_code: 'server-only', user_code: 'TEST-CODE', expires_in: 600, interval: 1 });
      if (u.pathname.endsWith('/token')) return Response.json({ access_token: 'fixture-only', token_type: 'Bearer', scope: 'Mail.Read', expires_in: 600 });
      const item = { id: 'message-1', subject: 'Activation record', receivedDateTime: '2026-03-05T00:00:00Z' };
      if (u.pathname.endsWith('/messages')) return Response.json({ value: [item] });
      if (u.pathname.endsWith('/messages/message-1')) return Response.json({ ...item, body: { contentType: 'text', content: 'Active cross connects: 2' } });
      throw new Error('Unexpected request');
    },
  });
  const server = dashboardServer({ db, integrations, ai: createSuggestions({ env: {} }) });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(() => { db.close(); resolve(); })));
  const browser = await launchChrome(); t.after(() => browser.close());
  const page = await browser.page();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const click = async label => {
    const expr = `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)} && b.offsetWidth && !b.disabled)`;
    await page.waitFor(expr);
    await page.evaluate(`(${expr}).click()`);
  };
  await click('Add update'); await click('Prompt update');
  await page.waitFor("document.querySelector('.capture-dialog textarea')");
  await page.type('.capture-dialog textarea', 'Capacity was confirmed as 2.5 MW.');
  await click('Send prompt to Cursor'); await click('Check latest reply');
  await page.waitFor("document.querySelector('[data-metric=mw]')?.value === '2.5'");
  assert.equal(db.getAccount(a.id).events.length, 0);
  await click('Save to account'); await page.waitFor("document.querySelector('.hero-meta')?.textContent.includes('1 record')");
  assert.match(db.getAccount(a.id).events[0].text, /Capacity was confirmed.*\n\nCursor reply\nMW: 2.5/);
  await click('Add update'); await click('Import email'); await click('Connect Outlook');
  await click('Sign in to Outlook');
  await page.waitFor("document.querySelector('.device-code')?.textContent === 'TEST-CODE'");
  time += 1500;
  await click('Check sign-in');
  await page.waitFor("document.querySelector('.connection-state')?.textContent.includes('Signed in')");
  await page.evaluate("document.querySelectorAll('.capture-dialog[open]')[1].querySelector('.capture-heading button').click()");
  await click('Search Inbox'); await click('2026-03-05 · Activation record');
  await page.waitFor("document.querySelector('[data-metric=active]')?.value === '2'");
  assert.equal(db.getAccount(a.id).events.length, 1);
  await click('Save to account'); await page.waitFor("document.querySelector('.hero-meta')?.textContent.includes('2 records')");
  const email = db.getAccount(a.id).events.find(e => e.type === 'email');
  assert.deepEqual(email.facts, { active: 2 }); assert.equal(email.date, '2026-03-05');
  assert.equal(calls.filter(([host]) => host === 'api.cursor.com').length, 2);
  assert.deepEqual(page.errors, []);
});
