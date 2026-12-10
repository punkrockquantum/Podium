# Account Desk integration contract

Create one `createIntegrations({ env = process.env, fetchImpl = fetch } = {})` per local server. Nothing runs on construction or settings reads. The module does not log, write files, schedule jobs or persist provider data. Each method below takes one object unless shown otherwise. Async methods reject with a sanitized `IntegrationError` (`status`, `code`, `message`); return those fields, never a stack or upstream response.

| Method | Result |
| --- | --- |
| `getSettings()` | `{ cursorAgentId, cursorKeySet, microsoftClientId, microsoftTenant, microsoftConnected }` (sync) |
| `updateSettings({ cursorAgentId?, cursorApiKey?, microsoftClientId?, microsoftTenant? })` | Same as `getSettings()` (sync). Omit to keep, empty string to clear. The secret is write-only. Changing provider settings invalidates that provider’s handles/session. |
| `sendFollowUp({ accountId, prompt })` | `{ runId, status }`. Sends exactly that prompt to the configured existing agent. **Explicit send only**; no automatic retries (a lost response may mean it was sent). |
| `getFollowUp({ accountId, runId })` | `{ runId, status, reply, truncated }`. `reply` is plain text from this finished run only, or `null`. Only the last 128 locally submitted runs are eligible, scoped to their account and current settings. |
| `startMicrosoftSignIn()` | `{ userCode, verificationUri, expiresAt, retryAfterMs }`. Display the short user code and link only during sign-in. `expiresAt` is epoch milliseconds. Replaces any prior session. |
| `pollMicrosoftSignIn()` | `{ status: "pending", retryAfterMs }` or `{ status: "connected" }`. Poll only for a user-started sign-in; wait at least the indicated interval. Denial/expiry rejects and ends the flow. |
| `disconnectMicrosoft()` | Safe settings (sync). Drops local tokens, pending sign-in and selections; does not revoke Entra consent. |
| `searchInbox({ accountId, term })` | `{ messages: [{ id, title, date }], truncated }`. User-initiated Inbox search only. Supply the selected account's literal name/domain/address (2–120 chars); no KQL or wildcards. Up to three pages / 30 messages. `truncated` means there may be more; refine the term. |
| `readInboxMessage({ accountId, id })` | `{ id, title, date, text, truncated }`. Only IDs in the latest search for that account (10 minutes, up to 32 account searches) may be read. Text only; no attachments or write APIs. |

`accountId` is the dashboard's stable local account ID, supplied by the backend from the selected account. Settings defaults use `env.CURSOR_AGENT_ID`, `env.CURSOR_API_KEY`, `env.MS_CLIENT_ID`, `env.MS_TENANT_ID`; no agent, app registration or tenant is built in. Microsoft sign-in requires the user's own Entra app registration with public-client flows enabled and delegated `Mail.Read`. No client secret, refresh token or `offline_access` is requested. Cursor run replies and message bodies are limited to 32,000 characters; `truncated` reports clipping. Dates from Graph are `receivedDateTime` strings, and IDs are immutable within the same mailbox.

Use the methods behind the dashboard's same-origin, loopback-only boundary. Use `Cache-Control: no-store`; keep secrets, codes, prompts and mail out of URLs/logs/storage. Display returned strings as text. No action forwards mail to Cursor or saves it; any import or send is a separate user action. The existing Cursor agent has its own prior context: a run-scoped result is not an isolated new conversation.

**Provider references:** [Cursor v1 follow-up and get-a-run](https://cursor.com/docs/cloud-agent/api/endpoints) (`POST /v1/agents/{id}/runs`, `GET /v1/agents/{id}/runs/{runId}`); [Entra device authorization](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code); Graph [message search](https://learn.microsoft.com/en-us/graph/search-query-parameter#use-search-on-message-collections), [folder-scoped list](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0), [get selected message as text](https://learn.microsoft.com/en-us/graph/api/message-get?view=graph-rest-1.0), [immutable IDs](https://learn.microsoft.com/en-us/graph/outlook-immutable-id).
