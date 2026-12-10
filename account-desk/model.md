# Account Desk model

`model.mjs` exports `createModel`, `suggestFacts` and `ModelError`. All calls are synchronous on Node 22.23+; there are no package, network or service dependencies. Each reviewed fact belongs to one source event. There is no separate mutable “current value” or aggregate score.

```js
import { createModel, suggestFacts } from './model.mjs';

const db = createModel(':memory:', { seed: false });
try {
  const { id } = db.createAccount('Example Exchange');
  const text = 'We now have 3 sites and 7.5 MW. Fabric is Live.';
  const suggestions = suggestFacts(text); // { sites: 3, mw: 7.5, fabric: 'Live' }
  // Suppose the reviewer confirms only the site count.
  const { event, duplicate } = db.addEvent(id, {
    title: 'Inventory review', text, type: 'note', date: '2026-03-19',
    facts: { sites: suggestions.sites },
  });
  // event.facts is { sites: 3 }; no other measurement has been recorded.
} finally {
  db.close();
}
```

## API

- `createModel(dbPath, {seed = true} = {})` opens or creates a SQLite file and returns the handle below. Pass a nonblank path string in an existing directory, or `':memory:'` for an independent transient database. If `seed` is true and there are no accounts, it inserts **Lantern Vale Exchange (sample)** and its fictional baseline sources atomically. The dates span about six months relative to first seeding. Opening a nonempty database never replaces or refreshes its data. `seed: false` skips seeding; it does not hide an existing sample.
- `listAccounts()` returns `[{id, name, sample}, …]` in ascending ID (creation) order; `[]` if empty. `id` is a positive integer and `sample` is a boolean. Events are **not** included.
- `createAccount(name)` returns `{id, name, sample: false, events: []}`. Only the name is trimmed. Names are display labels, not identities: two accounts can share a name.
- `getAccount(accountId)` returns `{id, name, sample, events: [Event, …]}`. Events are sorted by `(date ASC, id ASC)`. Missing accounts throw, not `null`.
- `addEvent(accountId, {title, text, type, date, facts?, externalId?})` returns `{event: Event, duplicate: boolean}`. The result is the stored event, including its original ID on a retry. Validation happens before duplicate lookup; invalid input never modifies a record. Extra event fields are not stored. Omit `facts` (or supply `{}`) to save evidence only. This method **never calls the extractor**.
- `close()` returns `undefined`, releases the connection and can be called more than once.

Account methods take an integer ID or its canonical positive decimal string (e.g. `3` or `'3'`, not `'03'`). Returned accounts, events and `facts` objects are snapshots; mutating them does not write to the database.

### Event shape and limits

An event is `{id, title, text, type, date, facts, externalId?}`. The integer `id` is stable and unique within the database. `externalId` is returned only when supplied. Source title, body, date and external ID are retained exactly; no whitespace stripping, case folding, HTML interpretation or inference changes the evidence.

- `type`: exactly `note`, `email`, `prompt` or `baseline`.
- `date`: an actual Gregorian calendar date `YYYY-MM-DD`, years 0001–9999, **not** an import timestamp. Convert provider datetimes to the chosen source date before calling. Earlier entries can be imported later.
- `facts`: a plain object. Only the nine keys below are accepted. Omit unknown metrics; `null`, `undefined` values, numeric strings and nonfinite numbers are not valid facts.
  - `sites`, `peering`, `contracted`, `active`: nonnegative safe integer counts (sites, peering locations, contracted cross connects and active cross connects respectively).
  - `mw`: nonnegative numeric power capacity in megawatts, fractional values allowed, at most `Number.MAX_SAFE_INTEGER`.
  - `fabric`, `mcp`, `gtm`, `press`: exactly `Planned`, `In progress` or `Live`.
- Names, titles, bodies and external IDs are nonblank, well-formed Unicode strings without NUL. Maximum UTF-8 bytes: name **160** before trimming, title **512**, body **131,072**, external ID **1,024**.
- Database bounds: **256 accounts**; **2,048 events and 16 MiB of source body text per account**. SQLite enforces insert limits, field size/range checks, unique source identities and foreign keys. A valid retry still succeeds at capacity.

Numeric values are **absolute observations**, not increments. To show a metric as of a date, walk events in the returned order through that date and use the last event *containing that key*. Retain that event’s ID and date for attribution. A later same-day entry takes precedence only for the keys it reports. Before the first report, the value is unknown; an explicit `0` is known. A newly backdated source changes historical ordering without rewriting any existing entry.

### Retry and import identity

With an `externalId`, identity is `(accountId, type, externalId)`, compared exactly. An email reimport with the same provider message ID returns the first saved email even if the fetched body, date or reviewed facts now differ. Different message IDs remain distinct even with identical bodies. The same rule can identify a prompt by its external run ID.

Without an external ID, the key is `(accountId, SHA-256(JSON.stringify([type, date, title, text, facts])))`, with `facts` in the canonical key order `sites, mw, peering, contracted, active, fabric, mcp, gtm, press`. Identical input in a different property order is a retry; the same wording on a different date is a different observation. Changing reviewed facts without an external ID creates a separate sourced entry. ID-backed imports and fingerprint-only imports are separate identity spaces; consistently supply the provider ID when available. Lookup and insertion share a write transaction.

### Suggestions

`suggestFacts(text)` returns a **candidate** sparse facts object or `{}`. It reads no account state and performs no write. It recognizes complete, case-insensitive declarations such as `Sites: 3; MW: 7.5`, `We currently have 3 active cross connects.`, `Power capacity: 7.5 MW` and `Joint GTM stage: in progress`. Stages are normalized to their canonical spelling. It can read multiple declarations and drops a key with conflicting values.

The parser deliberately does not extract a number from the middle of unrecognized prose. If any clause falls outside its reporting grammar (e.g. a forecast heading, a negation, a delta, an ambiguous unit, a question or an unrelated sentence), the whole text yields `{}`. Non-string or oversized input likewise yields `{}`. Show the original text for review; a human can record supported facts even if the parser abstains.

### Errors

Model-level failures throw `ModelError extends Error` with `.name === 'ModelError'`, a human-readable `.message`, and stable `.code` / numeric `.status`:

- `INVALID_INPUT` / `400`: invalid path argument, options, name, ID, source fields or facts.
- `NOT_FOUND` / `404`: valid account ID does not exist.
- `LIMIT_REACHED` / `409`: a new insert would exceed an account/database count or total body-byte quota.
- `CLOSED` / `500`: a handle method other than `close()` was called after closing.

Underlying open, filesystem, SQLite locking (after a five-second busy timeout), corruption or schema errors propagate as native errors rather than being recast as bad user input. A failed write is not a partial source or a partial set of facts.

Run the model tests from the repository root: `node --test account-desk/test/model.test.mjs`.
