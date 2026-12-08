# Hosting Podium in the cloud

Podium normally runs on a laptop in the room, and can be shared for testing through a temporary
tunnel (README, section 9). This page is the third way: **Podium on Cloudflare, at one address that
never changes and does not need the laptop.** It is the same kind of setup TokenQuest used: a
Cloudflare Worker deployed with `wrangler`.

You do not need to be a developer to follow it. Everything is prepared in this repository; the one
step left is yours, because it needs your Cloudflare account. It takes about ten minutes from any
browser, or two commands on the laptop.

> **Status:** nothing is deployed yet. Podium goes live the first time you follow section 2 or 3.

## Contents

1. [What you get](#1-what-you-get)
2. [Go live from any browser (no laptop)](#2-go-live-from-any-browser-no-laptop)
3. [Or go live from the laptop](#3-or-go-live-from-the-laptop)
4. [The address and the screens](#4-the-address-and-the-screens)
5. [Updating](#5-updating)
6. [What is kept, when a game resets, and how to reset it](#6-what-is-kept-when-a-game-resets-and-how-to-reset-it)
7. [The limits, in plain words](#7-the-limits-in-plain-words)
8. [The PINs](#8-the-pins)
9. [Taking it down](#9-taking-it-down)
10. [Checking it and fixing it](#10-checking-it-and-fixing-it)
11. [Settings reference](#11-settings-reference)
12. [How it is built](#12-how-it-is-built)
13. [The container alternative (not deployed)](#13-the-container-alternative-not-deployed)

---

## 1. What you get

- **One address**: `https://podium.<your-account-subdomain>.workers.dev`. It is the same after every
  update, so a link sent to a colleague keeps working.
- **No laptop.** The game runs on Cloudflare, not on your computer. Closing the lid changes nothing.
- **The same game.** The landing page, the team hub, the four table pages, the host controls and the
  projector are exactly the ones in the README. HTTPS is provided by Cloudflare.
- **It is free** on Cloudflare's free plan for a session a day ([section 7](#7-the-limits-in-plain-words)
  has the numbers and what happens at the limit).
- **The game is kept.** Teams, choices, results and the timer survive updates and idle periods. It
  resets only when the host taps **Restart the experience**.

The laptop, the background service and the tunnel in the README keep working exactly as before:
this page adds a way to run Podium, it does not replace one.

## 2. Go live from any browser (no laptop)

You need: a browser and the GitHub login that owns the Podium repository. Nothing is installed
anywhere.

**A. A Cloudflare account and its account id**

1. Go to [dash.cloudflare.com](https://dash.cloudflare.com) and sign up or sign in. The free plan is
   enough.
2. In the left menu open **Workers & Pages**. If Cloudflare asks you to choose a `workers.dev`
   subdomain, pick one (for example your name): it becomes the middle part of Podium's address.
3. On that page, find **Account ID** (on the right-hand side, or under **Account details**) and copy
   it. It is a string of 32 letters and digits. It is an identifier, not a password.

**B. An API token that may deploy Workers, limited to that one account**

4. Click your profile picture (top right) → **My Profile** → **API Tokens** → **Create Token**.
5. Next to the template **Edit Cloudflare Workers**, click **Use template**.
6. Under **Account Resources** choose **Include** → your account (not "All accounts"). Under **Zone
   Resources** choose **Include** → **All zones from an account** → the same account.
7. Click **Continue to summary**, then **Create Token**. Copy the token now: Cloudflare shows it only
   once. Treat it like a password: paste it only into the GitHub secret below, never into a file,
   a chat or this repository.

**C. Give GitHub the two values, as secrets**

8. Open the Podium repository on GitHub → **Settings** → **Secrets and variables** → **Actions** →
   **New repository secret**.
9. Add a secret named `CLOUDFLARE_API_TOKEN` with the token as its value.
10. Add a second secret named `CLOUDFLARE_ACCOUNT_ID` with the account id as its value.

**D. Deploy**

11. Open the repository's **Actions** tab → choose **Deploy to Cloudflare** in the list on the left
    → **Run workflow** → branch `main` → **Run workflow**.
12. Wait a minute or two for the green tick. Click the run, then the **deploy** job: the last lines
    of the **Deploy** step say `Podium is live at: https://podium.<your-account-subdomain>.workers.dev`.
    The same address is in the run's **Summary**, and in the Cloudflare dashboard under **Workers &
    Pages** → **podium**.

That is all. From now on **every push to `main` deploys the new version by itself**
([section 5](#5-updating)).

If the two secrets are missing, the workflow does nothing and still succeeds, with a notice saying
so. Nothing is deployed until both are set.

## 3. Or go live from the laptop

You need the Podium folder and Node.js, as for `npm start`. In Terminal, in the Podium folder:

```bash
npx wrangler login        # once: a browser window opens, click Allow
npm run deploy:cloud      # deploys, then prints: Podium is live at: https://podium.….workers.dev
```

`npm run deploy:cloud` asks no questions. If the laptop is not logged in to Cloudflare it says so
and stops; if the deploy fails it says that and ends with an error. It downloads Cloudflare's tool
(Wrangler, pinned to version 4) each time through `npx`, so nothing is installed into the folder,
and it trusts the certificates your computer trusts, which is what an office network that inspects
HTTPS needs.

The first time on a brand-new Cloudflare account, open **Workers & Pages** in the dashboard once
first (section 2, step 2), so the account has its `workers.dev` subdomain.

## 4. The address and the screens

| Screen | Address |
| --- | --- |
| Landing page (the four tables) | `https://<your-address>/` |
| A table iPad | `https://<your-address>/station.html?station=network` (or `oem`, `dc`, `compute`) |
| Team hub (any device) | `https://<your-address>/station.html` |
| A driver's phone | `https://<your-address>/drive.html` |
| Host controls, and each Solutions Architect's view | `https://<your-address>/host.html` |
| Projector | `https://<your-address>/race.html` |

Cloudflare shortens page addresses by itself (`/station.html` becomes `/station`); both forms work.

**Anyone who has the address can open the game and add a team.** Everything a team must not do (the
timer, the race, restart, renaming or removing teams, upgrades) is behind the host PIN
([section 8](#8-the-pins)). Share the address with the people playing, and restart the experience
before each session.

**As the main host for linked laptops.** When each table runs its own copy of the game on a laptop
(the README's "Run it on the day"), the hosted game can be the main host they are all linked to:
the event is then run from this address's Host controls, and its Projector is the big screen. Put
this address on one line in `main-host.txt` in the repository (on GitHub: open the file, the pencil,
paste the address, **Commit changes**); every copy downloaded after that is linked with nothing to
set up. For laptops already downloaded, type the address under **Host controls → Main host** on
each. The README's "Linked games" section says how it behaves; [section 7](#7-the-limits-in-plain-words)
says what it costs. Nothing has to be switched on here: a hosted game is always ready to be a main
host, and never links to one itself.

A name of your own (for example `podium.yourcompany.com`) can be added later in the Cloudflare
dashboard under **Workers & Pages** → **podium** → **Settings** → **Domains & Routes**, if the domain
is on Cloudflare.

## 5. Updating

- **From the browser:** every push to the `main` branch on GitHub deploys by itself, once the two
  secrets are set. To deploy again without a change, use **Run workflow** as in section 2.
- **From the laptop:** `npm run deploy:cloud` again.

An update takes about a minute and **keeps the game**: teams, choices, results and the timer carry
on. Open screens pick up the new version when they are reloaded.

**Avoid pushing to `main` during an event.** A deploy restarts the game's program for a moment:
screens may show "Reconnecting" for a few seconds, the wrong-PIN counters start again, a page loaded
before the update may not match the new version until it is reloaded, and during a race the cars
jump to where the autopilot would have them until their drivers' next reports arrive.

## 6. What is kept, when a game resets, and how to reset it

| | Kept? |
| --- | --- |
| Teams, choices, finished tables, upgrades, the ticker, the timer, who has entered, who holds each seat, the race's grid, start and result | **Kept**: saved in Cloudflare's storage as part of every change. |
| The live race while it runs (each driver's last reported position, and every car's autopilot run, the computer cars' included) | In memory only. If it is lost, the race carries on from the saved grid and the clock, and still classifies: the computer cars are part of the saved grid, and their runs are worked out again, two a request. |
| Across an update, or after hours with no visitors | **Kept.** Cloudflare puts the idle game to sleep and wakes it on the next visit, exactly as it was. |
| A running timer while nobody is watching | It keeps time: the next visit sees the right countdown, or "Time is up". |
| Wrong-PIN counters and the "too many new teams" counter | Not kept: they start again after an update or a sleep. |
| The PINs you set as secrets | Kept until you change them. |

**A game resets only when you reset it:**

- **Restart the experience** in the host controls (`/host.html`, behind the host PIN): an empty,
  open, untimed game. Do this before each session.
- Deleting the Worker ([section 9](#9-taking-it-down)) deletes the game with it.

There is one game per address. Two groups cannot play at the same time at the same address.

## 7. The limits, in plain words

These are Cloudflare's published limits for the **free plan**, read from its documentation on
6 December 2026 ([Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and
[limits](https://developers.cloudflare.com/durable-objects/platform/limits/),
[static assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)).
Cloudflare changes them from time to time: check the provider's current pricing before an event
that matters.

| Limit (free plan) | Cloudflare allows | Podium uses |
| --- | --- | --- |
| Requests to the Worker | 100,000 a day, counted from midnight UTC | One per screen per second while the room is playing: **about 54,000 for a 60-minute session with 15 screens.** The race adds **about 8,000** (below), and ten drivers' phones waiting for the start a few thousand more: **about 70,000 for a full session.** Loading pages, scripts and styles is free and not counted. |
| Requests to the game's storage object | 100,000 a day | The same requests, counted again. |
| Computing time per request | 10 ms | About 0.01–0.1 ms for ordinary requests, measured for a full game of ten teams with every table finished (on a development machine, through the same code path). Waking the game from sleep takes about 1 ms. The heaviest requests are the first six after the race starts (and the first six after the game wakes mid-race), which work out two cars' autopilot runs each for the full grid of twelve (the teams' cars and the computer cars; a steered car, three laps, about 1.2–1.5 ms a car): 2.3–3.4 ms each, measured over repeated races through the Worker's adapter. After that the runs are kept in memory for the race. Starting the race (choosing the computer cars and building the grid) takes about 0.6 ms, a poll of the live race with twelve cars about 0.02 ms (a 650-byte answer; about 1 KB with ten drivers), classifying it about 0.15 ms. |
| Time the game is awake | 13,000 GB-seconds a day, which is about 28 hours for one game | At most 24 hours a day, so this cannot run out. |
| Writes to storage | 100,000 rows a day | One per change (a team added, a choice locked, an upgrade, the timer, an entry, a seat): a few hundred in a session. The whole race is two writes: the grid at the start and the classification at the end. Reading a screen, and the live race, write nothing. |
| Stored data | 5 GB in total, 8 MB per saved value | About 18 KB for ten teams with every table finished and a classified race. |

**What uses the daily allowance is open screens.** Every open Podium screen asks the game for news
once a second while things are happening. To keep idle screens from using the allowance up, a screen
slows down by itself when nothing in the game has changed: after one minute it asks every 2 seconds,
after five minutes every 5 seconds, after twenty minutes every 30 seconds. Any change, or a tap on
that screen, puts it back to once a second. Fifteen screens left open on an idle game all day use
about 43,000 requests; the same screens in constant play would reach 100,000 in under two hours.

**The race.** For about two and a quarter minutes (eight seconds of lights, three laps, and up to
twenty seconds for the last cars) each driver's phone sends its car's position four times a second,
and the projector and anyone watching read the live race about three times a second. With ten
drivers, a projector and a few spectators that is about 8,000 requests, each a fraction of a
millisecond of computing. The live race is kept in the game's memory, not in storage: if Cloudflare
restarted the game mid-race, the cars would carry on from the saved grid and the clock, on
autopilot until their drivers' next reports arrive. The computer cars that fill the grid to twelve
add no requests: nobody reports for them. Each is where its own run puts it, and its run follows
from its saved grid entry, so it costs the game one run (about a millisecond and a half) per race.

**A linked event.** When the tables play on linked laptops, their browsers ask their own laptop,
not Cloudflare. Each laptop asks the hosted game "anything new?" every 2.5 seconds (answered before
any work is done), sends a change the moment it is made, and slows down by itself to every 10 and
then every 30 seconds on a game where nothing has changed for five and for thirty minutes. Measured
with the real link loop against the same code path (ten teams, every table finished, twenty
upgrades, everyone entered, the race and the readouts): **about 8,600 requests for a 60-minute
event with six linked laptops** (7,600 "nothing new", 830 that brought the game down, 160 that sent
changes up), about 5,800 with four laptops and 14,300 with ten, and 164 writes to storage. A request
that applies a change takes about 0.09 ms of computing; "nothing new" about 0.01 ms. Six laptops
left running for a whole day around that event use about 26,000. Add the main host's own screens
(the projector and the host controls: about 7,000 an hour while things are happening) and the race
(about 8,000, above, because the drivers' phones talk to the hosted game directly): **about 24,000
for a full linked session, against 70,000 with every screen on the hosted game.**

So, on the free plan: **one 60-minute session with its race fits in a day; two sessions on the same
day probably do not; with the tables on linked laptops, three or four do.** Close the browser tabs (or the iPad covers) after a session.

**What happens when the daily limit is hit.** Cloudflare stops answering the game's requests until
midnight UTC (midnight in the UK in winter, 1 am in summer). The pages still open, but every screen
shows "Reconnecting to the game server" and nothing can be played. The game itself is not lost: it
is all there when the limit resets.

**Your options if that happens, or before a big day:**

1. **Wait** for midnight UTC. Nothing needs doing.
2. **Upgrade the account to the Workers Paid plan** in the Cloudflare dashboard (**Workers & Pages** →
   **Plans**). It removes the daily limit and takes effect at once; it was 5 US dollars a month when
   this page was written. You can go back to the free plan afterwards.
3. **Run that session from the laptop** instead (`npm run start:lan`, README section 8). The hosted
   game and the laptop game are separate games.
4. **Use fewer screens**, or close the ones nobody is looking at.

## 8. The PINs

With no secrets set, the hosted game uses **the same one event PIN as the laptop** for the host, the
Solutions Architects and the race password: the built-in default described in the README (section
3). That is the standing choice for this game: one PIN everywhere, told to people in person.

Be aware of what that means for a public address: the repository is public and the default is
written in it, so **anyone who has both the address and the README could open the host controls**.
For a session with colleagues that is usually acceptable. If it is not, set your own PINs as
Cloudflare secrets. They take effect at once and are never written in this repository:

```bash
npx wrangler secret put HOST_PIN      # asks for the value, without showing it
npx wrangler secret put LEADER_PIN    # the Solutions Architects
npx wrangler secret put RACE_PIN      # the race password asked for on the projector
```

Or, without a laptop: Cloudflare dashboard → **Workers & Pages** → **podium** → **Settings** →
**Variables and Secrets** → **Add** → type **Secret**, name `HOST_PIN` (then `LEADER_PIN`, `RACE_PIN`).

| Variable | Used for |
| --- | --- |
| `HOST_PIN` | The session host: everything in the host controls. |
| `LEADER_PIN` | The Solutions Architects (one shared PIN; each SA picks their table). |
| `RACE_PIN` | The race password asked for on the projector. |

- Use 1 to 64 letters, digits, `_` or `-`. A variable that is not set keeps the default.
- To go back to the default, delete the secret (`npx wrangler secret delete HOST_PIN`, or in the
  dashboard).
- Tell people the PIN in person. It is never shown on a screen, in an address or in a log.
- **Linked laptops need the same PINs.** A Solutions Architect's upgrade added on a linked laptop is
  sent on with that laptop's own PIN. If you set your own PINs here, start each linked laptop with
  the same three (`HOST_PIN=… LEADER_PIN=… RACE_PIN=…` in front of `npm start`, or in the launcher's
  environment); with the defaults on both sides there is nothing to do.
- Ten wrong PINs from one visitor in five minutes lock that visitor out for five minutes. On
  Cloudflare a visitor is identified by the address Cloudflare itself reports, which cannot be forged.
  A room on one Wi-Fi usually reaches Cloudflare from a single address, so ten wrong PINs typed in
  the room lock PIN entry for the whole room for five minutes. Playing, entering the race and
  driving need no PIN and are not affected.

## 9. Taking it down

- **From the laptop:** `npx wrangler delete` in the Podium folder, and confirm.
- **From the browser:** Cloudflare dashboard → **Workers & Pages** → **podium** → **Settings** →
  **Delete**.

Either way the address stops working and **the saved game is deleted with it**. To stop GitHub from
deploying it again on the next push, also delete the two repository secrets (GitHub → **Settings** →
**Secrets and variables** → **Actions**), and delete the API token in Cloudflare (**My Profile** →
**API Tokens**). Deploying again later gives the same address and an empty game.

## 10. Checking it and fixing it

**Is it alive?** Open `https://<your-address>/api/health`. A healthy game answers with one line
containing `"ok":true`, the number of teams and the phase.

**A fuller check, from the laptop** (it adds a test team, finishes a table, signs the host in and
removes the team again):

```bash
node cloud/check.mjs https://<your-address>
```

**To try the hosted version on the laptop without deploying:** `npm run dev:cloud` runs the same
Worker locally (it prints its address, normally `http://localhost:8787`). Its game is kept in a
`.wrangler` folder, which git ignores.

| What you see | What to do |
| --- | --- |
| The **Deploy to Cloudflare** run is green but says "not deployed: the Cloudflare secrets are not set" | Add the two secrets (section 2, steps 8–10) and run it again. |
| The run fails with "Authentication error" or "not authorized" | The token is wrong, expired, or not limited to the right account. Create a new one from the **Edit Cloudflare Workers** template (section 2, steps 4–7) and replace the secret. |
| The run fails asking for a `workers.dev` subdomain | Open **Workers & Pages** in the Cloudflare dashboard once and choose one (section 2, step 2). |
| `npm run deploy:cloud` says "not logged in to Cloudflare" | Run `npx wrangler login` once, then again. |
| `npx` fails with a certificate error on the office network | Use `npm run deploy:cloud` and `npm run dev:cloud`, which trust the system's certificates, rather than calling `npx wrangler` directly; or deploy from the browser (section 2). |
| Every screen says "Reconnecting to the game server" | The daily limit ([section 7](#7-the-limits-in-plain-words)), or a deploy in progress. Check `/api/health`. |
| "Wrong PIN" with a PIN you are sure of | A secret is set to something else. Check **Variables and Secrets** in the dashboard; a secret that is not set means the default applies. |
| "Too many failed PIN attempts" | Ten wrong PINs from one visitor. Wait five minutes. |
| The game is empty after an update | It should not be. Check that the address is the same one: a deploy to a different Cloudflare account is a different game. |

Cloudflare's dashboard shows the Worker's requests, errors and logs under **Workers & Pages** →
**podium**. Podium never logs a PIN.

## 11. Settings reference

On Cloudflare there is nothing to set: the three PIN secrets are optional (section 8), and the
Worker tells the game that the visitor's address comes from Cloudflare (`TRUST_PROXY=cloudflare`,
set in `cloud/game.mjs`, not in the dashboard).

The settings below are read by `server.mjs` when it runs as an ordinary program: on the laptop, or
in the container of section 13.

| Variable | What it does | Who sets it |
| --- | --- | --- |
| `HOST_PIN`, `LEADER_PIN`, `RACE_PIN` | The three PINs ([section 8](#8-the-pins)). | You, as secrets, if you want your own. |
| `PORT` | The port to listen on (8080 unless set). | The host, or you on the laptop. |
| `HOST` | The address to listen on. `0.0.0.0` in a container; on the laptop leave it unset. | Set for you in the `Dockerfile`. |
| `DATA_DIR` | Where `state.json` is kept. | Set for you (`/data` in the container). |
| `TRUST_PROXY` | Whose word to take for a visitor's address when counting wrong PINs: `cloudflare` or `render` (the `CF-Connecting-IP` header), `fly` (`Fly-Client-IP`), `xff` (the last entry of `X-Forwarded-For`, for a proxy of your own that adds it), or `none` (the connecting address). Unset means the laptop rule: only the tunnel running on the same machine is believed. | Set for you (`cloudflare` in the Worker, `render`, `fly`; `none` in the bare image). |

A forwarded-address header from anywhere other than the named proxy is ignored, so a visitor cannot
dodge the wrong-PIN limit by typing one. With `none` behind a proxy, every visitor looks like the
proxy: the game still works, but ten wrong PINs from anyone lock every visitor out of the PIN screens
for five minutes.

## 12. How it is built

For whoever maintains the code. Podium is one program holding one game in memory, and it is hosted
without being rewritten:

- **Static files** (`public/`: the pages, scripts and styles) are Workers Static Assets. They are
  served by Cloudflare directly and never invoke the Worker. Nothing else is uploaded: not `data/`,
  not the tests, not the docs. `public/_headers` gives them the same two security headers the Node
  server sends.
- **One Worker** (`cloud/worker.mjs`, configured in `wrangler.jsonc`, named `podium`) forwards every
  `/api/*` request to **one SQLite-backed Durable Object**, always addressed by the same fixed name,
  so there is exactly one game.
- **Inside the Durable Object** runs the same game server as on the laptop: `createApp` from
  `server.mjs` and its `handle(req, res)`. A small adapter (`cloud/adapter.mjs`) turns a Fetch
  `Request` into the few members `handle` touches and returns a `Response`. It has no dependencies
  and is tested in plain Node.
- **Persistence** goes through one seam: `createApp({ store })` with `load()` and `save(state)`. On
  the laptop the store is the atomic `state.json` (`fileStore` in `server.mjs`), unchanged. In the
  cloud it is the Durable Object's own storage (`cloud/store.mjs`): read once when the object wakes,
  written inside every request that changes the game. Cloudflare holds a response until its write is
  durable, so an eviction at any moment loses nothing, and there is no shutdown hook to rely on.
- **A main host for linked laptops.** `POST /api/sync` takes a bounded batch of changes from a linked
  laptop, applies each through the public routes' own checks, and answers with the whole game. It is
  ordinary request handling: one write to storage per batch that changes anything. The loop that
  links a laptop to a main host (`link.mjs`) is loaded only by `node server.mjs`; it is not in the
  Worker's bundle, and the hosted game refuses to be linked.
- **No background work.** The server has no timers: the countdown expires from the clock when the
  next request arrives. There are no alarms and no WebSockets, only plain HTTP requests.
- **Configuration and scripts:** `wrangler.jsonc`; `npm run deploy:cloud` (`cloud/deploy.sh`) and
  `npm run dev:cloud`, both through `npx --yes wrangler@4` with `NODE_USE_SYSTEM_CA=1`;
  `.github/workflows/deploy-cloud.yml` for deploying without a laptop; `cloud/check.mjs` for real
  HTTP checks against a running game. `package.json` has no dependencies and there is no lockfile.
- **Tests** (`tests/cloud.test.js`, plain `node --test`): the adapter against the real Node server,
  the store seam, a simulated eviction on a fake of the object's storage, PINs and the rate limit
  through the adapter, an autopilot race and a race with ten drivers behind one address, the
  Worker's configuration, and that importing `server.mjs` starts nothing. `tests/sync.test.js` runs
  linked laptops against the game behind the adapter on a fake of the object's storage, across an
  eviction, and checks that nothing in a cloud host's build can start the link loop.

Podium cannot go on a plain static host (GitHub Pages, or Cloudflare Pages in its file-serving
form): those only hand out files, and Podium needs one program that keeps the live game.

## 13. The container alternative (not deployed)

The repository also holds an earlier way to host Podium, as an ordinary long-running program in a
container. **It is not deployed anywhere and you do not need it**; it is kept because it works and
costs nothing to keep. Use it only if you prefer one of these hosts to Cloudflare.

- **`Dockerfile`** (with `deploy/docker-entrypoint.sh` and `.dockerignore`): the official Node image,
  no `npm install`, runs as an unprivileged user, a health check on `/api/health`, the game saved in
  `/data`. On any Docker host:

  ```bash
  docker build -t podium .
  docker run --rm -p 8080:8080 -e HOST_PIN -e LEADER_PIN -e RACE_PIN -v podium-data:/data podium
  ```

  `-e HOST_PIN` passes the value from your shell without writing it anywhere. Put it behind HTTPS and
  set `TRUST_PROXY` to match the proxy in front ([section 11](#11-settings-reference)).

- **`render.yaml`**, a Render Blueprint: at [dashboard.render.com](https://dashboard.render.com) click
  **New** → **Blueprint**, pick the Podium repository, and type the three PINs when asked. It asks
  for one web service on the free plan with a health check on `/api/health`, at an address ending in
  `onrender.com`. On Render's free plan the game starts empty after every restart and the service
  sleeps when unused; a paid plan with a disk mounted at `/data` keeps it. An update there is a
  **Manual Deploy** in the dashboard, so a push never restarts a session. For the cost,
  check the provider's current pricing.

- **`fly.toml`** for Fly.io, with a volume for `/data` and a machine that is never stopped:

  ```bash
  fly launch --copy-config --no-deploy
  fly volumes create podium_data --size 1
  fly secrets set HOST_PIN=<the host PIN> LEADER_PIN=<the SA PIN> RACE_PIN=<the race password>
  fly deploy
  ```

Whichever you use, it must run as exactly **one instance**: the whole game lives in the memory of
one running program, and two copies would be two different games. Never turn on scaling.
