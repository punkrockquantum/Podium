/** The GitHub Actions workflow that deploys Podium to Cloudflare without a laptop (HOSTING.md, section 2). */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { DEFAULT_PINS } from "../server.mjs"

const workflow = readFileSync(new URL("../.github/workflows/deploy-cloud.yml", import.meta.url), "utf8")
/** The lines of the workflow that are not comments. */
const lines = workflow.split("\n").filter((line) => !line.trim().startsWith("#"))
const body = lines.join("\n")

test("the deploy workflow: on demand and on pushes to main, read-only, skipping with a notice until both secrets are set, then tests and the pinned deploy", () => {
  assert.match(body, /^name: Deploy to Cloudflare$/m, "the name HOSTING.md tells the owner to look for")
  assert.match(body, /^on:\n  workflow_dispatch:\n  push:\n    branches: \[main\]$/m, "runs from the Actions tab and on pushes to main")
  assert.match(body, /^permissions:\n  contents: read$/m)
  assert.equal((body.match(/permissions:/g) || []).length, 1, "no job widens the permissions")
  assert.ok(!/pull_request|schedule:|write-all|contents: write|id-token/.test(body), "no other trigger and no write permission")

  /* The secrets: checked first; when either is missing every later step is skipped and the run still succeeds. */
  assert.match(body, /if \[ -n "\$CLOUDFLARE_API_TOKEN" \] && \[ -n "\$CLOUDFLARE_ACCOUNT_ID" \]; then/)
  assert.match(body, /::notice title=Podium was not deployed::The Cloudflare secrets are not set\./)
  assert.ok(!/exit 1/.test(body), "a missing secret is a notice, not a failure")
  const steps = body.split(/\n      - name: /).slice(1)
  assert.deepEqual(steps.map((step) => step.split("\n")[0]), ["Check the Cloudflare secrets", "Check out the code", "Set up Node", "Test", "Deploy"], "check the secrets, then test, then deploy")
  for (const step of steps.slice(1)) assert.match(step, /^\s+if: steps\.secrets\.outputs\.ready == 'true'$/m, `"${step.split("\n")[0]}" only runs when both secrets are set`)
  assert.match(steps[3], /run: npm test$/m)
  assert.match(steps[4], /npm run deploy:cloud 2>&1 \| tee deploy\.log/, "the same pinned Wrangler deploy as the laptop")
  assert.match(steps[4], /^\s+shell: bash$/m, "bash with pipefail: a failed deploy fails the step")
  assert.match(steps[4], /Podium is live at: /, "the address goes to the run's summary")
  assert.ok(!/wrangler-action|npm (install|ci)\b/.test(body), "no deploy action and no install: there are no dependencies")

  /* Third-party actions are pinned to a full commit SHA, with the version in a comment. */
  const uses = lines.filter((line) => /^\s+uses: /.test(line))
  assert.equal(uses.length, 2)
  for (const line of uses) assert.match(line, /^\s+uses: actions\/(checkout|setup-node)@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, line.trim())
  assert.match(body, /persist-credentials: false/)

  /* Secrets are only ever referenced, never written: the two names through the secrets context, and nothing that looks like a value. */
  const refs = body.match(/\$\{\{[^}]*\}\}/g) || []
  assert.deepEqual([...new Set(refs)].sort(), ["${{ secrets.CLOUDFLARE_ACCOUNT_ID }}", "${{ secrets.CLOUDFLARE_API_TOKEN }}"])
  assert.ok(!/[0-9a-f]{32}(?![0-9a-f])/i.test(body.replace(/@[0-9a-f]{40}/g, "")), "no account id or token in the file")
  assert.ok(!workflow.toLowerCase().includes(DEFAULT_PINS.host.toLowerCase()), "and no PIN")
  assert.ok(!/echo .*\$CLOUDFLARE_(API_TOKEN|ACCOUNT_ID)|set -x/.test(body), "nothing prints a secret")
})
