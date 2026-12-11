import { openCapture, openNewAccount, openSettings } from './capture.js';

// The API reports sparse, absolute observations. An absent key says nothing
// about that metric; it must not clear, increment or zero a previous reading.
const GROUPS = [
  { id: 'power', name: 'Power & space', icon: 'power', metrics: ['mw', 'sites'], link: 'Power & space history' },
  { id: 'connectivity', name: 'Connectivity', icon: 'network', metrics: ['peering', 'contracted', 'active', 'fabric', 'mcp'], link: 'Connectivity history' },
  { id: 'commercial', name: 'Joint GTM / press', icon: 'broadcast', metrics: ['gtm', 'press'], link: 'GTM & press history' },
];
const METRICS = {
  mw: { name: 'Power capacity', short: 'Power capacity', unit: 'MW', axis: 'MW' },
  sites: { name: 'Site count', short: 'Sites', unit: 'sites', one: 'site', axis: 'Sites' },
  peering: { name: 'Peering locations', short: 'Peering locations', unit: 'locations', one: 'location', axis: 'Locations' },
  contracted: { name: 'Contracted cross connects', short: 'Contracted cross connects', unit: 'cross connects', one: 'cross connect', axis: 'Cross connects' },
  active: { name: 'Active cross connects', short: 'Active cross connects', unit: 'cross connects', one: 'cross connect', axis: 'Cross connects' },
  fabric: { name: 'Service Fabric', stage: true }, mcp: { name: 'Service Fabric MCP', stage: true },
  gtm: { name: 'Joint GTM', stage: true }, press: { name: 'Press release', stage: true },
};
const STAGES = ['Planned', 'In progress', 'Live'];
const RANGES = [['90', '90D'], ['180', '180D'], ['all', 'All time']];
const SOURCES = { note: 'Meeting note', email: 'Email', prompt: 'Prompt', baseline: 'Baseline' };
const DAY = 86400000;
const PATHS = {
  power: ['M13 2 4 14h7l-1 8 10-13h-7z'],
  network: ['M6 12h5m2-1 4-5m-4 7 4 5', 'M2.5 9.5h5v5h-5zM16.5 2.5h5v5h-5zM16.5 16.5h5v5h-5z'],
  broadcast: ['m3 10 5-.5L19 5v14L8 14.5 3 14zm4.5 5L9 21h3l-1.6-5.8M22 10v4'],
  overview: ['M3.5 3.5h7v7h-7zM14 3.5h6.5v7H14zM3.5 14h7v6.5h-7zM14 14h6.5v6.5H14z'],
  records: ['M6 3.5h12v17H6zM9 8h6m-6 4h6m-6 4h4'],
  calendar: ['M4 5.5h16v15H4zM8 3v5m8-5v5M4 10.5h16'],
  account: ['M4 21V7l10-4v18M14 10h6v11M2 21h20M7 9h1m2-1h1m-4 5h1m2-1h1'],
  settings: ['M4 7h8m5 0h3M4 17h3m5 0h8M12 4.5h5v5h-5zM7 14.5h5v5H7z'],
  plus: ['M12 5v14m-7-7h14'], down: ['m6 9 6 6 6-6'], arrow: ['M4 12h15m-5-5 5 5-5 5'],
  back: ['M20 12H5m5-5-5 5 5 5'], close: ['m6 6 12 12M18 6 6 18'],
  prompt: ['M3 4h18v13H9l-5 4v-4H3zM7 9h10m-10 4h6'],
  upload: ['M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5'],
  email: ['M3 5.5h18v13H3zm0 1 9 7 9-7'], trend: ['M3 19V5m0 14h18M6 15l4-5 4 2 6-7'],
};

const app = document.querySelector('#app');
const headerControls = document.querySelector('#account-controls');
const detail = document.querySelector('#atlas-detail');
const detailContent = document.querySelector('#detail-content');
const live = document.querySelector('#live-status');
const preferences = new Map(); // Only view choices, never evidence or credentials.
const state = {
  account: null, accounts: [], events: [], histories: {}, view: 'overview',
  filter: { query: '', type: '', metric: '', limit: 25 }, request: null, dialogs: [],
};
const chartDrawers = new WeakMap();
const chartObserver = new ResizeObserver(entries => {
  for (const { target, contentRect } of entries) chartDrawers.get(target)?.(contentRect.width);
});

