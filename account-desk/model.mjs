import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const counts = ['sites', 'peering', 'contracted', 'active'];
const stageKeys = ['fabric', 'mcp', 'gtm', 'press'];
const keys = ['sites', 'mw', 'peering', 'contracted', 'active', ...stageKeys];
const stages = ['Planned', 'In progress', 'Live'];
const types = ['note', 'email', 'prompt', 'baseline'];
const max = Object.freeze({ name: 160, title: 512, text: 131072, externalId: 1024,
  accounts: 256, events: 2048, accountText: 16 * 1024 * 1024 });

export class ModelError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'ModelError';
    this.code = code;
    this.status = status;
  }
}

function invalid(message) { throw new ModelError('INVALID_INPUT', 400, message); }

function boundedText(value, key) {
  if (typeof value !== 'string' || value.length > max[key] || !value.trim() ||
      value.includes('\0') || !value.isWellFormed() || Buffer.byteLength(value) > max[key]) {
    invalid(`${key} must be nonblank UTF-8 text of at most ${max[key]} bytes.`);
  }
  return value;
}

function validDate(value) {
  if (typeof value !== 'string' || value.length !== 10 || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function record(value) {
  return value !== null && typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function validateFacts(input) {
  if (!record(input)) invalid('facts must be an object.');
  for (const key of Reflect.ownKeys(input)) {
    if (!keys.includes(key)) invalid('Unknown fact key.');
  }
  const facts = {};
  for (const key of keys) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (stageKeys.includes(key)) {
      if (!stages.includes(value)) invalid(`${key} must be Planned, In progress or Live.`);
    } else if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER ||
        (key !== 'mw' && !Number.isSafeInteger(value))) {
      invalid(`${key} must be a nonnegative ${key === 'mw' ? 'number' : 'integer count'} in range.`);
    }
    facts[key] = value === 0 ? 0 : value;
  }
  return facts;
}

function validateEvent(input) {
  if (!record(input)) invalid('Expected a source object.');
  const title = boundedText(input.title, 'title');
  const text = boundedText(input.text, 'text');
  if (!types.includes(input.type)) invalid('Unknown source type.');
  if (!validDate(input.date)) invalid('date must be a real YYYY-MM-DD calendar date.');
  const externalId = input.externalId === undefined ? null : boundedText(input.externalId, 'externalId');
  const facts = validateFacts(input.facts === undefined ? {} : input.facts);
  return { title, text, type: input.type, date: input.date, externalId, facts };
}

function asId(id) {
  if (typeof id === 'string' && id.length <= 16 && /^[1-9]\d*$/.test(id)) id = Number(id);
  if (!Number.isSafeInteger(id) || id < 1) invalid('Invalid account ID.');
  return id;
}

// Only complete declarations are matched. Do not fish numbers out of a fragment
// whose surrounding words might indicate a target, a hypothetical or a delta.
const labels = { // [field label, spoken unit (if numeric)]
  sites: ['sites?|site count', 'sites?'],
  mw: ['mw|megawatts?|(?:power )?capacity in mw', 'mw|megawatts?'],
  peering: ['peering(?: locations?)?', 'peering locations?'],
  contracted: ['contracted(?: cross[- ]connects?)?|cross[- ]connects? contracted', 'contracted cross[- ]connects?'],
  active: ['active(?: cross[- ]connects?)?|cross[- ]connects? active', 'active cross[- ]connects?'],
  fabric: ['(?:service )?fabric'], mcp: ['(?:service fabric ?)?mcp'],
  gtm: ['(?:joint )?(?:gtm|go-to-market)'], press: ['press(?: release)?'],
};
const numberLiteral = '((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)';
const declarations = Object.entries(labels).map(([key, [label, unit]]) => {
  const stage = stageKeys.includes(key);
  const value = stage ? '(planned|in progress|live)' : numberLiteral;
  const suffix = stage ? 'stage|status' : 'total|count';
  const verb = stage ? 'is(?: now| currently)?' : '(?:(?:is|are)(?: now| currently)?|totals?)';
  const delimiter = `(?:\\s*[:=]\\s*|\\s+${verb}\\s+)`;
  return {
    key,
    field: new RegExp(`^(?:the )?(?:current |total )?(?:${label})(?: (?:${suffix}))?${delimiter}${value}$`, 'i'),
    quantity: unit && new RegExp(`^${numberLiteral}\\s+(?:${unit})$`, 'i'),
  };
});
declarations.push({ key: 'mw',
  field: new RegExp(`^(?:the )?(?:current |total )?(?:power )?capacity(?:\\s*[:=]\\s*| is )${numberLiteral} (?:mw|megawatts?)$`, 'i') });

export function suggestFacts(text) {
  if (typeof text !== 'string' || text.length > max.text || Buffer.byteLength(text) > max.text) return {};
  const candidates = new Map();
  const remember = (key, raw) => {
    const value = stageKeys.includes(key)
      ? stages.find(stage => stage.toLowerCase() === raw.toLowerCase())
      : Number(raw.replaceAll(',', ''));
    if (typeof value === 'number' && (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER ||
        (counts.includes(key) && (raw.includes('.') || !Number.isSafeInteger(value))))) return false;
    if (!candidates.has(key)) candidates.set(key, value);
    else if (candidates.get(key) !== value) candidates.set(key, null); // contradictory
    return true;
  };
  const body = text.trim().replace(/^(?:current totals|status update|current status)\s*:\s*/i, '').replace(/\.$/, '');
  if (!body) return {};
  for (const sentence of body.split(/[;\n]+|\.\s+/)) {
    const line = sentence.trim().replace(/\s+/g, ' ');
    if (!line) continue;
    const report = /^(?:we (?:(?:currently|now) )?(?:have|operate)|there (?:are|is)(?: now| currently)?) (?:a total of )?/i.exec(line);
    const clauses = line.slice(report?.[0].length ?? 0).split(/,\s+(?:and\s+)?|\s+and\s+/i);
    for (const clause of clauses) {
      let found = false;
      for (const { key, field, quantity } of declarations) {
        const match = report ? quantity?.exec(clause) : field.exec(clause);
        if (match) { found = remember(key, match[1]); break; }
      }
      if (!found) return {};
    }
  }
  return Object.fromEntries([...candidates].filter(([, value]) => value !== null));
}

// Identifiers below come exclusively from the module's fixed key list.
const columns = keys.join(', ');
const accountColumns = 'id, name, sample';
const eventColumns = `id, title, text, type, date, external_id, ${columns}`;
const schema = `
  CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(CAST(name AS BLOB)) BETWEEN 1 AND ${max.name}),
    sample INTEGER NOT NULL DEFAULT 0 CHECK (sample IN (0, 1))
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS accounts_one_sample ON accounts(sample) WHERE sample = 1;
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    title TEXT NOT NULL CHECK (length(CAST(title AS BLOB)) BETWEEN 1 AND ${max.title}),
    text TEXT NOT NULL CHECK (length(CAST(text AS BLOB)) BETWEEN 1 AND ${max.text}),
    type TEXT NOT NULL CHECK (type IN ('note', 'email', 'prompt', 'baseline')),
    date TEXT NOT NULL CHECK (
      date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND substr(date, 1, 4) <> '0000' AND date(date, '+0 days') IS date
    ),
    external_id TEXT CHECK (length(CAST(external_id AS BLOB)) BETWEEN 1 AND ${max.externalId}),
    fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
    ${counts.map(k => `${k} INTEGER CHECK (${k} BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER})`).join(', ')},
    mw REAL CHECK (mw BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}),
    ${stageKeys.map(k => `${k} TEXT CHECK (${k} IN ('Planned', 'In progress', 'Live'))`).join(', ')}
  ) STRICT;
  CREATE INDEX IF NOT EXISTS events_timeline ON events(account_id, date, id);
  CREATE UNIQUE INDEX IF NOT EXISTS events_source_id ON events(account_id, type, external_id)
    WHERE external_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS events_fingerprint ON events(account_id, fingerprint)
    WHERE external_id IS NULL;
  CREATE TRIGGER IF NOT EXISTS accounts_limit BEFORE INSERT ON accounts
    WHEN (SELECT count(*) FROM accounts) >= ${max.accounts}
    BEGIN SELECT RAISE(ABORT, 'Account count limit reached.'); END;
  CREATE TRIGGER IF NOT EXISTS events_limit BEFORE INSERT ON events
    WHEN (SELECT count(*) >= ${max.events}
                 OR coalesce(sum(octet_length(text)), 0) + octet_length(NEW.text) > ${max.accountText}
          FROM events WHERE account_id = NEW.account_id)
    BEGIN SELECT RAISE(ABORT, 'Account source limit reached.'); END;
`;

