import { action, api, field, hint, input, modal, node } from './forms.js';

export function openSettings({ section = 'cursor' } = {}) {
  const m = modal('Connections', 'Workspace settings');
  let config;
  const tabs = [['cursor', 'Cursor agent'], ['ai', 'Suggestion API'], ['mail', 'Outlook']];
  const status = text => node('div', 'connection-state', text);
  const save = (label, fn, primary = true) => action(label, () => m.run(fn), primary);

  function draw() {
    const nav = node('nav', 'connection-tabs');
    nav.setAttribute('aria-label', 'Connection providers');
    for (const [id, label] of tabs) {
      const b = action(label, () => { section = id; draw(); });
      if (id === section) b.setAttribute('aria-current', 'page');
      nav.append(b);
    }
    m.show(nav);
    if (section === 'cursor') {
      const target = input('text', config.cursorAgentId, 512), key = input('password', '', 4096);
      target.placeholder = 'bc-… or the agent URL';
      key.placeholder = config.cursorKeySet ? 'Saved • leave blank to keep' : 'Enter a Cursor Cloud Agents API key';
      m.body.append(status(config.cursorKeySet && config.cursorAgentId ? 'Configured for follow-ups' : 'Not configured'),
        hint('Quick prompts can send your typed request to an existing Cursor agent. Use this conversation’s agent URL or ID to continue here.'),
        field('Existing agent ID or URL', target), field('Cursor API key', key, 'Keys stay in server memory and are never shown again.'));
      m.footer.append(save('Save Cursor settings', async () => {
        const value = target.value.trim();
        const agent = /^https:\/\/cursor\.com\/agents\/([A-Za-z0-9_-]+)\/?(?:[?#].*)?$/.exec(value)?.[1] ?? value;
        config = await api('/api/settings', { cursorAgentId: agent, ...(key.value ? { cursorApiKey: key.value.trim() } : {}) });
        draw(); m.notice.textContent = 'Cursor settings saved for this server session.';
      }));
      if (config.cursorKeySet) m.footer.prepend(save('Remove key', async () => {
        config = await api('/api/settings', { cursorApiKey: '' }); draw();
      }, false));
    } else if (section === 'ai') {
      const model = input('text', config.ai.model, 160), key = input('password', '', 4096);
      key.placeholder = config.ai.keySet ? 'Saved • leave blank to keep' : 'Enter your provider API key';
      m.body.append(status(config.ai.keySet ? 'API key configured' : 'Local suggestions available • no key needed'),
        hint('Optional: get suggested metrics from your model. Only the source you choose is sent, and you review every value before saving.'),
        field('Provider endpoint', node('code', 'endpoint', config.ai.endpoint), 'Set ACCOUNT_AI_ENDPOINT on the server to use a different OpenAI-compatible API.'),
        field('Model ID', model), field('Provider API key', key, 'Session only. A suggested value is never saved automatically.'));
      m.footer.append(save('Save API settings', async () => {
        config = await api('/api/settings/ai', { model: model.value.trim(), ...(key.value ? { key: key.value.trim() } : {}) });
        draw(); m.notice.textContent = 'Suggestion API settings saved for this server session.';
      }));
      if (config.ai.keySet) m.footer.prepend(save('Remove key', async () => { config = await api('/api/settings/ai', { key: '' }); draw(); }, false));
    } else {
      const client = input('text', config.microsoftClientId, 36), tenant = input('text', config.microsoftTenant || 'organizations', 253);
      m.body.append(status(config.microsoftConnected ? 'Signed in • read-only Inbox access' : 'Inbox not connected'),
        hint('Use your organisation’s Microsoft Entra public-client app with delegated Mail.Read. Search runs only when you request it.'),
        field('Application (client) ID', client), field('Tenant ID or domain', tenant));
      const patch = () => api('/api/settings', { microsoftClientId: client.value.trim(), microsoftTenant: tenant.value.trim() });
      m.footer.append(save('Save settings', async () => { config = await patch(); draw(); m.notice.textContent = 'Outlook settings saved.'; }, false));
      if (config.microsoftConnected) m.footer.append(save('Disconnect Outlook', async () => {
        config = await api('/api/microsoft/disconnect', {}); draw();
      }));
      else m.footer.append(save('Sign in to Outlook', async () => {
        config = await patch();
        const flow = await api('/api/microsoft/start', {});
        const link = node('a', 'atlas-btn primary-btn', 'Open Microsoft sign-in ↗');
        link.href = flow.verificationUri; link.target = '_blank'; link.rel = 'noopener noreferrer';
        m.show(hint('In the Microsoft window, enter this code and choose the mailbox you want to search. Return here when you have finished.'),
          node('code', 'device-code', flow.userCode), link);
        m.footer.append(save('Check sign-in', async () => {
          const result = await api('/api/microsoft/poll', {});
          if (result.status === 'connected') {
            config = await api('/api/settings'); draw(); m.notice.textContent = 'Inbox connected.';
          } else m.notice.textContent = `Waiting for Microsoft. Check again in ${Math.max(1, Math.ceil(result.retryAfterMs / 1000))} seconds.`;
        }));
        m.footer.prepend(action('Back', draw));
      }));
    }
  }
  m.run(async () => { config = await api('/api/settings'); draw(); });
  return m.d;
}