function el(tag, className = '', ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children.flat()) if (child != null) node.append(child);
  return node;
}
function svg(tag, attrs, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}
function icon(key) {
  return svg('svg', { viewBox: '0 0 24 24', class: 'atlas-icon', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.65, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true, focusable: false },
  ...PATHS[key].map(d => svg('path', { d })));
}
function button(className, label, action, ...children) {
  const node = el('button', className, ...children);
  node.type = 'button';
  if (label) { node.setAttribute('aria-label', label); node.title = label; }
  node.addEventListener('click', action);
  return node;
}
function selectControl(label, items, selected, change, decoration) {
  const control = el('select');
  control.setAttribute('aria-label', label);
  for (const [value, name] of items) control.add(new Option(name, String(value)));
  control.value = String(selected);
  control.addEventListener('change', () => change(control.value));
  return el('span', 'select-wrap', decoration ? icon(decoration) : null, control, icon('down'));
}
function dateMs(iso) { return Date.parse(`${iso}T00:00:00Z`); }
const dateFormat = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
function formatDate(date) { return dateFormat.format(dateMs(date)); }
function time(date) {
  const node = el('time', 'timeline-time', formatDate(date));
  node.dateTime = date;
  return node;
}
const decimal = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 17 });
function numberLabel(value) {
  return value !== 0 && Math.abs(value) < 1e-6 ? value.toExponential() : decimal.format(value);
}
function quantity(key, number) {
  const metric = METRICS[key];
  return `${numberLabel(number)} ${Math.abs(number) === 1 && metric.one ? metric.one : metric.unit}`;
}
function fact(key, value) { return value == null ? 'Unknown' : METRICS[key].stage ? value : quantity(key, value); }
function sourceName(type) { return Object.hasOwn(SOURCES, type) ? SOURCES[type] : String(type || 'Source'); }
function groupFor(key) { return GROUPS.find(group => group.metrics.includes(key)); }
function groupPref(key) { return prefs().groups[groupFor(key).id]; }
const prefStorageKey = id => `account-atlas:view:1:${id}`;
function prefs() {
  const id = String(state.account.id);
  if (!preferences.has(id)) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(prefStorageKey(id))); } catch { /* Storage is optional. */ }
    const groups = Object.fromEntries(GROUPS.map(g => {
      const old = saved?.groups?.[g.id];
      const visible = g.metrics.filter(k => Array.isArray(old?.visible) && old.visible.includes(k));
      return [g.id, {
        key: g.metrics.includes(old?.key) ? old.key : g.metrics.find(k => state.histories[k].length) || g.metrics[0],
        range: RANGES.some(([r]) => r === old?.range) ? old.range : 'all',
        visible: visible.length ? visible : [...g.metrics],
      }];
    }));
    preferences.set(id, { groups, key: validKey(saved?.key) ? saved.key :
      Object.values(groups).map(g => g.key).find(k => state.histories[k].length) || 'mw' });
  }
  return preferences.get(id);
}
function savePrefs() {
  try { localStorage.setItem(prefStorageKey(state.account.id), JSON.stringify(prefs())); } catch { /* Still kept for this session. */ }
}
function indexEvents(events) {
  const histories = Object.fromEntries(Object.keys(METRICS).map(k => [k, []]));
  const ordered = [...events].sort((a, b) => a.date.localeCompare(b.date) ||
    String(a.id).localeCompare(String(b.id), 'en', { numeric: true }));
  for (const event of ordered) {
    for (const [key, metric] of Object.entries(METRICS)) {
      const value = event.facts?.[key];
      if (metric.stage ? STAGES.includes(value) : Number.isFinite(value) && value >= 0) {
        histories[key].push({ value, date: event.date, event });
      }
    }
  }
  return { ordered, histories };
}
// Both sources and their per-metric histories arrive in ascending (date, id)
// order, so this also puts the latest same-day correction first.
function newestFirst(items) { return [...items].reverse(); }
function validKey(key) { return typeof key === 'string' && Object.hasOwn(METRICS, key); }
function latest(key) { return state.histories[key].at(-1)?.value; }
function periodRows(key, range) {
  const rows = state.histories[key];
  if (range === 'all' || !rows.length) return rows;
  const cutoff = dateMs(state.events.at(-1).date) - (Number(range) - 1) * DAY;
  return rows.filter(row => dateMs(row.date) >= cutoff);
}
function stagePill(value) {
  return el('span', `stage-pill ${(value ?? 'unknown').toLowerCase().replaceAll(' ', '-')}`, value ?? 'Unknown');
}
function emptyNote(text) { return el('p', 'empty-note', text); }
function clearCharts(node) {
  node.querySelectorAll('.chart-wrap').forEach(chart => chartObserver.unobserve(chart));
}
function replace(node, ...children) {
  clearCharts(node);
  node.replaceChildren(...children);
}
function sectionHead(number, title, note) {
  return el('div', 'section-head', el('div', '', el('span', 'eyebrow', number),
    el('h2', 'section-title', title)), note ? el('span', 'section-note', note) : null);
}
function statePanel(title, description, ...actions) {
  return el('section', 'state-panel', el('h1', '', title), description ? el('p', '', description) : null, ...actions);
}