function account(row) { return { id: row.id, name: row.name, sample: row.sample === 1 }; }
function event(row) {
  return { id: row.id, title: row.title, text: row.text, type: row.type, date: row.date,
    ...(row.external_id === null ? {} : { externalId: row.external_id }),
    facts: Object.fromEntries(keys.filter(key => row[key] !== null).map(key => [key, row[key]])) };
}

// Fictional source records, not an interpolated daily series. Each note supports
// just the facts actually recorded on that date.
const sampleNotes = [
  [181, 'Opening inventory', 'The fictional opening inventory lists 2 sites, 3.5 MW and 1 peering location.', { sites: 2, mw: 3.5, peering: 1 }],
  [168, 'Cross connect register', 'The sample register shows 2 contracted cross connects and 0 active cross connects.', { contracted: 2, active: 0 }],
  [154, 'Workstream kickoff', 'Fabric and MCP are both at the Planned stage. GTM is Planned.', { fabric: 'Planned', mcp: 'Planned', gtm: 'Planned' }],
  [132, 'Commissioning report', 'Commissioned totals are 3 sites and 5 MW. Fabric is In progress.', { sites: 3, mw: 5, fabric: 'In progress' }],
  [114, 'Activation log', 'Of the 3 contracted cross connects, 1 is active. Service Fabric MCP is In progress.', { active: 1, contracted: 3, mcp: 'In progress' }],
  [97, 'Rollout brief', 'The go-to-market workstream is In progress. Press is Planned.', { gtm: 'In progress', press: 'Planned' }],
  [76, 'Network acceptance', 'There are now 3 peering locations. Fabric is Live.', { peering: 3, fabric: 'Live' }],
  [58, 'Power audit', 'The audited total is 8.25 MW across 4 sites.', { mw: 8.25, sites: 4 }],
  [39, 'Service review', 'The register shows 5 contracted cross connects and 3 active cross connects. Service Fabric MCP is Live.', { contracted: 5, active: 3, mcp: 'Live' }],
  [20, 'Launch readiness', 'GTM is Live. Press is In progress; the release has not gone out.', { gtm: 'Live', press: 'In progress' }],
  [4, 'Operations closeout', 'Operations confirms 4 peering locations and an audited 8 MW after remeasurement.', { peering: 4, mw: 8 }],
];

