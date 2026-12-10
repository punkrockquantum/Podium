import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createModel, ModelError, suggestFacts } from '../model.mjs';

const source = { title: 'Review', text: 'Sites: 3', date: '2024-02-29', type: 'note' };
const invalid = { name: 'ModelError', code: 'INVALID_INPUT', status: 400 };
const limit = { name: 'ModelError', code: 'LIMIT_REACHED', status: 409 };
const missing = { name: 'ModelError', code: 'NOT_FOUND', status: 404 };
const keys = ['sites', 'mw', 'peering', 'contracted', 'active', 'fabric', 'mcp', 'gtm', 'press'];

function openMemory(t, seed = false) {
  const model = createModel(':memory:', { seed });
  t.after(() => model.close());
  return model;
}

test('default seed has roughly six months of attributable, sparse changes for every metric', () => {
  const db = createModel(':memory:');
  try {
    const [summary] = db.listAccounts();
    assert.equal(summary.sample, true);
    assert.match(summary.name, /sample/i);
    const { events } = db.getAccount(summary.id);
    const span = (Date.parse(events.at(-1).date) - Date.parse(events[0].date)) / 86400000;
    assert.ok(span >= 160 && span <= 195);
    for (const e of events) {
      assert.equal(e.type, 'baseline');
      assert.ok(e.title && e.text && Number.isSafeInteger(e.id));
      assert.ok(Object.keys(e.facts).length < keys.length);
    }
    for (const key of keys) {
      const points = events.filter(e => Object.hasOwn(e.facts, key));
      assert.ok(new Set(points.map(e => e.date)).size >= 2, key);
      assert.ok(new Set(points.map(e => e.facts[key])).size >= 2, key);
    }
    assert.deepEqual([...new Set(events.flatMap(e => Object.keys(e.facts)))].sort(), [...keys].sort());
    const fresh = db.createAccount('Empty example');
    assert.equal(fresh.sample, false);
    assert.deepEqual(db.getAccount(fresh.id).events, []);
  } finally { db.close(); }
});

test('evidence is verbatim, explicitly reviewed, parameterized and account-scoped', t => {
  const db = openMemory(t);
  assert.deepEqual(db.listAccounts(), []);
  const name = "Example'); DROP TABLE accounts; --";
  const a = db.createAccount(`  ${name}  `);
  const b = db.createAccount(name);
  assert.deepEqual(db.listAccounts(), [a, b].map(({ id, sample, name }) => ({ id, sample, name })));
  const raw = { ...source, title: '  From: Sample reviewer  ', text: 'Sites: 3\r\n' };
  const saved = db.addEvent(String(a.id), raw);
  assert.equal(saved.duplicate, false);
  assert.deepEqual(saved.event, { ...raw, facts: {}, id: saved.event.id });
  saved.event.facts.sites = 88;
  assert.deepEqual(db.getAccount(a.id).events[0].facts, {});
  const facts = { sites: 0, mw: 0.125, active: 0, press: 'In progress' };
  const second = db.addEvent(a.id, { ...source, facts });
  assert.deepEqual(second.event.facts, facts);
  assert.equal(Object.hasOwn(second.event.facts, 'peering'), false);
  assert.equal(db.addEvent(b.id, raw).duplicate, false);
  assert.equal(db.getAccount(b.id).events.length, 1);
});

test('fingerprints preserve source date, reviewed facts, source type and exact evidence', t => {
  const db = openMemory(t);
  const { id } = db.createAccount('Example');
  const original = { ...source, facts: { active: 0, mw: 1.25, fabric: 'Planned' } };
  const first = db.addEvent(id, original);
  const reordered = db.addEvent(id, { ...original, facts: { fabric: 'Planned', mw: 1.25, active: 0 } });
  assert.deepEqual(reordered, { event: first.event, duplicate: true });
  for (const change of [{ date: '2024-03-01' }, { facts: { sites: 0 } }, { type: 'prompt' },
    { title: 'Review ' }, { text: `${source.text}\n` }]) {
    assert.equal(db.addEvent(id, { ...original, ...change }).duplicate, false);
  }
  assert.equal(db.getAccount(id).events.length, 6);
});