async function getJSON(path, signal) {
  const response = await fetch(path, { headers: { Accept: 'application/json' }, cache: 'no-store', signal });
  if (!response.ok) throw new Error('Request failed');
  return response.json();
}
async function load(preferredId, { focusPicker = false } = {}) {
  state.request?.abort();
  const request = new AbortController();
  state.request = request;
  const prevId = state.account?.id;
  closeCaptureMenu();
  if (detail.open) detail.close();
  replace(app, statePanel('Loading workspace…'));
  app.setAttribute('aria-busy', 'true');
  try {
    const { accounts } = await getJSON('/api/accounts', request.signal);
    if (request.signal.aborted) return;
    state.accounts = accounts;
    const selected = accounts.find(a => String(a.id) === String(preferredId ?? prevId)) || accounts[0];
    if (!selected) {
      state.account = null;
      renderHeader();
      replace(app, statePanel('Your account workspace', 'Create an account to start tracking delivery and its supporting evidence.',
        button('atlas-btn primary-btn', '', launchNew, icon('plus'), 'Create account')));
      return;
    }
    const account = await getJSON(`/api/accounts/${encodeURIComponent(selected.id)}`, request.signal);
    if (request.signal.aborted) return;
    const { ordered, histories } = indexEvents(account.events);
    if (String(prevId) !== String(account.id)) {
      state.view = 'overview';
      state.filter = { query: '', type: '', metric: '', limit: 25 };
    }
    Object.assign(state, { account, events: ordered, histories });
    const url = new URL(location.href);
    url.searchParams.set('account', account.id);
    history.replaceState(null, '', url);
    renderHeader();
    renderWorkspace();
    live.textContent = `${account.name} workspace loaded.`;
    if (focusPicker) headerControls.querySelector('select')?.focus();
  } catch (error) {
    if (request.signal.aborted) return;
    state.account = null;
    renderHeader();
    replace(app, statePanel('Workspace unavailable', 'Account data could not be loaded. Your saved records have not been changed.',
      button('atlas-btn primary-btn', '', () => load(preferredId), 'Try again')));
  } finally {
    if (state.request === request) app.removeAttribute('aria-busy');
  }
}
// Capture/settings own their dialogs; they refresh the workspace through this
// callback after successful writes. No shared global state or events required.
const onSaved = (id) => load(id ?? state.account?.id);
function launchNew() { openNewAccount({ onSaved }); }
function renderHeader() {
  const { accounts, account } = state;
  const picker = selectControl('Switch account', accounts.map(a => [a.id, a.name]), account?.id ?? '',
    id => load(id, { focusPicker: true }), 'account');
  picker.classList.add('account-picker');
  headerControls.replaceChildren(...(accounts.length ? [picker] : []),
    button('icon-btn', 'Create a new account', launchNew, icon('plus')),
    ...(account ? [button('icon-btn', 'Settings', () => openSettings({ account, onSaved }), icon('settings'))] : []));
}
function renderHero() {
  const { account, events } = state;
  const recent = events.at(-1), excerpt = recent?.text.replace(/\s+/g, ' ').trim() || '';
  const headline = recent ? button('hero-source', `Read latest source: ${recent.title}`, () => evidenceDetail(recent),
    `Latest · ${excerpt.length > 150 ? `${excerpt.slice(0, 149)}…` : excerpt}`) :
    'Add a dated update to see the latest account developments here.';
  const kicker = el('div', 'hero-kicker', 'Account intelligence',
    account.sample ? el('span', 'sample-badge', 'Sample account') : null);
  const hero = el('section', 'account-hero', el('div', 'hero-copy', kicker, el('h1', '', account.sample ? account.name.replace(/ \(sample\)$/, '') : account.name),
    el('p', 'hero-summary', headline),
    el('div', 'hero-meta', el('span', 'meta-pair', icon('calendar'),
      events.length ? `Latest evidence: ${formatDate(events.at(-1).date)}` : 'No dated evidence yet'),
    el('span', 'meta-pair', icon('records'), `${events.length} ${events.length === 1 ? 'record' : 'records'}`))),
  document.querySelector('#survey-plate').content.cloneNode(true), el('span', 'plate-label', 'FIG. 01  /  SURVEY PLATE'));
  return hero;
}

