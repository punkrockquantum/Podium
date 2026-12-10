import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { createModel, ModelError, suggestFacts } from './model.mjs';
import { createIntegrations, IntegrationError } from './integrations.mjs';
import { InputError, MAX_FILE, MAX_TEXT, previewFile } from './import.mjs';
import { createSuggestions } from './suggestions.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']], ['/index.html', ['index.html', 'text/html']],
  ...['style.css', 'forms.css', 'dashboard.js', 'capture.js', 'forms.js', 'connections.js'].map(file =>
    [`/${file}`, [file, file.endsWith('.css') ? 'text/css' : 'text/javascript']]),
]);

async function body(req) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_FILE) throw new InputError('Request exceeds 1 MiB.', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function json(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new InputError('Send a JSON object.', 415);
  const bytes = await body(req);
  try {
    const data = JSON.parse(bytes.toString('utf8'));
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new InputError('Invalid JSON object.'); }
}
function sameOrigin(req) {
  const host = req.headers.host;
  if (!/^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host || '')) throw new InputError('Local access only.', 403);
  if (req.headers.origin && req.headers.origin !== `http://${host}`) throw new InputError('Cross-origin access is not allowed.', 403);
  if (req.method === 'POST' && (req.headers['x-account-atlas'] !== '1' ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin'))) {
    throw new InputError('Use the local dashboard to make changes.', 403);
  }
}

export function dashboardServer({ db, integrations = createIntegrations(), ai = createSuggestions() }) {
  const settings = () => ({ ...integrations.getSettings(), ai: ai.settings() });
  let activeExternal = 0;
  async function external(action) {
    if (activeExternal >= 4) throw new InputError('Too many requests in progress. Try again shortly.', 429);
    activeExternal++;
    try { return await action(); } finally { activeExternal--; }
  }
  async function api(path, req) {
    if (req.method === 'GET') {
      if (path === '/api/accounts') return { accounts: db.listAccounts() };
      if (path === '/api/settings') return settings();
      const m = /^\/api\/accounts\/([1-9]\d*)$/.exec(path);
      if (m) return db.getAccount(m[1]);
    } else if (req.method === 'POST') {
      if (path === '/api/preview-file') {
        if (req.headers['content-type'] !== 'application/octet-stream') throw new InputError('Send file bytes.', 415);
        let name;
        try { name = decodeURIComponent(req.headers['x-file-name'] || ''); } catch { throw new InputError('Invalid file name.'); }
        return previewFile(name, await body(req));
      }
      const data = await json(req);
      switch (path) {
        case '/api/accounts': return db.createAccount(data.name);
        case '/api/settings': integrations.updateSettings(data); return settings();
        case '/api/settings/ai': ai.configure(data); return settings();
        case '/api/microsoft/start': return external(() => integrations.startMicrosoftSignIn());
        case '/api/microsoft/poll': return external(() => integrations.pollMicrosoftSignIn());
        case '/api/microsoft/disconnect': integrations.disconnectMicrosoft(); return settings();
        case '/api/suggest': {
          if (typeof data.text !== 'string' || !data.text.trim() || Buffer.byteLength(data.text) > MAX_TEXT) {
            throw new InputError('Include between 1 byte and 128 KiB of source text.');
          }
          if (data.provider !== undefined && !['local', 'api'].includes(data.provider)) throw new InputError('Unknown suggestion method.');
          return { facts: data.provider === 'api' ? await external(() => ai.suggest(data.text)) : suggestFacts(data.text) };
        }
      }
      const match = /^\/api\/accounts\/([1-9]\d*)\/(events|cursor|cursor\/status|mail\/search|mail\/read)$/.exec(path);
      if (match) {
        const [, accountId, action] = match;
        if (action === 'events') return db.addEvent(accountId, data);
        if (!db.listAccounts().some(a => String(a.id) === accountId)) throw new InputError('Account not found.', 404);
        switch (action) {
          case 'cursor': return external(() => integrations.sendFollowUp({ accountId, prompt: data.prompt }));
          case 'cursor/status': return external(() => integrations.getFollowUp({ accountId, runId: data.runId }));
          case 'mail/search': return external(() => integrations.searchInbox({ accountId, term: data.term }));
          case 'mail/read': {
            const m = await external(() => integrations.readInboxMessage({ accountId, id: data.id }));
            return { type: 'email', title: m.title || 'Untitled email', date: m.date.slice(0, 10), text: m.text,
              truncated: m.truncated, externalId: `outlook:${createHash('sha256').update(m.id).digest('hex')}` };
          }
        }
      }
    } else throw new InputError('Method not supported.', 405);
    throw new InputError('Resource not found.', 404);
  }
  const server = createServer({ requestTimeout: 30000, headersTimeout: 15000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    try {
      sameOrigin(req);
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && assets.has(path)) {
        const [file, type] = assets.get(path);
        const content = await readFile(new URL(`./public/${file}`, import.meta.url));
        res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` }).end(content);
      } else {
        const result = await api(path, req);
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      }
    } catch (e) {
      const known = e instanceof InputError || e instanceof ModelError || e instanceof IntegrationError;
      res.writeHead(known ? e.status : 500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: known ? e.message : 'The dashboard could not complete this request.', code: known ? e.code : undefined }));
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077);
  const dir = process.env.ACCOUNT_DATA_DIR || join(homedir(), '.account-atlas');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = createModel(join(dir, 'accounts.sqlite'));
  const server = dashboardServer({ db });
  const port = Number(process.env.ACCOUNT_PORT || 4317);
  server.listen(port, '127.0.0.1', () => console.log(`Account Atlas: http://127.0.0.1:${server.address().port}/`));
  const stop = () => server.close(() => db.close());
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