export function createModel(dbPath, options = {}) {
  if (typeof dbPath !== 'string' || !dbPath.trim() || dbPath.includes('\0') || !dbPath.isWellFormed()) {
    invalid('Expected a database file path or :memory:.');
  }
  if (!record(options)) invalid('Expected a model options object.');
  const { seed = true } = options;
  if (typeof seed !== 'boolean') invalid('seed must be boolean.');
  const db = new DatabaseSync(dbPath);
  let closed = false;
  function open() { if (closed) throw new ModelError('CLOSED', 500, 'Model is closed.'); }
  function transaction(fn, write = true) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) {
      db.exec('ROLLBACK');
      if (error.errcode === 1811 && ['Account count limit reached.', 'Account source limit reached.'].includes(error.message)) {
        throw new ModelError('LIMIT_REACHED', 409, error.message);
      }
      throw error;
    }
  }
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    transaction(() => db.exec(schema));
    const allAccounts = db.prepare(`SELECT ${accountColumns} FROM accounts ORDER BY id`);
    const selectAccount = db.prepare(`SELECT ${accountColumns} FROM accounts WHERE id = ?`);
    const countAccounts = db.prepare('SELECT count(*) AS n FROM accounts');
    const newAccount = db.prepare(`INSERT INTO accounts(name, sample) VALUES (?, ?) RETURNING ${accountColumns}`);
    const history = db.prepare(`SELECT ${eventColumns} FROM events WHERE account_id = ? ORDER BY date, id`);
    const byId = db.prepare(`SELECT ${eventColumns} FROM events WHERE account_id = ? AND type = ? AND external_id = ?`);
    const byHash = db.prepare(`SELECT ${eventColumns} FROM events WHERE account_id = ? AND external_id IS NULL AND fingerprint = ?`);
    const insert = db.prepare(`INSERT INTO events(account_id, title, text, type, date, external_id, fingerprint, ${columns})
      VALUES (?, ?, ?, ?, ?, ?, ?, ${keys.map(() => '?').join(', ')}) RETURNING ${eventColumns}`);

    function requireAccount(id) {
      const row = selectAccount.get(id);
      if (!row) throw new ModelError('NOT_FOUND', 404, 'Account not found.');
      return row;
    }
    function append(id, source) {
      const { title, text, type, date, externalId, facts } = source;
      const fingerprint = createHash('sha256').update(JSON.stringify([type, date, title, text, facts])).digest('hex');
      const existing = externalId === null ? byHash.get(id, fingerprint) : byId.get(id, type, externalId);
      if (existing) return { event: event(existing), duplicate: true };
      const row = insert.get(id, title, text, type, date, externalId, fingerprint, ...keys.map(k => facts[k] ?? null));
      return { event: event(row), duplicate: false };
    }
    if (seed) transaction(() => {
      if (countAccounts.get().n !== 0) return;
      const { id } = newAccount.get('Lantern Vale Exchange (sample)', 1);
      const today = new Date();
      for (const [daysAgo, title, text, facts] of sampleNotes) {
        const date = new Date(today.getTime() - daysAgo * 86400000).toISOString().slice(0, 10);
        append(id, validateEvent({ title, text, facts, type: 'baseline', date }));
      }
    });

    return {
      listAccounts() { open(); return allAccounts.all().map(account); },
      createAccount(name) {
        open();
        const displayName = boundedText(name, 'name').trim();
        return transaction(() => ({ ...account(newAccount.get(displayName, 0)), events: [] }));
      },
      getAccount(accountId) {
        open();
        const id = asId(accountId);
        return transaction(() => ({ ...account(requireAccount(id)), events: history.all(id).map(event) }), false);
      },
      addEvent(accountId, input) {
        open();
        const id = asId(accountId);
        const source = validateEvent(input);
        return transaction(() => { requireAccount(id); return append(id, source); });
      },
      close() { if (!closed) { db.close(); closed = true; } },
    };
  } catch (error) { db.close(); throw error; }
}