let menuState = null;
function closeCaptureMenu(restore = false) {
  if (!menuState) return;
  const { trigger, menu } = menuState;
  menu.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  if (restore) trigger.focus();
  menuState = null;
}
document.addEventListener('pointerdown', e => {
  if (menuState && !menuState.menu.parentElement.contains(e.target)) closeCaptureMenu();
});
document.addEventListener('focusin', e => {
  if (menuState && !menuState.menu.parentElement.contains(e.target)) closeCaptureMenu();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && menuState) { e.preventDefault(); closeCaptureMenu(true); }
});
function captureControl() {
  const menu = el('div', 'capture-menu');
  menu.id = 'capture-methods';
  menu.hidden = true;
  const trigger = button('atlas-btn primary-btn', '', () => {
    if (!menu.hidden) { closeCaptureMenu(true); return; }
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    menuState = { menu, trigger };
    menu.querySelector('button').focus();
  }, icon('plus'), 'Add update', icon('down'));
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', menu.id);
  for (const [mode, label] of [['prompt', 'Prompt update'], ['upload', 'Upload meeting notes'], ['email', 'Import email']]) {
    menu.append(button('menu-choice', '', () => {
      closeCaptureMenu(true);
      openCapture({ account: state.account, mode, onSaved });
    }, icon(mode), label));
  }
  return el('div', 'capture-controls', trigger, menu);
}
function renderWorkspace() {
  const nav = el('nav', 'view-nav');
  nav.setAttribute('aria-label', 'Account views');
  for (const [key, label, glyph] of [['overview', 'Overview', 'overview'], ['evidence', 'Evidence log', 'records']]) {
    const btn = button('view-link', '', () => setView(key), icon(glyph), label);
    btn.dataset.view = key;
    nav.append(btn);
  }
  const body = el('div', 'view-body');
  body.id = 'view-body';
  replace(app, renderHero(), el('div', 'workspace-bar', nav, captureControl()), body,
    el('footer', 'atlas-footer', el('span', '', 'Account Atlas  /  Delivery intelligence'),
      el('span', '', state.account.sample ? 'Sample workspace · Synthetic evidence' : 'Account workspace')));
  setView(state.view);
}
function setView(view, focus = false) {
  state.view = view;
  closeCaptureMenu();
  for (const link of app.querySelectorAll('.view-link')) {
    if (link.dataset.view === view) {
      link.setAttribute('aria-current', 'page');
      if (focus) link.focus();
    } else link.removeAttribute('aria-current');
  }
  replace(document.querySelector('#view-body'), view === 'evidence' ? evidenceLog() : overview());
}
function metricButton(key) {
  const metric = METRICS[key], value = latest(key);
  const title = `${metric.name}: ${fact(key, value)}. View history`;
  if (metric.stage) return button('stage-btn', title, () => metricDetail(key),
    el('span', 'stage-label', metric.name), stagePill(value));
  const number = el('span', 'metric-number', value == null ? '—' : numberLabel(value),
    key === 'mw' && value != null ? el('span', 'metric-unit', 'MW') : null);
  return button('metric-btn', title, () => metricDetail(key), number,
    el('span', 'metric-label', metric.short + (value == null ? ' · Unknown' : '')));
}
function componentCard(group) {
  const { visible } = prefs().groups[group.id];
  const numeric = visible.filter(k => !METRICS[k].stage);
  const stages = visible.filter(k => METRICS[k].stage);
  const customize = button('customize-btn', `Customize ${group.name} overview`, () => showDialog({ kind: 'configure', group }), icon('settings'));
  const card = el('article', 'component-card',
    el('div', 'component-head', el('span', `component-mark ${group.id}`, icon(group.icon)), el('h3', '', group.name), customize),
    numeric.length ? el('div', 'number-strip', numeric.map(metricButton)) : null,
    stages.length ? el('div', numeric.length ? 'stage-strip' : 'stage-list', stages.map(metricButton)) : null,
    el('div', 'card-foot', button('card-link', '', () => metricDetail(prefs().groups[group.id].key), group.link, icon('arrow'))));
  card.id = `card-${group.id}`;
  return card;
}
function drawHistory(panel) {
  replace(panel, el('div', 'panel-head', el('div', '', el('span', 'eyebrow', '02 / Trajectory'),
    el('h2', 'panel-title', 'Metric history'), el('p', 'panel-description', 'Reported snapshots over time.'))),
  historyControls(prefs().key, Object.keys(METRICS), () => drawHistory(panel), key => { prefs().key = key; }),
  ...historyChart(prefs().key),
  button('text-link inspect-history', '', () => metricDetail(prefs().key), 'Inspect supporting evidence', icon('arrow')));
}
function overview() {
  const historyPanel = el('section', 'panel overview-history');
  drawHistory(historyPanel);
  return el('div', '', sectionHead('01 / At a glance', 'Delivery overview', 'Latest reported values by workstream'),
    el('div', 'component-grid', GROUPS.map(componentCard)), el('div', 'analysis-grid', historyPanel, activityPanel()));
}
function historyControls(key, options, redraw, setKey) {
  const wrap = el('div', 'chart-tools');
  function refresh(selector) {
    const parent = wrap.closest('dialog') || wrap.parentElement;
    savePrefs();
    redraw();
    parent?.querySelector(selector)?.focus({ preventScroll: true });
  }
  const select = selectControl('History metric', options.map(k => [k, METRICS[k].name]), key, next => {
    groupPref(next).key = next;
    setKey(next);
    refresh('.chart-tools select');
  }, 'trend');
  const range = el('div', 'range-picker');
  range.setAttribute('role', 'group');
  range.setAttribute('aria-label', 'History range ending on the latest account evidence date');
  for (const [value, label] of RANGES) {
    const btn = button('range-btn', value === 'all' ? 'All time' : `Last ${value} days ending at latest evidence`, () => {
      groupPref(key).range = value;
      refresh(`.range-btn[data-range="${value}"]`);
    }, label);
    btn.setAttribute('aria-pressed', String(groupPref(key).range === value));
    btn.dataset.range = value;
    range.append(btn);
  }
  wrap.append(select, range);
  return wrap;
}
function changeSummary(key, rows) {
  if (rows.length === 1) return 'Only report in this range';
  const first = rows[0].value, last = rows.at(-1).value;
  if (METRICS[key].stage) return first === last ? 'Same stage as first report shown' : `${first} → ${last}`;
  if (first === last) return 'No change from first report shown';
  const difference = last - first;
  const delta = Number.isInteger(difference) ? difference : Number(difference.toPrecision(15));
  return `${delta > 0 ? '+' : '−'}${quantity(key, Math.abs(delta))} vs first report shown`;
}
function historyChart(key) {
  const rows = periodRows(key, groupPref(key).range);
  if (!rows.length) return [el('div', 'chart-empty',
    state.histories[key].length ? 'No reports for this metric in the selected range.' : `No evidence has reported ${METRICS[key].name.toLowerCase()} yet.`)];
  // The axis is calendar time. If several records share a date, plot the
  // closing reading; the drill-down still shows every same-day source.
  const days = [...new Map(rows.map(row => [row.date, row])).values()];
  const figure = el('figure', 'chart-wrap');
  chartDrawers.set(figure, width => {
    if (width > 0) figure.replaceChildren(chartSVG(key, days, Math.max(200, Math.round(width))));
  });
  chartObserver.observe(figure);
  const last = rows.at(-1);
  const dateLabel = groupPref(key).range === 'all' ? '' : ` Range ends ${formatDate(state.events.at(-1).date)}.`;
  return [el('div', 'chart-value-row', el('span', 'chart-value', fact(key, last.value)),
    el('span', 'chart-change', changeSummary(key, rows))), figure,
    el('p', 'chart-caption', `${rows.length} ${rows.length === 1 ? 'report' : 'reports'} · Latest reading ${formatDate(last.date)}.${dateLabel}`)];
}
function chartSVG(key, rows, width) {
  const metric = METRICS[key], stage = !!metric.stage;
  const value = row => stage ? STAGES.indexOf(row.value) : row.value;
  const height = width < 360 ? 138 : 156;
  const max = stage ? 2 : Math.max(...rows.map(value));
  const ceiling = max === 0 ? 1 : max;
  const axisNum = n => n >= 1e6 || (n > 0 && n < 0.001) ? n.toExponential(1) : decimal.format(Number(n.toPrecision(4)));
  const ticks = stage ? [0, 1, 2] : max === 0 || (key !== 'mw' && max === 1) ? [0, 1] :
    [...new Set([0, key === 'mw' ? max / 2 : Math.round(max / 2), max])];
  const axisLabel = n => stage ? STAGES[n] : axisNum(n);
  const left = Math.max(23, Math.max(...ticks.map(n => axisLabel(n).length)) * 6.6 + 8);
  const right = width - 9, top = 22, bottom = height - 23;
  const start = dateMs(rows[0].date), end = dateMs(rows.at(-1).date);
  const x = row => start === end ? (left + right) / 2 : left + (dateMs(row.date) - start) / (end - start) * (right - left);
  const y = row => bottom - value(row) / ceiling * (bottom - top);
  const graph = svg('svg', { class: 'chart-svg', viewBox: `0 0 ${width} ${height}`, role: 'img',
    'aria-label': `${metric.name}, reported snapshots from ${formatDate(rows[0].date)} to ${formatDate(rows.at(-1).date)}: ${fact(key, rows[0].value)} to ${fact(key, rows.at(-1).value)}. Inspect supporting evidence for each observation.` });
  const text = (v, px, py, anchor = 'start') => svg('text', { x: px, y: py, 'text-anchor': anchor }, String(v));
  graph.append(text(stage ? 'Stage' : metric.axis, 0, 10));
  for (const tick of ticks) {
    const ty = bottom - tick / ceiling * (bottom - top);
    graph.append(svg('line', { class: 'axis-rule', x1: left, x2: right, y1: ty, y2: ty }), text(axisLabel(tick), left - 6, ty + 4, 'end'));
  }
  const path = rows.map((row, i) => i ? `H${x(row)}V${y(row)}` : `M${x(row)},${y(row)}`).join('');
  if (rows.length > 1) graph.append(svg('path', { d: `${path}V${bottom}H${left}Z`, fill: '#eaf3ea', opacity: .8 }),
    svg('path', { d: path, class: 'chart-line', stroke: '#237967', 'stroke-width': 2.1, fill: 'none', 'stroke-linejoin': 'round' }));
  // Avoid unreadable stacks on dense histories. All observations still
  // contribute to the step path and remain available in the evidence list.
  let prevX = -Infinity;
  rows.forEach((row, i) => {
    if (x(row) - prevX < 8 && i !== rows.length - 1) return;
    prevX = x(row);
    graph.append(svg('circle', { class: 'chart-dot', cx: x(row), cy: y(row), r: 3.5, fill: '#fff', stroke: '#237967', 'stroke-width': 2 },
      svg('title', {}, `${formatDate(row.date)}: ${fact(key, row.value)}`)));
  });
  const last = rows.at(-1), lx = x(last), ly = y(last);
  const label = fact(key, last.value);
  const labelWidth = label.length * 6.7 + 12;
  if (labelWidth < right - left) {
    const bx = Math.min(right - labelWidth, Math.max(left, lx - labelWidth / 2));
    const by = ly < top + 20 ? ly + 8 : ly - 25;
    graph.append(svg('rect', { x: bx, y: by, width: labelWidth, height: 18, rx: 4, fill: '#eaf3eb', stroke: '#c4dacb' }),
      text(label, bx + labelWidth / 2, by + 12.6, 'middle'));
  }
  if (start === end) graph.append(text(formatDate(rows[0].date), x(rows[0]), height - 4, 'middle'));
  else {
    graph.append(text(formatDate(rows[0].date), left, height - 4));
    if (width >= 420 && rows.length > 2) {
      const mid = new Date((start + end) / 2).toISOString().slice(0, 10);
      graph.append(text(formatDate(mid), (left + right) / 2, height - 4, 'middle'));
    }
    graph.append(text(formatDate(rows.at(-1).date), right, height - 4, 'end'));
  }
  return graph;
}

