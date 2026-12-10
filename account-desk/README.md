# Account Atlas

A single-user dashboard for account delivery. Click any number or milestone to see how it changed and which source reported it. The initial account is a labelled, fictional example; new accounts start with no observations.

## Run locally

With **Node.js 22.23+** installed, run from the repository root:

```sh
cd account-desk
npm ci
npm start
```

Open [Account Atlas on this computer](http://127.0.0.1:4317/). It works without a mailbox or API key. The server listens only on loopback; it is separate from the Podium game and its deployments. This is not a shared, authenticated web service.

## Build your account history

1. Use **+** beside the account picker to create an account.
2. Select **Add update → Upload meeting notes** for UTF-8 `.txt`, `.md`, `.html` / `.htm`, or MIME `.eml` files. For a SharePoint baseline, download the **actual HTML file** from the signed-in document library and upload it. An exported HTML page is read as evidence, not executed or reproduced as a template. If the page builds its content with JavaScript, copy the visible text into a note instead. Max 1 MiB per file, 128 KiB of extracted text.
3. Use **Prompt update** to type an observation. For example, `We now have 3 sites and 12.5 MW.` The local parser suggests only unambiguous declarations; you can fill in other supported values yourself.
4. Review the source, title, **observation date**, and **absolute** totals or stages. Save only what the source supports. Blank fields leave previous metrics unchanged. A source can be saved solely as context.
5. Click a metric, switch the history range, or search the evidence log. The latest dated report for **each metric** wins; on the same date, the later saved report wins. Backdated reports fill in earlier history. To correct a number, add a dated correction note; the original evidence remains visible.

Measures: sites, capacity (MW), peering locations, contracted and active cross connects, plus the stages of Service Fabric, Service Fabric MCP, joint GTM and press release. The dashboard does not mix these units into a single score.

## Optional connections

Open **Settings** (top right). Settings entered in the UI last until the server restarts. Keys and mailbox tokens stay in server memory; API responses expose configured/not-configured flags, not key values.

- **Cursor agent:** paste the URL or ID of the **existing** Cursor cloud agent and add your Cloud Agents API key. For this conversation, use its `cursor.com/agents/bc-…` URL. Under **Prompt update**, **Send prompt to Cursor** sends only the typed text to that agent in plan mode, using its existing context. **Check latest reply** retrieves that run's reply in the same tab; review it before saving. A busy agent does not accept a new run. If delivery cannot be confirmed, check the agent before resending. No file or mailbox import automatically prompts Cursor.
- **Outlook:** enter your Entra application (client) ID and tenant ID/domain. The app registration must support public-client device sign-in and delegated Microsoft Graph **Mail.Read**; tenant consent rules apply. Choose **Sign in to Outlook**, complete Microsoft's device sign-in, then **Check sign-in**. Use **Add update → Import email** to search the Inbox for an account name, domain or address. Select a message, review it and save. This is an on-demand search, not continuous mailbox monitoring. No mail is sent; attachments are ignored. Reimporting the same message via the same import method keeps its original record. `.eml` works without Microsoft sign-in.
- **Suggestion API:** optionally set a model ID and your own API key. The default destination is OpenAI chat completions. A server operator can set `ACCOUNT_AI_ENDPOINT` to another trusted HTTPS OpenAI-compatible chat-completions endpoint before startup. The UI shows the destination. **Suggest from source via …** sends only the displayed source text to that provider and fills empty review fields; it does not save them. The provider must support JSON object responses and `max_completion_tokens`.

Optional startup variables (supply secrets using your local secret manager, not files in the repository): `CURSOR_AGENT_ID`, `CURSOR_API_KEY`, `MS_CLIENT_ID`, `MS_TENANT_ID`, `ACCOUNT_AI_ENDPOINT`, `ACCOUNT_AI_MODEL`, `ACCOUNT_AI_KEY`, `ACCOUNT_PORT` and `ACCOUNT_DATA_DIR`.

## Storage and verification

Reviewed evidence is stored in `~/.account-atlas/accounts.sqlite` by default, outside the web root and repository. Original uploads and unselected mail bodies are not archived. The database is not encrypted by the app; use a private user directory on an encrypted device for confidential account information. To back up or restore, stop the server and copy or restore its data directory. Removing the application code does not delete your database.

Run `npm test` from this directory. Tests cover storage, evidence ordering and duplicate handling, text and MIME imports, review-before-save, provider request/response contracts, API boundaries, and desktop/mobile browser flows. Provider calls in tests use fixtures. Browser tests use the repository's existing Chrome driver and skip if Chrome is unavailable.

See the [data model](model.md) and [integration contracts](integrations.md) for field and API details.