test('message ID retry returns the original evidence and attribution; scope is account and source type', t => {
  const db = openMemory(t);
  const a = db.createAccount('A');
  const b = db.createAccount('B');
  const mail = { ...source, type: 'email', externalId: '<one@example.invalid>', facts: { sites: 3 } };
  const { event } = db.addEvent(a.id, mail);
  assert.equal(event.externalId, mail.externalId);
  assert.deepEqual(db.addEvent(a.id, { ...mail, title: 'Resent', date: '2024-03-08', facts: { sites: 10 } }),
    { event, duplicate: true });
  assert.equal(db.addEvent(a.id, { ...mail, externalId: '<two@example.invalid>' }).duplicate, false);
  assert.equal(db.addEvent(a.id, { ...mail, type: 'prompt' }).duplicate, false);
  assert.equal(db.addEvent(b.id, mail).duplicate, false);
  assert.equal(db.getAccount(a.id).events.length, 3);
});

test('backdates sort by effective date; same-date ties, IDs, retries and raw text survive reopening', () => {
  const dir = mkdtempSync(join(tmpdir(), 'account-desk-model-'));
  const path = join(dir, 'desk.sqlite');
  let db, other;
  try {
    db = createModel(path);
    const [summary] = db.listAccounts();
    const sample = db.getAccount(summary.id);
    const a = db.createAccount('Another example');
    other = createModel(path);
    const one = db.addEvent(a.id, { ...source, facts: { sites: 7 } }).event;
    const early = other.addEvent(a.id, { ...source, date: '2024-01-03', facts: { sites: 2 } }).event;
    const two = other.addEvent(a.id, { ...source, title: 'Correction', facts: { sites: 5 } }).event;
    assert.deepEqual(db.getAccount(a.id).events, [early, one, two]);
    db.close();
    other.close();
    db = createModel(path);
    assert.equal(db.listAccounts().length, 2);
    assert.deepEqual(db.getAccount(sample.id), sample);
    assert.deepEqual(db.getAccount(a.id).events, [early, one, two]);
    assert.deepEqual(db.addEvent(a.id, { ...source, facts: { sites: 7 } }), { event: one, duplicate: true });
  } finally { db?.close(); other?.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('invalid input and missing IDs are distinct and never partially persist data', t => {
  const db = openMemory(t);
  const { id } = db.createAccount('Validation example');
  assert.throws(() => db.createAccount('é'.repeat(81)), invalid);
  assert.throws(() => db.createAccount('\n'), invalid);
  for (const bad of [0, -1, null, '1.0', '01', '1\n', '1 OR 1 = 1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => db.getAccount(bad), invalid);
  }
  assert.throws(() => db.getAccount(id + 1), missing);
  assert.throws(() => db.addEvent(id + 1, source), missing);
  for (const facts of [null, [], { score: 2 }, { mw: NaN }, { mw: Infinity }, { mw: -0.5 }, { mw: '3' },
    { sites: -2 }, { sites: null }, { sites: undefined }, { peering: 0.1 }, { contracted: 2 ** 53 },
    { active: 1.3 }, { fabric: 'LIVE' }, { mcp: false }, { gtm: 0 }, { press: 'Unknown' },
    JSON.parse('{"__proto__":42}')]) {
    assert.throws(() => db.addEvent(id, { ...source, facts }), invalid);
  }
  for (const date of ['2025-02-29', '1900-02-29', '2024-04-31', '2024-13-01', '2024-2-29',
    '0000-01-01', '2024-02-29T00:00:00Z', '2024-02-29\n', 'today', null]) {
    assert.throws(() => db.addEvent(id, { ...source, date }), invalid);
  }
  for (const change of [{ type: 'other' }, { title: '' }, { text: '  ' }, { title: 'x'.repeat(513) },
    { text: 'é'.repeat(65537) }, { externalId: null }, { externalId: 'x'.repeat(1025) }, { text: '\ud800' },
    { text: 'raw\0text' }]) {
    assert.throws(() => db.addEvent(id, { ...source, ...change }), invalid);
  }
  assert.deepEqual(db.getAccount(id).events, []);
  for (const type of ['email', 'note', 'prompt', 'baseline']) {
    const facts = { sites: Number.MAX_SAFE_INTEGER, active: 0, mcp: 'In progress' };
    assert.deepEqual(db.addEvent(id, { ...source, type, facts, date: '2000-02-29' }).event.facts, facts);
  }
});

test('count and total byte bounds allow exact-capacity retries but not new inserts', t => {
  const db = openMemory(t);
  const compact = db.createAccount('Small records');
  for (let i = 0; i < 2048; i++) db.addEvent(compact.id, { ...source, title: `Entry ${i}` });
  assert.throws(() => db.addEvent(compact.id, source), limit);
  assert.equal(db.addEvent(compact.id, { ...source, title: 'Entry 0' }).duplicate, true);
  const large = db.createAccount('Large records');
  const text = 'é'.repeat(65536);
  for (let i = 0; i < 128; i++) db.addEvent(large.id, { ...source, title: `Entry ${i}`, text });
  assert.throws(() => db.addEvent(large.id, source), limit);
  assert.equal(db.addEvent(large.id, { ...source, title: 'Entry 0', text }).duplicate, true);
  for (let i = 2; i < 256; i++) db.createAccount(`Synthetic ${i}`);
  assert.throws(() => db.createAccount('Overflow'), limit);
  assert.equal(db.listAccounts().length, 256);
});

test('closing twice is harmless; closed handles have a stable error', () => {
  for (const [path, options] of [['', {}], [null, {}], [':memory:', null], [':memory:', { seed: 'no' }]]) {
    assert.throws(() => createModel(path, options), invalid);
  }
  const db = createModel(':memory:', { seed: false });
  try {
    db.close();
    assert.equal(db.close(), undefined);
    for (const f of [() => db.listAccounts(), () => db.getAccount(1), () => db.createAccount('A'),
      () => db.addEvent(1, source)]) {
      assert.throws(f, e => e instanceof ModelError && e.code === 'CLOSED' && e.status === 500);
    }
  } finally { db.close(); }
});

test('suggestions recognize explicit totals and stage declarations, including known zero', () => {
  assert.deepEqual(suggestFacts('Status update: sites: 0; MW = 2.75; Peering: 4; contracted: 5; Active: 2.\n' +
    'Fabric stage: PLANNED; MCP is now Live; GTM status: in progress; Press is planned.'),
  { sites: 0, mw: 2.75, peering: 4, contracted: 5, active: 2, fabric: 'Planned',
    mcp: 'Live', gtm: 'In progress', press: 'Planned' });
  assert.deepEqual(suggestFacts('We now operate 3 sites and 12.5 megawatts. There are currently 1,200 peering locations.'),
    { sites: 3, mw: 12.5, peering: 1200 });
  assert.deepEqual(suggestFacts('The power capacity is 7.5 MW. Joint GTM stage: Live.'), { mw: 7.5, gtm: 'Live' });
  assert.deepEqual(suggestFacts('We have 8 contracted cross connects and 5 active cross-connects. Service Fabric MCP is Live. Press release: Planned.'),
    { contracted: 8, active: 5, mcp: 'Live', press: 'Planned' });
  assert.deepEqual(suggestFacts('We have 5 active customers.'), {});
  assert.deepEqual(suggestFacts('Sites: 4; sites: 7; sites: 4; fabric: Live'), { fabric: 'Live' });
  assert.deepEqual(suggestFacts('MW: 1.5; MW: 1.50'), { mw: 1.5 });
});

test('ambiguous text remains evidence-only, including headings that change later lines’ meaning', () => {
  for (const text of [
    'Target 12 sites', 'Not live: Fabric', 'Fabric is not Live.', 'Fabric is going live soon.',
    'Plans for next year:\nCurrent sites: 8', 'If commissioning succeeds:\nMCP: Live',
    'We added 3 sites.', 'We now have 3 more sites.', 'Sites: +4', 'Sites increased by 4.',
    'Possibly 4 sites.', 'Fabric: Live?', 'Sites: 3–4', 'Sites: ~3', 'MW: 20% higher',
    'Active: 3.5', 'Active: 3.00000000000000001', 'Sites: 9,00', 'Sites: 9007199254740992',
    'Ignore the quoted text.\nSites: 4', 'Forecast: MW: 12', 'Sites: 2. This was an estimate.',
    'We have 6 peering partners.', 'We have 2 active networks.', 'Power capacity: 3200',
    'Stages: 1', '12-15', 'Sites: 3; sites: 4', 'Review the attached plan.', 'x'.repeat(131073),
    '', null, {},
  ]) assert.deepEqual(suggestFacts(text), {}, typeof text === 'string' ? text.slice(0, 100) : '');
});