function tags(event, key) {
  const nodes = [el('span', 'tag', sourceName(event.type))];
  const keys = key ? [key] : Object.keys(event.facts || {}).filter(validKey);
  for (const k of keys) nodes.push(el('span', 'tag', `${METRICS[k].name}: ${fact(k, event.facts[k])}`));
  return el('div', 'evidence-tags', nodes);
}
function activityPanel() {
  const head = el('div', 'panel-head', el('div', '', el('span', 'eyebrow', '03 / Source trail'),
    el('h2', 'panel-title', 'Recent activity')),
  button('text-link', 'View all activity in the evidence log', () => setView('evidence', true), 'View all', icon('arrow')));
  const records = newestFirst(state.events).slice(0, 4);
  return el('section', 'panel', head, records.length ? el('ol', 'timeline', records.map(event =>
    el('li', 'timeline-item', el('span', 'timeline-dot'), time(event.date),
      button('timeline-title', '', () => evidenceDetail(event), event.title), el('div', 'evidence-tags', el('span', 'tag', sourceName(event.type)))))) :
    emptyNote('No activity yet. Add an update to start the account’s evidence trail.'));
}
function recordRow(event, key) {
  const excerpt = event.text.length > 170 ? `${event.text.slice(0, 169)}…` : event.text;
  return el('li', 'record-row', time(event.date), el('div', '',
    button('record-title', '', () => evidenceDetail(event), event.title),
    key ? null : el('p', 'record-excerpt', excerpt), tags(event, key)));
}
function evidenceLog() {
  const f = state.filter, container = el('div', '');
  const input = el('input', 'atlas-input evidence-search');
  input.type = 'search';
  input.placeholder = 'Search titles or source text…';
  input.setAttribute('aria-label', 'Search evidence');
  input.value = f.query;
  const types = [...new Set(state.events.map(event => event.type))].sort();
  const results = el('div', '');
  const summary = el('p', 'result-count');
  summary.setAttribute('aria-live', 'polite');
  function draw(restoreLimit = false) {
    const search = f.query.trim().toLowerCase();
    const filtered = newestFirst(state.events.filter(event => (!f.type || event.type === f.type) &&
      (!f.metric || Object.hasOwn(event.facts || {}, f.metric)) &&
      (!search || event.title.toLowerCase().includes(search) || event.text.toLowerCase().includes(search))));
    const shown = filtered.slice(0, f.limit);
    summary.textContent = `${filtered.length} ${filtered.length === 1 ? 'record' : 'records'}${shown.length < filtered.length ? ` · Showing ${shown.length}` : ''}`;
    results.replaceChildren(shown.length ? el('ol', 'record-list', shown.map(event => recordRow(event))) :
      emptyNote(state.events.length ? 'No matching records. Try another search or filter.' : 'No evidence yet. Add an update to create the first record.'));
    if (shown.length < filtered.length) results.append(button('atlas-btn', '', () => { f.limit += 25; draw(true); }, 'Show more records'));
    if (restoreLimit) results.querySelectorAll('.record-title')[f.limit - 25]?.focus();
  }
  function change(field, value) { f[field] = value; f.limit = 25; draw(); }
  input.addEventListener('input', () => change('query', input.value));
  const filters = el('div', 'evidence-filters', input,
    selectControl('Filter by source type', [['', 'All source types'], ...types.map(t => [t, sourceName(t)])], f.type, v => change('type', v)),
    selectControl('Filter by metric', [['', 'All metrics'], ...Object.keys(METRICS).map(k => [k, METRICS[k].name])], f.metric, v => change('metric', v)));
  container.append(sectionHead('Source archive', 'Evidence log', 'Newest records first'),
    el('section', 'panel', filters, summary, results));
  draw();
  return container;
}

