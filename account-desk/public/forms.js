export function node(tag, className = '', ...children) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  for (const child of children.flat()) if (child != null) element.append(child);
  return element;
}
export function action(label, handler, primary = false) {
  const button = node('button', `atlas-btn${primary ? ' primary-btn' : ''}`, label);
  button.type = 'button';
  button.addEventListener('click', handler);
  return button;
}
export function field(label, control, hint) {
  return node('label', 'capture-field', node('span', '', label), control, hint ? node('small', '', hint) : null);
}
export function input(type, value = '', maxLength) {
  const c = node('input');
  c.type = type; c.value = value;
  c.autocomplete = 'off';
  if (maxLength) c.maxLength = maxLength;
  return c;
}
export async function api(endpoint, data, options) {
  const res = await fetch(endpoint, options || (data === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Account-Atlas': '1' }, body: JSON.stringify(data),
  }));
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || 'Request failed. Please try again.');
  return result;
}
export const hint = text => node('p', 'capture-hint', text);
export function modal(title, context) {
  const d = node('dialog', 'capture-dialog');
  const h = node('h2', '', title);
  h.id = `modal-${crypto.randomUUID()}`;
  d.setAttribute('aria-labelledby', h.id);
  const close = action('Close', () => d.close());
  const head = node('header', 'capture-heading', node('div', '', node('span', 'eyebrow', context), h), close);
  const body = node('div', 'capture-body'), footer = node('footer', 'capture-footer');
  const notice = node('p', 'capture-notice');
  notice.setAttribute('role', 'status');
  d.append(head, body, notice, footer);
  document.body.append(d);
  d.addEventListener('close', () => d.remove(), { once: true });
  d.showModal();
  let busy = false;
  return {
    d, body, footer, notice, close: () => d.close(),
    title(t) { h.textContent = t; },
    show(...children) { body.replaceChildren(...children.filter(c => c != null)); notice.textContent = ''; footer.replaceChildren(); },
    async run(fn) {
      if (busy || !d.open) return;
      busy = true;
      const controls = [...d.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')].filter(c => c !== close);
      controls.forEach(c => { c.disabled = true; });
      body.setAttribute('aria-busy', 'true');
      notice.textContent = 'Working…';
      try {
        await fn();
        if (notice.textContent === 'Working…') notice.textContent = '';
      } catch (e) { notice.textContent = e.message || 'Request failed.'; }
      finally {
        controls.forEach(c => { c.disabled = false; });
        body.removeAttribute('aria-busy');
        busy = false;
      }
    },
  };
}
export function localDay() {
  const date = new Date();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
