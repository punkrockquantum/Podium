import { action, api, field, hint, input, localDay, modal, node } from './forms.js';
import { openSettings } from './connections.js';
export { openSettings };

const metrics = [
  ['sites', 'Sites'], ['mw', 'Power (MW)'], ['peering', 'Peering locations'],
  ['contracted', 'Contracted cross connects'], ['active', 'Active cross connects'],
  ['fabric', 'Service Fabric', true], ['mcp', 'Service Fabric MCP', true],
  ['gtm', 'Joint GTM', true], ['press', 'Press release', true],
];
const sourceNames = { note: 'Note', email: 'Email', baseline: 'Baseline HTML', prompt: 'Quick prompt' };

export function openNewAccount({ onSaved }) {
  const m = modal('New account', 'Account directory');
  const name = input('text', '', 160);
  const create = () => m.run(async () => {
    const account = await api('/api/accounts', { name: name.value });
    m.close(); await onSaved(account.id);
  });
  m.show(hint('Start with an empty account. Values appear as you add dated evidence.'), field('Account name', name));
  m.footer.append(action('Create account', create, true));
  name.addEventListener('keydown', e => { if (e.key === 'Enter') create(); });
  name.focus();
}

export function openCapture({ account, mode, onSaved }) {
  const m = modal({ prompt: 'Quick prompt', upload: 'Upload a source', email: 'Import email' }[mode], account.name);
  const base = `/api/accounts/${account.id}`;
  const btn = (label, fn, primary = false) => action(label, () => m.run(fn), primary);
  let config, typed = '', pickedFile = null;
  const runKey = `account-atlas:last-run:${account.id}`;
  let lastRun;
  try { lastRun = sessionStorage.getItem(runKey); } catch { /* Optional tab-scoped handle. */ }
  const settings = (section, refresh) => {
    const d = openSettings({ section });
    d.addEventListener('close', () => m.run(async () => {
      config = await api('/api/settings'); if (m.d.open) refresh();
    }), { once: true });
  };
  const start = () => mode === 'upload' ? upload() : mode === 'email' ? email() : prompt();

  async function review(source) {
    const { facts } = await api('/api/suggest', { text: source.suggestionText ?? source.text });
    if (!m.d.open) return;
    m.title('Review account update');
    const title = input('text', [...source.title].slice(0, 125).join(''), 160);
    const date = input('date', source.date || localDay());
    const controls = new Map(), grid = node('div', 'facts-grid');
    for (const [k, label, stage] of metrics) {
      const c = stage ? node('select') : input('number');
      if (stage) for (const v of ['', 'Planned', 'In progress', 'Live']) c.add(new Option(v || 'No update', v));
      else { c.min = '0'; c.step = k === 'mw' ? 'any' : '1'; c.placeholder = 'No update'; }
      if (Object.hasOwn(facts, k)) c.value = String(facts[k]);
      c.dataset.metric = k;
      controls.set(k, c); grid.append(field(label, c));
    }
    const sourceBlock = node('details', 'source-preview', node('summary', '', `Source text · ${sourceNames[source.type]}`), node('pre', '', source.text));
    sourceBlock.open = true;
    const snapshotNote = hint('Enter absolute totals or stages supported by this source. Blank fields leave previous values unchanged; zero records a known zero.');
    m.show(node('div', 'review-meta', field('Source title', title), field('Observation date', date)), sourceBlock,
      source.truncated ? hint('Outlook returned a shortened excerpt. Only the text shown above will be stored.') : null,
      node('h3', 'capture-subtitle', 'Reported changes'), snapshotNote, grid);
    // Nothing reaches an outside suggestion provider until this distinctly labelled action.
    if (config.ai.keySet) {
      const host = new URL(config.ai.endpoint).host;
      m.body.append(btn(`Suggest from source via ${host}`, async () => {
        const { facts: suggestions } = await api('/api/suggest', { provider: 'api', text: source.text });
        for (const [k, v] of Object.entries(suggestions)) {
          const c = controls.get(k);
          if (c && c.value === '') c.value = String(v);
        }
        m.notice.textContent = Object.keys(suggestions).length ? 'Review the suggestions. Existing entries were kept.' : 'No supported values found.';
      }));
    }
    m.footer.append(action('Back', start), btn('Save to account', async () => {
      const reviewed = {};
      for (const [k, c] of controls) {
        if (!c.checkValidity()) throw new Error(`Check the value for ${metrics.find(item => item[0] === k)[1]}.`);
        if (c.value !== '') reviewed[k] = c.type === 'number' ? c.valueAsNumber : c.value;
      }
      const { duplicate } = await api(`${base}/events`, { title: title.value, date: date.value, type: source.type,
        text: source.text, externalId: source.externalId, facts: reviewed });
      if (duplicate) {
        m.show(hint('This source was already saved. The original observation and its reviewed values have been kept.'));
        m.title('Already in account');
        m.footer.append(action('Done', () => { m.close(); onSaved(account.id); }, true));
      } else { m.close(); await onSaved(account.id); }
    }, true));
  }

  async function checkRun() {
    const result = await api(`${base}/cursor/status`, { runId: lastRun });
    if (!m.d.open) return;
    if (!result.reply) {
      m.notice.textContent = `Cursor status: ${result.status}. ${['RUNNING','CREATING','WAITING_FOR_BACKGROUND_WORK'].includes(result.status) ? 'Check again for the reply.' : 'No reply text is available.'}`;
      return;
    }
    const transcript = `Prompt\n${result.prompt}\n\nCursor reply\n${result.reply}`;
    const fits = new TextEncoder().encode(transcript).length <= 131072;
    await review({ title: 'Cursor follow-up', type: 'prompt', date: localDay(),
      text: fits ? transcript : result.reply, suggestionText: result.reply, externalId: `cursor:${result.runId}` });
    m.notice.textContent = [!fits && 'The transcript exceeds the entry limit. Only the reply is included.',
      result.truncated && 'Only the first 32,000 characters of the Cursor reply are shown.'].filter(Boolean).join(' ');
  }
  function prompt() {
    m.title('Quick prompt');
    const text = node('textarea'); text.rows = 5; text.maxLength = 64000; text.value = typed;
    text.placeholder = 'For example: We now have 4 sites and 12.5 MW.';
    text.addEventListener('input', () => { typed = text.value; });
    m.show(field('What changed?', text), hint('Review this as a local account update, or send the typed prompt to your configured Cursor agent.'));
    if (config.cursorKeySet && config.cursorAgentId) {
      const toCursor = btn('Send prompt to Cursor', async () => {
        const ref = await api(`${base}/cursor`, { prompt: typed });
        lastRun = ref.runId;
        try { sessionStorage.setItem(runKey, lastRun); } catch { /* Server session still holds the run. */ }
        if (m.d.open) { prompt(); m.notice.textContent = `Sent to Cursor (${ref.status}). You can close this window and check back in this tab.`; }
      });
      m.body.append(node('section', 'capture-box', node('span', 'eyebrow', 'Cursor agent'),
        hint(`Sends only the text above to ${config.cursorAgentId} in plan mode. Review its reply before saving anything to the account.`),
        node('div', 'capture-actions', toCursor, lastRun ? btn('Check latest reply', checkRun) : null)));
    } else {
      m.body.append(action('Connect a Cursor agent', () => settings('cursor', prompt)));
    }
    m.footer.append(btn('Review update', () => {
      const text = typed.trim();
      if (!text) throw new Error('Write an update first.');
      return review({ type: 'prompt', title: [...text.split('\n')[0]].slice(0, 80).join(''), text: typed });
    }, true));
    text.focus();
  }

  function upload() {
    m.title('Upload a source');
    const file = input('file'); file.accept = '.txt,.md,.htm,.html,.eml';
    const fileHint = hint(pickedFile ? `Selected: ${pickedFile.name}` : 'Up to 1 MiB per file. The original attachment is not retained.');
    file.addEventListener('change', () => {
      pickedFile = file.files[0] || null;
      fileHint.textContent = pickedFile ? `Selected: ${pickedFile.name}` : 'No file selected.';
    });
    m.show(node('div', 'capture-box', node('span', 'eyebrow', 'File import'),
      hint('Upload meeting notes (.txt or .md), an exported SharePoint HTML baseline, or an email (.eml). Only readable text is imported.'),
      field('Source file', file), fileHint));
    m.footer.append(btn('Preview source', async () => {
      if (!pickedFile) throw new Error('Choose a file first.');
      if (pickedFile.size > 1048576) throw new Error('Choose a file of 1 MiB or less.');
      const source = await api('/api/preview-file', null, { method: 'POST', headers: {
        'X-Account-Atlas': '1', 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(pickedFile.name),
      }, body: pickedFile });
      await review(source);
    }, true));
  }
  function email() {
    m.title('Import email');
    const term = input('search', account.name, 120), results = node('div', 'mail-results');
    m.show(hint('Search your Outlook Inbox for this account, then select a message to review. Only saved messages enter the dashboard.'),
      node('div', 'capture-actions', action('Upload an .eml instead', upload)));
    if (!config.microsoftConnected) {
      m.body.append(node('div', 'capture-box', hint('Outlook is not connected. You can also use an exported email without signing in.'),
        action('Connect Outlook', () => settings('mail', email))));
      return;
    }
    m.body.append(field('Account name, domain or address', term),
      btn('Search Inbox', async () => {
        results.replaceChildren();
        const response = await api(`${base}/mail/search`, { term: term.value });
        const list = node('div', 'mail-list');
        for (const msg of response.messages) list.append(btn(`${msg.date.slice(0, 10)} · ${msg.title || 'Untitled email'}`, async () => {
          const source = await api(`${base}/mail/read`, { id: msg.id });
          await review(source);
        }));
        results.append(hint(response.messages.length ? `${response.messages.length} matching messages${response.truncated ? ' · refine the search for more' : ''}.` : 'No messages matched this search.'), list);
      }, true), results);
  }
  m.run(async () => { config = await api('/api/settings'); if (m.d.open) start(); });
}