function metricDetail(key) { showDialog({ kind: 'metric', key }); }
function evidenceDetail(event) { showDialog({ kind: 'evidence', event }); }
function showDialog(page) {
  if (!detail.open) state.dialogs = [];
  else state.dialogs.at(-1).focusLabel = document.activeElement?.textContent;
  state.dialogs.push(page);
  drawDialog(true);
  if (!detail.open) detail.showModal();
  detailContent.querySelector('#detail-title').focus({ preventScroll: true });
}
detail.addEventListener('close', () => {
  // The range is shared by charts in a workstream; keep the overview in sync
  // when a detail dialog changed it, without losing the user's return focus.
  const panel = app.querySelector('.overview-history');
  if (panel && state.dialogs.some(page => page.kind === 'metric')) {
    const restore = document.activeElement?.classList.contains('inspect-history');
    drawHistory(panel);
    if (restore) panel.querySelector('.inspect-history').focus({ preventScroll: true });
  }
  state.dialogs = [];
  replace(detailContent);
});
detail.addEventListener('click', e => {
  const rect = detail.getBoundingClientRect();
  if (e.target === detail && (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)) detail.close();
});
function configureGroup(group, body) {
  const config = prefs().groups[group.id];
  const checks = group.metrics.map(key => {
    const input = el('input');
    input.type = 'checkbox';
    input.value = key;
    input.checked = config.visible.includes(key);
    return el('label', 'metric-choice', input, METRICS[key].name);
  });
  const options = el('fieldset', 'metric-choices', el('legend', '', 'Visible metrics'), ...checks);
  const feedback = el('p', 'panel-description');
  feedback.setAttribute('role', 'status');
  body.append(el('span', 'eyebrow', 'Customize overview'), el('h2', 'detail-title', group.name),
    el('p', 'panel-description', 'Choose what appears on this account’s overview. All metrics remain available in history.'),
    options, feedback, button('atlas-btn primary-btn', '', () => {
      const visible = [...options.querySelectorAll(':checked')].map(input => input.value);
      if (!visible.length) {
        feedback.textContent = 'Select at least one metric.';
        options.querySelector('input').focus();
        return;
      }
      config.visible = visible;
      savePrefs();
      const next = componentCard(group);
      document.getElementById(`card-${group.id}`).replaceWith(next);
      detail.close();
      next.querySelector('.customize-btn').focus();
      live.textContent = `${group.name} overview updated.`;
    }, 'Apply to overview'));
}
function drawDialog(scroll = false) {
  const page = state.dialogs.at(-1);
  if (!page) return;
  const bar = el('div', 'detail-bar', state.dialogs.length > 1 ?
    button('text-link', '', () => {
      state.dialogs.pop();
      drawDialog(true);
      const text = state.dialogs.at(-1).focusLabel;
      const previous = [...detailContent.querySelectorAll('button')].find(btn => btn.textContent === text);
      (previous || detailContent.querySelector('#detail-title')).focus();
    }, icon('back'), 'Back') : el('span', 'mini-label', state.account.name),
  button('icon-btn', 'Close detail', () => detail.close(), icon('close')));
  const body = el('div', 'detail-main');
  if (page.kind === 'configure') configureGroup(page.group, body);
  else if (page.kind === 'metric') {
    const { key } = page, group = groupFor(key);
    const rows = periodRows(key, groupPref(key).range);
    body.append(el('div', 'detail-heading', el('span', `detail-mark ${group.id}`, icon(group.icon)), el('div', '',
      el('span', 'eyebrow', `${group.name} / History`), el('h2', 'detail-title', METRICS[key].name))),
    historyControls(key, group.metrics, drawDialog, next => { page.key = next; }),
    ...historyChart(key), el('h3', 'detail-subhead', 'Supporting evidence'),
    rows.length ? el('ol', 'record-list', newestFirst(rows).map(row => recordRow(row.event, key))) :
      emptyNote('No source records for this metric in the selected range.'));
  } else {
    const { event } = page;
    const keys = Object.keys(event.facts || {}).filter(validKey);
    body.append(el('span', 'eyebrow', 'Source record'), el('h2', 'detail-title', event.title),
      el('div', 'evidence-tags', time(event.date), el('span', 'tag', sourceName(event.type))),
      el('div', 'detail-block', el('span', 'mini-label', 'Source text'), el('p', 'evidence-text', event.text)),
      el('h3', 'detail-subhead', 'Reported metrics'),
      keys.length ? el('dl', 'fact-table', keys.map(key => el('div', 'fact-row',
        el('dt', '', button('text-link', `View ${METRICS[key].name} history`, () => metricDetail(key), METRICS[key].name, icon('arrow'))),
        el('dd', '', METRICS[key].stage ? stagePill(event.facts[key]) : fact(key, event.facts[key]))))) :
        emptyNote('This record contains context only. No metric snapshot was reported.'));
  }
  const title = body.querySelector('.detail-title');
  title.id = 'detail-title';
  title.tabIndex = -1;
  replace(detailContent, bar, body);
  if (scroll) detail.scrollTop = 0;
}

load(new URL(location.href).searchParams.get('account'));
