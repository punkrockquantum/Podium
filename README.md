# Podium 2027

Looking for the account delivery dashboard? [Run Account Atlas](account-desk/README.md). It is a separate local app; the game instructions below are unchanged.

## Run it on the day

Three steps, about five minutes, on a Mac or a Windows laptop. No account is needed.

1. **Download** the game: **[Podium ZIP](https://github.com/punkrockquantum/Podium/archive/refs/heads/main.zip)**.
   Unzip it (Mac: double-click the ZIP. Windows: right-click the ZIP → **Extract All**). You get a
   folder called `Podium-main`.
2. **Install** Node.js: open **[nodejs.org](https://nodejs.org)**, download the **LTS** installer, run
   it and accept the default options. That is the only thing to install (there is no `npm install`).
3. **Run** it: in the `Podium-main` folder, double-click **`start.command`** on a Mac or
   **`start.bat`** on Windows. A window opens, then the game opens in your browser by itself.

**The first time, the computer may refuse**, because the file came from the internet:

- **Mac:** right-click `start.command` → **Open** → **Open**. If there is no Open button: Apple menu →
  **System Settings** → **Privacy & Security** → **Open Anyway**. If that fails too: open **Terminal**,
  type `sh ` (with the space), drag `start.command` into the window and press Return.
- **Windows:** in the blue "Windows protected your PC" box, click **More info** → **Run anyway**.

**During the event**

- **The window** that opened is the game: leave it open. It says where this computer's results go,
  and so does the small pill in the corner of every page: `Linked to the main host` (every table and
  the big screen see what is done here) or `Not linked: results stay on this computer`.
- **Teams** play in the page that opened (`http://localhost:8080/`): tap your table, add your team,
  make three choices. If the pill says `Main host not reachable`, carry on: this computer keeps
  everything and sends it by itself when the link is back.
- **The race:** one of each team drives, with the arrow keys on a laptop or two thumbs on a phone.
- **The host and the big screen:** **Host controls** and **Projector** are links at the bottom of
  that first page. On linked computers the event is run from the main host, and the page links to
  the main host's as well. Host controls asks for [the host PIN](#the-host-pin).
- **To stop**, close the window. The game is saved: starting again carries on where it was.
- **Linking, for the organiser:** once the main host's address exists, put it on one line in
  `main-host.txt` in the Podium folder (do it on GitHub and every download is linked with nothing to
  set up), or type it on each computer under **Host controls → Main host**
  ([more](#linked-games-several-computers-one-event)).

**If it does not start**

- *"Podium needs Node.js"*: do step 2, then step 3 again.
- *"Port 8080 is used by another program"*: close that program or restart the computer, then step 3.
- *The window closes at once, or says it only works inside the unzipped folder:* it was run from
  inside the ZIP. Unzip first (step 1) and run it from the `Podium-main` folder.

Everything below is reference: how the game works, the screens, the rules and the code.

---

## What Podium is

A team game for sales teams (a 60-minute session) about solving a Formula 1 team's infrastructure
problems. It is built to be quick to understand and high energy: **there is nothing to set up and
almost nothing to explain.** Once the server is running the game is open, and teams add themselves
on the table iPads. Up to ten teams visit four tables. Each table is one customer problem: the team
reads a three-line **mission card**, makes **three choices, one tap each** (each one locks the moment
it is tapped), and gets its **result and the principle behind it** at once, in seconds found per lap.
A team in the zone can argue its case to the table's Solutions Architect (SA) for an upgrade worth
1–2%. Each table builds one part of the team's car, and the session ends with a race that **one
member of each team actually drives**, on an iPad or a phone, in the car the team built. Then every
team gets a one-screen readout.

The point for the players is to learn **why each choice matters to the customer** and **how a
provider helps**. The learning comes straight after each choice, not before it. Prices, speeds and
rules are **teaching estimates**, not quotes. The "FIA rules" are a simplified, fictional version of
the real regulations.

## Contents

1. [The game in one minute](#1-the-game-in-one-minute)
2. [The session and the optional timer](#2-the-session-and-the-optional-timer)
3. [Screens, roles and the host PIN](#3-screens-roles-and-the-host-pin)
4. [Teams and the budget level](#4-teams-and-the-budget-level)
5. [The four tables](#5-the-four-tables)
6. [FIT, scoring and upgrades](#6-fit-scoring-and-upgrades)
7. [The race and the readouts](#7-the-race-and-the-readouts)
8. [Running an event](#8-running-an-event)
9. [Background service and public tunnel](#9-background-service-and-public-tunnel)
10. [Troubleshooting](#10-troubleshooting)
11. [Code and API](#11-code-and-api)
12. [Tests](#12-tests)

---

## 1. The game in one minute

- **No setup, no host coordination.** Open the app and play: a new game is open, untimed and empty.
  The host only steps in to start a timer (optional) and to run the race.
- **Teams:** up to 10, and they create themselves. On any table iPad, under **Choose your team**,
  type a name and tap **Add your team**: no PIN, one tap, and the team is in with the next of ten
  colours. It appears in the team list on every other iPad.
- **The team hub** answers "who are we, what have we done, what is next" at a glance: the team's
  colour and name, the four tables as tiles (*Not started*, *1 of 3*, *2 of 3*, or *Done* with the
  seconds found), the total seconds found, the position, and one button for the next table. On a
  table it shrinks to a strip at the top of the screen.
- **Tables:** four, one iPad each, each with its own Solutions Architect: Connectivity, OEMs,
  Datacenter & Power and the CFD Supercomputer.
- **One outcome everywhere: Seconds found per lap.** The standard setup finds 0.00 s; a table in the
  zone finds 0.25–0.35 s; a cap or FIA breach is *not allowed* and finds nothing. A team's total
  (up to about 1.5 s with upgrades) is what the hub, the host's progress grid, the projector's
  **lap-time ladder**, the race and the readout all show.
- **At each table, one screen:**
  1. **The mission card:** three lines in large type, readable in five seconds: the problem, the
     targets ("Latency 120 ms or less · Up 99.9% or more · FIA pass") and the caps (CapEx, yearly
     OpEx, and the power limit where there is one), with the FIA rules in small print under them.
  2. **The live scene, the gauges and the cap bars**, then **three dials with three settings each**.
     Every setting shows its name, one plain sentence and its figures, so it can be chosen without
     reading anything else. **Nothing is selected when the table opens, nothing marks a setting as
     right, wrong or in use today, and each choice locks the moment you tap it**: you get one go.
     The counter reads **Locked 1 of 3**; every lock moves the scene, the needles and the bars.
  3. **Need a hint?** opens the table's brief in a drawer, without leaving the page. It is optional:
     nothing waits for it.
  4. **The verdict**, the instant the third choice locks, on the same screen: the seconds found per
     lap in very large type with the FIT ring and a one-word status (*In the zone*, *Close*, *Off
     target*, *Not allowed*), each target hit or missed, **what would have found more time**, **the
     principle**, one question to **talk through with your Solutions Architect**, the team's
     standing and **Next table**. It is still there when the team comes back.
- **A table counts the moment its third choice locks.** Nobody approves it and nothing reopens. A
  table that is not finished stays on **the standard setup** (the customer's existing
  infrastructure, 0.00 s), and the readout says so.
- **The Solutions Architect validates and upgrades.** The SA sees every team that has finished the
  table, with its three choices, FIT and seconds. A team that is **in the zone** and argues its case
  well in person can be given **one upgrade** (1–2%, a real feature a provider adds on top of a
  sound design).
- **Each table builds one part of the car:** CFD Supercomputer is **aero grip**, Datacenter & Power
  is **power**, OEMs is **consistency**, Connectivity is the **pit wall**. In the zone is a clear
  advantage, an upgrade adds to it, a breach costs that attribute and a start penalty, and a table
  not played is the standard car.
- **Enter the race.** When a team has done as many tables as it can, it taps **Enter the race** on
  its hub. That locks its car. One member then taps **Drive**, there or on a phone.
- **The finale:** five red lights, then **three laps of Austin, driven live**: up accelerates, down
  brakes, left and right steer (on a phone, two thumbs). Too fast into a corner and the car slides
  wide and can crash; nobody is out of the race. A car with no driver runs on autopilot at the pace
  it deserves, and **computer cars** fill the grid to twelve, so there is always someone to race.
  Then the teams' podium, a readout for every team and **What we learned**: the four principles with how the room did on each.

---

## 2. The session and the optional timer

The session needs no host to begin. The moment the server runs, every table is open: teams add
themselves, read the mission card and make their choices. By default there is **No timer**; the
header of every screen says so, in the place where a countdown would be.

| Phase | Clock shows | What happens |
| --- | --- | --- |
| Open session (default) | No timer | Play is open and nothing expires. |
| Play | A countdown | The host started the timer. Play is open until it reaches zero. |
| Paused | The frozen countdown | The host paused the timer. Tables stay open. |
| Time is up | TIME | The timer reached zero: every table locks. A finished table still counts and can still earn its upgrade. |
| Race | RACE | The host has started the race: five red lights, then three laps (about two minutes). Decisions are locked. |
| Chequered flag | FLAG | The race is classified: the podium is on the projector. |
| Readouts | FLAG | The projector cycles through each team's readout and What we learned; anyone can pick one to hold it on screen. |

**The timer is optional**, and lives in the host controls (section 3):

- **Start timer:** type the minutes (40 unless changed, 1–120) and tap **Start timer**.
- **Pause** / **Resume**, and **−5 / −1 / +1 / +5 min** while it runs.
- **Reset timer:** back to an untimed, open session.
- When the timer reaches zero the tables lock. **Start timer**, adding minutes or **Reset timer**
  reopens play.

**The race can start at any time**, with or without a timer: from the host controls, or from the
projector with the race password (the host PIN). Starting it ends play, and enters any team that has
not entered yet with the car it has. **Show readouts** follows the flag, and **Clear the race**
discards the result, releases the grid and reopens play with no timer.

The projector always shows the current phase, the countdown when a timer is running, the live
ladder and the latest results.

---

## 3. Screens, roles and the host PIN

| Screen | Address | Who |
| --- | --- | --- |
| Landing page | `/` | Everyone: the four tables first, then four lines on how to play, and small links to the team hub, the projector and the host controls. |
| Table iPad | `/station.html?station=<id>` | Teams. No PIN. Ids: `network`, `oem`, `dc`, `compute`. Once a team is chosen it goes straight to that table. |
| Team hub | `/station.html` | A team on any device: its hub, and any table from it. |
| Driver | `/drive.html` (or `/drive.html?team=<id>`) | One member of each team, on the hub's iPad or a phone. No PIN: the first device to take a car's seat holds it. |
| Host controls | `/host.html` | The **session host**, or a **Solutions Architect** (the host PIN plus their table). |
| Projector | `/race.html` | The big screen: phase, countdown, the ladder, the latest results, the grid, the live race, the readouts. |
| Team readout | `/race.html?team=<id>` | One team's readout. The host controls list every link once the race has run. |

The old table ids `ai`, `storage` and `governance` show "This table is not in play" with links to
the four tables.

### The host PIN

One PIN protects everything a team must not be able to do: the timer, starting the race, clearing
it, freeing a driver's seat, restarting, the budget level, renaming or removing a team, and adding a
Solutions Architect's upgrade. The server checks it on each of those requests. Adding a team,
locking choices, entering the race and driving need no PIN.

**The PIN is never shown.** No page, instruction, placeholder, message, address or log line contains
it; the screens only ever say "the host PIN". It is typed into a masked field, and a wrong PIN clears
the field. Ten wrong PINs from one address in five minutes lock that address out for five minutes.
It is never typed on a team iPad.

**For whoever installs Podium:** the PIN is `SKO27` unless you change it. That default is set in
`server.mjs` (`DEFAULT_PINS`) and in the background-service installer (`EVENT_PIN` in
`scripts/install-service.sh`). The host, the Solutions Architects and the race password all use it.
To use different values, set these environment variables before starting the server or running the
installer (1–64 letters, digits, `_` or `-`); tell the people who need them in person, not on a
screen:

| Variable | Used for |
| --- | --- |
| `HOST_PIN` | The session host: everything in the host controls. |
| `LEADER_PIN` | The Solutions Architects. One shared PIN; each SA picks their table. (The variable keeps its old name so existing installs keep working.) |
| `RACE_PIN` | The race password asked for on the projector. |

### The host controls

`/host.html` opens on a single masked field for the host PIN. Entering it opens one page of controls:

- **Main host** (on a laptop, not on the hosted game): whether this computer is linked to a main
  host and how the link is doing, with a field for the main host's address when `MAIN_HOST` and
  `main-host.txt` set none. On a linked computer the panel leads to the main host's Host controls
  and Projector, and the timer, the race, the teams, the budget level and Restart below are not
  shown: they are the main host's ([Linked games](#linked-games-several-computers-one-event)).
- **Timer:** **Start timer** (minutes, default 40), **Pause** / **Resume**, add or remove minutes,
  **Reset timer** (section 2).
- **Race:** the **grid** (every team in ladder order with its car, whether it has entered, whether
  its car has a driver, and **Free seat**), **Start race**, then **Show readouts** and **Clear the
  race**, and the **readout links** once the race has run.
- **Progress:** one grid, teams by tables. Each cell is *Not started*, *1 of 3*, *2 of 3*, or done
  with its seconds, FIT and any upgrade; each row ends with the team's tables done, total and
  position. A done, in-zone cell without an upgrade has **Add upgrade**, so the host can do for any
  table what its SA can.
- **Teams:** the compact list of teams that have added themselves, each with **Rename** and
  **Remove**.
- **Budget level** (section 4).
- **Restart the experience:** one confirmation, then an empty, open, untimed game on the Standard
  budget. **Log out** sits beside it.

There is nothing to prepare before the session: no team list to type, no plan to edit.

### Solutions Architects

**A Solutions Architect** opens the same page **on their own phone or laptop**, enters the host PIN,
picks their table (and, optionally, a name) and taps **Open my table**. A sign-in that names a table
opens that table's SA view; a sign-in without one opens the host controls. Nothing waits for the SA:
a table counts the moment its third choice locks. The SA view shows:

- the question to **ask the team** (the same one the team sees on its verdict);
- **every team that has finished this table**, newest first, each with its three choices, FIT,
  seconds found and status, so the choices can be validated at a glance;
- on a team **in the zone**: **Add upgrade**, which offers the table's upgrades; one tap adds one.
  One upgrade per team per table; it cannot be changed or removed;
- on a team **not in the zone**: why (the missed target or the breach), and no upgrade;
- the teams that have not finished the table, and the table's hint for reference.

The server refuses SA actions for any other table, and checks every rule itself: the table finished,
in the zone, not upgraded already.

---

## 4. Teams and the budget level

**Teams add themselves.** On a table iPad, **Choose your team** lists the teams so far and, below
them, **Add your team**: type a name, tap once, and the team is in and at that table. The device
remembers its team (per browser tab, for this game); **Switch team** is a small button on the hub
and the strip.

- Names are checked by the server: trimmed, 32 characters or fewer, control characters removed, not
  empty, and not the same as another team's name whatever the capitals ("There is already a team
  called …").
- Colours are given in order from the ten team colours; a removed team's colour is free again.
- **Ten teams at most.** After that the iPads say all ten places are taken and to ask the host to
  remove one.
- One address can add 30 teams in ten minutes, then has to wait: enough for any room, too few to
  flood the game.
- The host can **Rename** or **Remove** a team in the host controls until the race has run. Removing
  a team discards its choices, results and upgrades.
- There are no per-team tiers: every team plays the same problems.

**The budget level** is one setting for the whole session. It starts at **Standard**, and the host
can change it in the host controls until the first dial is locked (after that it would move the
cap lines under teams that have already decided; **Restart the experience** returns to Standard). It
moves every table's CapEx and OpEx cap lines, never the physical power limits.

| Level | Cap lines | Effect |
| --- | --- | --- |
| Tight | 85% of Standard | One or two clean answers per table: a harder, more focused session. |
| Standard (default) | The season's allowance | Two to five answers per table. |
| Generous | 125% of Standard | Premium options come within reach (for example buying Dell, HPE or Lenovo outright, or dark fibre). |

Each table has its own slice of the infrastructure allowance, so a board is self-contained: what you
see on the table is everything that scores it.

---

## 5. The four tables

Each table has a mission card, 2–3 targets, its cap lines, three dials, a principle, a question for
the SA conversation and two or three upgrades. Settings are listed in the order the dial shows them:
a plain order (cost, size or kind), never best first. Nothing on a table marks the standard setup;
it is marked ★ here only so this page can describe the model. The hints (`public/js/briefs.js`,
440–510 words each) carry every figure in plain English, and no verdicts.

### Connectivity (`network`): Connectivity Solutions Architect

*Problem:* get car data from the track to the factory strategists fast and reliably at every race.
*Caps (Standard):* CapEx $600k, OpEx $700k a year.
*Targets:* round-trip latency 120 ms or less · weekend availability 99.9% or more · FIA compliance.
*Rules on the card:* FIA 5.3: two encrypted tunnels on separate paths. FIA 5.2: car data leaves the
garage by wire.

| Dial | Settings |
| --- | --- |
| Paths to the factory | Two paths + satellite · Two diverse paths · ★ Single tunnel |
| Route to the data centre | ★ Public internet · Private cross-connect · Dark fibre |
| Car data out of the garage | ★ Wired umbilical · Umbilical + edge cache · Garage Wi-Fi |

*Principle:* strategy calls only win races if race data arrives fast and never drops.
*Upgrades:* SD-WAN path steering (+1.5%) · Second cloud on-ramp (+1.2%) · PTP timing sync (+1.0%).

### OEMs (`oem`): OEM Solutions Architect

*Problem:* refresh the hardware this season without blowing the CapEx envelope or the yearly cost cap.
*Caps:* CapEx $3.4M, OpEx $1.9M a year.
*Targets:* performance 2.0× today or more · race-weekend fix time 4 hours or less · lead time 12 weeks
or less.

| Dial | Settings |
| --- | --- |
| Hardware | ★ Last-generation servers · Dell, HPE or Lenovo · NVIDIA DGX, newest |
| How you pay | ★ Buy outright · Lease · As-a-service (Dell, HPE or Lenovo only; DGX falls back to a lease) |
| Race-weekend support | ★ Basic · Next business day · 4-hour, 24/7 |

*Principle:* new hardware only helps if it arrives before the first race and is fixed fast.
*Upgrades:* Firmware and BIOS tuning (+1.8%) · Factory burn-in and pre-staging (+1.5%) · On-site
parts locker (+1.0%).

### Datacenter & Power (`dc`): Datacenter Solutions Architect

*Problem:* house, power and cool the 400 kW cluster so it runs at full speed, inside the cost cap.
*Caps:* CapEx $1.0M, OpEx $1.0M a year, plus facility power against the site's supply.
*Targets:* power and cooling 100% of need or more · PUE 1.30 or less · N+1 backup.
*Rule on the card:* FIA 4.1: race-critical infrastructure needs N+1 power and cooling.

| Dial | Settings |
| --- | --- |
| Where it lives | Cheap-power region (2,000 kW, one grid feed) · ★ Factory server room (300 kW, one feed) · Colo near the factory (1,500 kW, N+1) |
| Cooling | ★ Air · Rear-door water · Direct-to-chip liquid |
| Power setting | Capped at 85% · ★ Standard · Max boost |

*Principle:* chips only run at full speed when power and cooling keep up, with a backup.
*Upgrades:* Warm-water loop tuning (+2.0%) · Free-cooling economiser (+1.5%) · Per-rack power
telemetry (+1.2%).

### CFD Supercomputer (`compute`): CFD Solutions Architect

*Problem:* run the season's aero simulations inside the FIA compute cap, with each design cycle back
the same day.
*Caps:* CapEx $3.6M, OpEx $500k a year, plus cluster power against the 400 kW hall.
*Targets:* 10 or more design cycles a week · compute 100% of the FIA cap or less · nodes kept fed 90%
or more.
*Rules on the card:* FIA 2.4: CFD compute stays inside the allowance. FIA 2.2: GPUs count at their
peak FP64 rate.

| Dial | Settings |
| --- | --- |
| Cluster size | ★ 8 nodes · 16 nodes · 28 nodes |
| Chips | ★ CPU only · Mixed CPU + GPU · GPU heavy |
| Storage | Parallel + flash cache · Parallel file system · ★ Office NAS |

*Principle:* aero gains come from design cycles per week, inside the FIA's compute cap.
*Upgrades:* Compiler and MPI tuning (+2.0%) · Job-scheduler tuning (+1.5%) · Checkpoint-restart on
flash (+1.0%).

**In-zone answers at Standard** (FIT in brackets; the tests require at least two per table):

- Connectivity: two paths + cross-connect + umbilical (95); + edge cache (87); satellite +
  cross-connect + umbilical (87).
- OEMs: Dell/HPE/Lenovo lease + 4-hour (94); Dell/HPE/Lenovo as-a-service + 4-hour (94).
- Datacenter & Power: colo + rear-door + 85% cap (93); colo + liquid + 85% cap (91); and three more
  colo combinations.
- CFD: 16 nodes + CPU + parallel (91); 16 nodes + CPU + flash cache (88); 16 nodes + mixed + parallel
  (84).

**The standard setup** scores 18 (Connectivity: breaks FIA 5.3), 33 (OEMs), 20 (Datacenter & Power:
the factory room cannot power the cluster) and 61 (CFD: too few cycles).

**The questions on the verdict** (one per table, for the conversation with the SA):

- Connectivity: "If this customer's main link dropped at the worst moment, what would it cost them,
  and what would you offer so it never does?"
- OEMs: "When a customer says budget is the blocker, how would you use leasing or as-a-service to
  get new hardware on site in time?"
- Datacenter & Power: "How would you show a customer what their chips lose when power or cooling
  falls short, and why a colo beats building it themselves?"
- CFD Supercomputer: "What is this customer's version of the compute cap, and how would you size a
  cluster to do the most work inside it?"

---

## 6. FIT, scoring and upgrades

### The scenes and seconds found per lap

Every table opens on a live SVG scene (`public/js/scene.js`, CSS animation plus SMIL motion for
packets; no libraries). It is built once and updated in place on every lock, and paused when the
tab is hidden or the device asks for reduced motion. Thumbnails (the verdict, the readout) are still.

| Table | The scene | What reacts |
| --- | --- | --- |
| CFD Supercomputer | An F1 car in a **wind tunnel**, a tunnel display and an "Aero efficiencies found this week" counter | Streamline count follows design cycles; the flow turns smooth once nodes are fed (≥ 90%) and cycles reach 10; downforce arrows grow; the display shows "Lap time −0.xx s"; over the FIA cap a red FIA 2.4 flag flashes and cycles read "not allowed". |
| Datacenter & Power | A hall cross-section with six racks, a PUE meter and a power meter against the kW available | Rack glow follows GPU speed; throttled racks dim and read "GPUs running at 70%"; heat shimmer with air cooling (throttled or boosted); air flow, rear-door strips or liquid loops by cooling; N+1 generators appear at the colo. |
| Connectivity | COTA on the left, the factory on the right, packets travelling between them | Packet speed follows latency ("Strategy call lands in 110 ms"); a second path appears with two paths, a satellite and a third path with satellite backup; packets drop on the public internet or a single tunnel; garage Wi-Fi flashes an FIA 5.2 flag; an edge cache appears in the garage. |
| OEMs | A rack row, a performance bar against 2× today, CapEx and OpEx jars, a support clock and a lead-time calendar | Old servers slide out for current-generation or DGX ones; the bar fills; the jars fill by payment model (buy, lease, as-a-service); the clock reads 72 h, next day or 4 h; the delivery marker moves against the first race. |

**While a team is choosing, the table gives readings, not answers.** A scene never names the setting
of a dial that is not locked yet, and carries one label per **locked** dial (8 words or fewer) with
the seconds that dial found, for example "Liquid cooling: GPUs at 100% (+0.19 s)". The gauges keep
an unlabelled grey mark where the table starts. Only a rule that a locked dial breaks is called out;
the advice that names a setting ("a private cross-connect would fix that") waits for the verdict.

**Seconds found per lap** (`outcomeOf` in `public/js/model.js`), per finished table:

- a cap or FIA breach: **0.00 s, not allowed** ("Over the CapEx cap: the FIA would reject this");
- in the zone: **0.25 + 0.10 × (FIT − 80) ÷ 20**, so 0.25–0.35 s (more spare budget, more time);
- otherwise: **0.20 × progress from the standard setup's FIT towards 80**, so 0.00–0.20 s, with the
  line naming the worst miss ("Latency too high: the strategy call arrives too late");
- plus the upgrade, if the SA added one: **0.02 s per 1%**, so 0.02–0.04 s.

A team's seconds are the sum over its finished tables; a table that is not finished is the standard
setup, 0.00 s. The reference build finds 0.32 + 0.32 + 0.31 + 0.31 = 1.26 s per lap at Standard.

**FIT (0–100)** is one number per board. Each target has a closeness from 0 to 1, where 1 means it is
in its green zone. When every target is in the zone, FIT is 80 plus up to 20 for spare budget (the
average share of each money cap left unused, with half a cap spare earning the full 20). Otherwise FIT
is 70 × the average closeness. **Any cap breach (CapEx, OpEx or power) or FIA breach caps FIT at
40**, so an over-cap board can never score well.

**A table scores the moment its third choice locks.** It earns `round(FIT × 0.275)` table points (up
to 28 per table, about 100 for four tables in the zone). A table that is not finished earns nothing
and races on the standard setup. A finished table can never be changed, and a team that left a table
part-way carries on where it left off.

### Upgrades

When a team's table is finished **and in the zone** (every target met, inside every cap, no FIA
breach), and the team argues its case well in person, the table's Solutions Architect can add **one
upgrade** to that team's design: a real thing a provider or partner adds on top of a sound design
(section 5 lists them). One per team per table, for good. Each is worth **1.0–2.0%**, which adds
0.02–0.04 s per lap to that table: enough to move the ladder, far less than getting a table right.
Every screen that shows the table shows it ("+1.5% · Free-cooling economiser"), and the team's
verdict celebrates when it arrives. Until then an in-zone verdict says "In the zone: make your case
to your Solutions Architect for an upgrade".

### The car

Each table sets one attribute of the team's car (`public/js/car.js`), as a percentage against the
standard car:

| Table | Attribute | What it does in the race |
| --- | --- | --- |
| CFD Supercomputer | **Aero grip** | How fast the car can take corners. |
| Datacenter & Power | **Power** | Acceleration and top speed. |
| OEMs | **Consistency** | How well the car keeps its pace: the standard car loses a little grip and power every lap, a consistent car hardly any. |
| Connectivity | **Pit wall** | The driver's guidance: how early and how accurately the braking cue shows. A weak pit wall shows it late, or for some corners not at all. (The autopilot drives to the same cue, so it brakes earlier the weaker the pit wall.) |

| The table's result | The attribute |
| --- | --- |
| Not played, or not finished | ±0%: the standard car. |
| Finished, in the zone | **+3% to +5%**, rising with FIT (FIT 80 is +3%, FIT 100 is +5%). |
| Finished, off target | **0% to +1.5%**, by how close it came. |
| Not allowed (a cap or FIA breach) | **−3%**, and an **FIA start penalty**: the car is held on the grid after lights out, 1.5 s for one such table, 2 s for more. |
| An upgrade from the Solutions Architect | adds its **1.0–2.0%** on top. |

The hub, the driver's page and the projector show the four attributes as bars, each with its reason
("Aero grip +4.1%: CFD Supercomputer in the zone"). The spread is kept realistic: on autopilot the
best possible car (the best answer at every table, with the largest upgrade on each) finishes the
race **about 7.6% sooner** than the standard car, four in-zone tables without upgrades about 5.8%,
and four breaches about 6% later. The build matters, and so does the driving: a driver who steers
towards the racing line and lifts on the cue is about 4% quicker than the autopilot in the same
car; one who does not steer at all is about 2% slower than it; and one who brakes late crashes and
loses to it.

**A team's score** is its table points plus four times its race points (25, 18, 15, 12, 10, 8, 6,
4, 2, 1 by finishing position **among the teams**). The podium is the first three teams home. The
computer cars that fill the grid are in the race and in the classification, but they take no
points and no step of the podium: a computer car that finishes ahead of a team costs that team
nothing but the place on the road.

---

## 7. The race and the readouts

The race is the Austin 2027 Grand Prix at the Circuit of the Americas: **three laps, about two
minutes**, driven live. The circuit is `cota.js`'s centreline, shortened to a 1,600 m game lap of
about 36 seconds for the standard car, as a road with a width: 11 m of tarmac, a kerb either side,
a run-off strip, then the barrier.

**Before the race** the projector shows:

- the **lap-time ladder**: one car per team, in its colour, as far right as its seconds found, with
  four FIT rings (grey until that table is finished) and its tables done. A car moves and the lanes
  reorder **the moment a third choice locks**. The ladder is the grid: most seconds found starts on
  pole;
- **Latest results**, newest first: "Ru-La-La found 0.31 s at CFD Supercomputer", "Squidward: not
  allowed at OEMs, over the CapEx cap", "Ru-La-La earned an upgrade at Datacenter & Power";
- **the grid**: every team with its car's four bars, whether it has entered and whether it has a
  driver, how many computer cars will join them, and the address drivers type on a phone
  (`<this address>/drive.html`).

**Entering.** Once a team has finished at least one table, its hub shows **Enter the race**, with
the car so far. One confirmation ("This locks your car. Tables you have not finished stay on the
standard setup.") and the team is **On the grid**: the server refuses its further choices. Teams
decide for themselves when they have done as many tables as they can. When the host starts the race,
any team that has not entered is entered with the car it has, so nobody is left out.

**Driving.** One driver per team, on `/drive.html`: from **Drive** on the hub's iPad, or on a phone
by scanning the QR code on the hub or the projector (or typing the address shown beside it) and
tapping the team. The QR code is drawn by a small encoder of our own (`public/js/qr.js`), no library. **Take the wheel** claims the car's seat for that device
(a random token kept in that browser; other devices for that team watch). The driver can give the
seat up before the start, and the host can free it. While waiting, the driver can **practise**.

- **On a keyboard:** **Up** accelerates, **Down** brakes (and, held from a standstill, backs the car
  up, so it can get out of a barrier), **Left** and **Right** steer. **W A S D** do the same, and
  **Space** accelerates. The keys drive the car and never scroll the page.
- **On a touch screen:** a steering pad under the left thumb (slide left and right), and **GO** over
  **BRAKE** under the right thumb (slide down from one to the other). Both thumbs work at once, in
  portrait and in landscape; a touch anywhere else on the screen accelerates too. With one hand, GO
  alone gets a car round: it follows the road by itself.
- **The car is really steered.** Steering sets where the car points relative to the road: hold left
  and it moves left across the road; let go and it runs on parallel to the road, where it is. So a
  driver who never steers still follows every corner, down the middle. The **racing line** (out
  wide before a corner, in to the apex, out wide again) bends less than the road and can be taken
  faster: it is drawn on the road as a green dashed line, and over three laps it is worth about 9%
  against the middle of the road.
- **Every corner has a speed**, set by the car's aero grip and the line being driven. Arrive faster
  and the tyres slide: the car cannot follow the road, drifts to the outside, on to the red and
  white **kerb** (a little grip and speed lost), then the **run-off strip** (a lot of both), then
  the **barrier**.
- **Crashes.** Reaching the barrier at more than about 55 km/h is a crash: sparks, a spin, **CRASH**
  on the screen, the car stopped. Three seconds later it is put back on the tarmac at that point,
  facing the right way, from a standstill: about four seconds lost in all. A crash at more than
  about 145 km/h also damages the **front wing**, which costs 6% of the car's grip to the end of the
  race (the car is drawn with half its wing missing, and the pit wall allows for it). A slow touch
  just stops the car against the barrier: steer away and accelerate, or back out. **Nobody
  retires:** every car carries on to the finish.
- **The braking cue:** a red band on the road where to lift, a countdown, **LIFT**, and which way
  the corner goes. **Lift when it says LIFT and the car brakes for you**; the brake pedal is there
  for everything else. The cue knows the racing line: on it, the moment to lift comes later. How
  early the cue shows, and whether it is on time, is the car's pit wall.
- **A light assist:** near the edge of the road the car is eased back towards it (more firmly for a
  thumb than for a key). It cannot hold a car that is going too fast for the corner.
- The screen shows speed, lap, position and the gap to the next car, and a map of the circuit with
  every car on it. Nothing scrolls, zooms or selects while driving. Camera shake, the spin and the
  red flash of a crash are left out where the device asks for reduced motion. There is no sound.
- **The waiting screen shows the controls for the device in hand**: the arrow keys drawn for a
  keyboard, the thumb pads for a touch screen. **Practise while you wait** is a lap alone.

**The car on screen** is one drawing, made in code (`public/js/f1car.js`, no image files): a
top-down modern Formula 1 car with a long narrow nose, a front wing with endplates, four exposed
wheels, sidepods narrowing to the rear, a cockpit with a halo and a helmet, an engine cover and a
rear wing. The team's colour is the livery and its initial is on the nose. It is the car on the
driver's screen (front wheels turning with the steering, the rear light lit under braking), on the
projector's circuit and ladder, on the grid, the hub, the podium and the readouts. It is no real
team's car. (The wind tunnel at the CFD table keeps its side view.)

**Computer cars.** The teams do not race alone. When the race starts, computer cars fill the grid
to **twelve cars**, and there are never fewer than two: ten teams get two, three teams get nine,
one team gets eleven.

- **Who they are:** invented outfits with a number and a muted livery, drawn like every other car:
  Biscuit Tin GP, Turnip Racing, Lawnmower GP, Soggy Bottom, Plan B Racing, Spare Parts, Wobbly
  Wheel, Gravel Hunters, Late Brakers, Bold Strategy, Pit Lane Pigeons, Teapot Racing. Which of the
  twelve turn up, and how quick each is, follows from the race's start time alone, and is saved
  with the grid: the same saved race always gives the same computer cars and the same result,
  after a restart and on a cloud host too.
- **How quick:** spread evenly from a little slower than the standard car (0 to 2% slower) to
  about the reference build (four tables in the zone, no upgrades: they are 4 to 5.5% faster than
  the standard car, it is 5.8%). A team that gets every table right beats them all even on
  autopilot; a team with the standard car needs a driver to beat more than a few.
- **How they drive:** the same autopilot as a team's car with no driver, each with its own share of
  the racing line. The grid is two files, and each computer car keeps to the side it started on,
  and gets away a moment (0.12 s a slot) after the slot ahead, so the field leaves in order.
- **Where they start:** the three best teams start ahead of every computer car; behind them the
  other teams are spread evenly through the computer cars, the quickest computer car first.
- **In the results:** the timing tower and the full classification show every car, computer cars
  in grey and marked. The podium, the points, the readouts and What we learned are for the teams
  only, by the order the teams finished in among themselves; and each team is told how many
  computer cars it beat ("Beat 7 of 9 computer cars").

**Other cars on the road.** Contact is decided on each driver's own page, for that driver's car
alone; the server referees progress, not contact.

- **A touch:** catch the car ahead and touch the back of it, and the car drops in behind it a
  little slower (2 m/s slower than the car it touched): the place is won by going round. Lean on a
  car alongside and the car is held off it and loses speed for as long as it leans.
- **A crash:** drive into the back of a car 12 m/s (about 45 km/h) or more faster than it is
  going, typically by not braking for a corner the car ahead is braking for, and it is a crash for
  the car that did it: stopped, three seconds, back on the track, as at the barrier. At 25 m/s or
  more it costs the front wing too.
- **Whose doing it is:** a car that is run into from behind loses nothing. A car on autopilot
  (a computer car, or a team's car with no driver) holds its line when a driver catches it; when
  it catches a driver, it goes round. Cars on autopilot make room for each other on the screen.
- **Grace:** no car can be touched for the first four seconds after it may leave its grid slot, or
  for three seconds after it has been put back on the track; and a car that has crashed is not
  there to be hit until it is back.
- **The pit wall watches the road ahead too:** closing fast on a car that is on this car's line,
  it says **LIFT · Car ahead**, in time to brake; lift and the car brakes for you, exactly as for a
  corner. Going round is the other answer. A driver who does neither finds out what contact costs.
- The screen says **CONTACT** for a touch (never in place of LIFT), and **CRASH** for a crash; the
  projector shows a crash from contact as it shows any other.

**The race.** The host taps **Start race** (or the projector's Start race with the race password).
Eight seconds later, after five red lights, it is lights out. A car held by an FIA start penalty
waits its seconds. The projector shows the circuit from above with every car moving live in its
team colour (a white ring means a driver is at the wheel; the computer cars are grey), each with its
name on a plate that is kept clear of the other plates, the lights, and a timing tower with every
car: position, name, driver, autopilot or computer car, the car's four bars, lap and gap. A car that has crashed turns on the spot and smokes, and its line
in the tower says **CRASH** until it is back on the track.

- **No driver, no problem:** a car with no driver at lights out is driven by the autopilot, which
  steers part of the racing line, brakes a little early and never uses all of a corner's speed:
  competent, and beatable. It never leaves the road. A driver whose reports stop for three seconds
  (in the middle of a crash, too) is taken over by the autopilot from where the car was.
- **The finish:** when the first car (a team's or a computer's) has completed three laps, the
  others have 20 seconds to finish; then the race is classified, by finishing time and then by
  distance covered. The projector shows the teams' podium, each step with how many computer cars
  that team beat, and under it the classification of all twelve cars.

**How the live race works.** Each driver's browser simulates its own car with the shared physics
(`public/js/physics.js`: one pure module, a fixed 1/60 s step, deterministic; the car is placed in
track coordinates, its distance along the centreline, its position across the road and its heading
relative to the road) and reports its distance, its speed, where it is across the road and whether
it has crashed four times a second; the answer to a report is the live race, so a driver needs no
second request. The projector and spectators read the same small snapshot a few times a second
and glide the cars between readings. None of this touches the saved game or its version: only the
grid (the teams' cars and the computer cars), the start and the final classification are saved. A
computer car needs no reports: it is where its own run puts it, and each screen works that run out
for itself from the saved grid. The server works the runs out once per race, two cars per request,
and keeps them in memory; if it loses them (a restart, a cloud host waking) it works them out again
the same way. The server keeps the official clock and
checks every report: the seat's token, a car on the grid, forward progress, and a ceiling on how far
that car could possibly have got (its autopilot run played 10% faster, plus 25 m; a perfect drive
is about 6% faster). The position across the road and the crash are bounded and optional: the
server referees progress, not contact, and a crash costs only the driver who reports it. Because every
car's autopilot run follows from its saved grid entry alone, the race still classifies correctly if
the server loses its live snapshot mid-race (a restart, or a cloud host putting the game to sleep).

**A slow or busy screen.** The car keeps time with the clock, not with the screen. However few
frames a device draws (an older iPad, a phone busy with something else), each frame steps the car
through every sixtieth of a second since the last one, with the driver's hands as they are now: the
car covers the same road in the same time at 6 frames a second as at 60, a crash lasts its three
seconds, and the server gets the same reports. The other cars are measured where they are at each
of those steps, not where the last frame drew them. Only a page that was really away for more than
a second (a locked phone, a tab in the background) is treated differently: in the race the
autopilot drives the car for the time the page missed, and practice carries on from where it was.
The page sets the game's clock by the server's answers, and an answer it got round to late never
sets that clock back.

**Each readout** shows:

- one line: "You found 1.26 s per lap and started P1; you finished P2 of 10 teams, and beat 2 of 2
  computer cars.";
- the seconds found, the finishing position among the teams, the computer cars beaten, the grid
  position and the race time (driven, or on autopilot), and the points;
- **the car you built:** the four bars, and one line on it ("Your CFD Supercomputer result gave you
  the best aero grip on the grid");
- each table's final scene thumbnail with its seconds, FIT and one line (*Finished in the zone*,
  *Finished, off target*, *Finished, but not allowed*), or *Not played* in grey;
- **What went well:** 2–3 lessons achieved (each finished in-zone table says why it matters);
- **What you could have done differently:** 2–3 suggestions, each naming the dial, the better
  setting, the seconds and FIT gain, why it matters and how a provider helps.

Readouts are at `/race.html?team=<id>` and are listed in the host controls, for the teams only.
Once the host taps **Show readouts**, the projector cycles through every team every 20 seconds and ends on **What we
learned**: the four principles, each with how the room did ("6 of 9 teams finished in the zone").
Tap a team, or What we learned, in the chooser to hold it.

---

## 8. Running an event

**Requirements.** Node.js 18 or newer. There are no npm packages: do not run `npm install`.

**On one computer.** [Run it on the day](#run-it-on-the-day), at the top of this page: double-click
`start.command` (Mac) or `start.bat` (Windows). Each finds Node (the Mac one also looks in nvm),
checks it is version 18 or newer, starts Podium on this computer only and opens
`http://localhost:8080/`; if Podium is already running it just opens the browser. Both set
`NODE_USE_SYSTEM_CA=1`, so Node trusts the certificates the computer trusts (an office network that
inspects HTTPS re-signs them). From a terminal: `npm start`.

**On Wi-Fi for iPads.**

```bash
npm run start:lan            # the host PIN is the default unless HOST_PIN is set (section 3)
```

The line starting `iPads` gives the room address, for example `http://192.168.1.20:8080/`. Every
device must be on the same network. If the background service (section 9) is running, stop it first:
`launchctl bootout gui/$(id -u)/com.podium.server`.

Lock each iPad to its table page with **Guided Access** (Settings → Accessibility → Guided Access,
then triple-click the side button).

**On the day.** There is no setup step. Open each iPad on its table page and the projector on
`/race.html`; teams add themselves as they sit down. Each Solutions Architect opens `/host.html` on
their own phone and signs in with their table. Start the timer if you want one. Towards the end,
tell the teams to enter the race from their hub and to pick a driver; start the race when the room
is ready.

### Linked games: several computers, one event

Venue Wi-Fi cannot always be trusted, so each table can run its own copy of the game on its own
laptop, **linked to one main host**. Teams play against the laptop in front of them, which answers
at once whether the network is there or not. Everything they do (the team, each locked choice, each
finished table, each upgrade, entering the race) goes to the main host within a moment when the
link is up, and catches up by itself after it has been down. The main host is where the event is
run: its Projector shows the ladder and the race, its Host controls run the timer and start the race.

**The main host** is either the hosted game on Cloudflare (`https://podium.<subdomain>.workers.dev`,
[HOSTING.md](HOSTING.md)) or one laptop on the room network started with `npm run start:lan` (its
address is the `iPads` line it prints, for example `http://192.168.1.20:8080`).

**Linking a computer.** The main host's address comes from, in this order:

1. the `MAIN_HOST` environment variable (`MAIN_HOST=https://podium.example.workers.dev npm start`);
2. the file `main-host.txt` in the Podium folder: the first line that is not a `#` comment. It is in
   the repository, empty. Put the address in once, on GitHub, and every copy downloaded after that
   is linked with nothing to set up;
3. the field under **Host controls → Main host** on that computer (host PIN), saved with its game:
   for a last-minute address on the day. It is offered only when neither of the first two sets one.

The address must start with `https://` or `http://` and hold no user name or password; only its
host is kept, and nothing but that host's `/api/state` and `/api/sync` is ever asked for. With no
address the game runs on its own, exactly as before.

**Never silent.** A pill in the corner of every screen of a linked (or linkable) computer says how
the link is doing; tap it for a sentence more. The launcher window says the same in words when the
link changes.

| The pill says | It means |
| --- | --- |
| Linked to the main host: up to date | Everything done here is on the main host. |
| Linked: 3 changes waiting to reach the main host | They are being sent now (or the main host asked this computer to wait a moment). |
| Main host not reachable: playing on this computer, 3 changes will catch up | Carry on. The changes are saved here, across a restart too, and go up in order when the main host answers. |
| Main host's certificate not trusted here: playing on this computer | An office network that inspects HTTPS re-signs certificates. Start Podium with `start.command` or `start.bat` (they tell Node to trust the computer's certificates; this needs a current Node.js LTS), or use another network. Certificate checks are never turned off. |
| Main host address is not a Podium main host: playing on this computer | The address is wrong, redirects elsewhere, is itself a linked computer, or runs an older Podium. The sentence under the pill says which. |
| Not linked: results stay on this computer | No address is set. |
| Main host: 3 linked computers send their results here | This laptop is the main host. |

**How it behaves.**

- **Local play never waits.** A tap is answered by the computer it was made on. If the main host
  cannot be reached, play carries on and the changes wait in the saved game.
- **Both ways.** Every few seconds a linked computer takes the main host's game: all teams and their
  results (so the hub, the ladder position and Choose your team are right everywhere, and a team
  added at one table can pick itself at the next), the budget level, the timer and the phase. The
  main host's times are told in each computer's own clock, so a countdown shows the same time left
  on a laptop whose clock is wrong.
- **The main host is the authority and believes nothing.** A change from a linked computer goes
  through the same checks as a tap on the main host itself (the name rules, ten teams, a setting
  that exists on that table, one tap per dial, a finished table, an entered team, the timer). The
  main host works out every result, FIT, seconds and position itself from the choices: a linked
  computer never sends a score, and one that did would be ignored.
- **The same dial locked differently on two computers** while they were apart: the first to reach
  the main host stands. The other computer adopts it and says so on screen for a few minutes
  ("Cooling: another computer locked "Direct-to-chip liquid" first, so that choice stands.").
- **The same team name on two computers** (whatever the capitals) is one team. The second computer
  follows it to the first one's id, so the device that typed it carries on as that team.
- **An eleventh team**, a choice after time is up, or anything else the main host refuses is undone
  on the computer it was made on, with the reason on screen. So a change made on a laptop that was
  cut off, and delivered only after the timer ran out or the race started, does not count.
- **Rename, remove, the budget level, the timer, the race, Clear the race and Restart are the main
  host's.** On a linked computer Host controls says so, links to the main host and does not offer
  them; the server refuses them too. Removals and restarts flow down and cannot be undone by a
  laptop that was away: a restart gives the game a new id, and a laptop still holding the old game
  drops what it was waiting to send and joins the new one; a removed team's id is remembered, so
  even its creation sent again is refused.
- **Upgrades** added by a Solutions Architect on a linked computer (the PIN is checked there as
  ever) are sent on with that computer's own Solutions Architect PIN, in the request's header, read
  when it is sent and stored nowhere. **A main host with its own PINs needs the linked computers
  started with the same `HOST_PIN`, `LEADER_PIN` and `RACE_PIN`**; otherwise the upgrade is undone,
  the screen says why, and that computer offers no more upgrades until it is restarted.
- **The race runs on the main host.** Entering the race on a linked computer reaches the main host.
  **Drive**, the QR code and the address on a linked hub lead to the main host's `/drive.html`
  (a phone could never reach a laptop's `localhost` anyway, and a race read four times a second is
  not something to pass through a second server). A linked computer's projector shows the ladder,
  says where the race is while it runs, and shows the podium and the readouts when the main host has
  classified it. If the link is down, the hub says the main host cannot be reached and points to a
  phone instead of opening a page that would not load; a driver whose own connection drops is told
  so on the driving screen, and the autopilot holds the car.
- **A computer that already holds teams when it is first linked** sends them: the main host merges
  by name. Restart a laptop that was used on its own for a rehearsal before linking it, or remove
  the extra teams on the main host.
- **If the main host is lost for good**, unlink one linked laptop (Host controls → Main host →
  Unlink, or empty `main-host.txt`), start it with `npm run start:lan` and point the others at it:
  it keeps the whole game, and the others carry on with it, waiting changes included.

**How it works, and why.** Everything a team can do is a fact that is written once and never
changes: a team exists, a dial is locked to a setting, an upgrade was added, a team entered. A
linked computer keeps the facts the main host has not confirmed in its saved game
(`sync.queue`, at most 400) and sends them, 40 at a time, to `POST /api/sync` on the main host,
which applies each through the public routes' own checks and answers with its whole game. Applying
a fact twice changes nothing, so a batch sent again after a lost answer is harmless and no sequence
numbers are needed. The linked computer then rebuilds its game as the main host's, with its own
unconfirmed facts replayed on top through the same checks: one rule covers conflicts, merges,
removals and restarts. Team ids made on a laptop are random, so a team is the same team on every
computer without renaming. When nothing is waiting, a linked computer asks the main host's
ordinary `GET /api/state?since=…` every 2.5 seconds, which answers "nothing new" before any work is
done; it slows to every 10 and then 30 seconds on a game where nothing has changed for a while, and
backs off to 20 seconds when the main host does not answer. The loop that does this (`link.mjs`,
the only code with a timer and an outgoing request) is started by `node server.mjs` and nowhere
else, so the hosted game can be a main host and can never start linking.

**Rehearsal checklist.**

- [ ] The host PIN opens the host controls, and with a table chosen opens that table's SA view.
- [ ] Four iPads on their table pages, each showing **Add your team**. A test team added on one iPad
      appears in the list on the others.
- [ ] Projector on `/race.html`, showing "No timer" and the lap-time ladder as teams appear.
- [ ] One table rehearsed: Add your team → mission card → three taps (Locked 3 of 3) → the verdict →
      on the SA's phone, **Add upgrade** → the upgrade appears on the team's verdict → Next table.
- [ ] If you want a countdown: **Start timer**, then **Reset timer**, tried once.
- [ ] One race rehearsed: **Enter the race** on a hub → **Drive** → **Take the wheel** on a phone →
      **Practise** → **Start race** from the host controls → five lights → drive three laps → the
      podium → **Show readouts** → **Clear the race**.
- [ ] **Start race** also tried from the projector (the race password is the host PIN).
- [ ] With several linked computers: each shows **Linked to the main host: up to date**; a test team
      added on one appears on the main host's Projector and in the list on another; the main host's
      Host controls open.
- [ ] **Restart the experience** before the doors open (on the main host, with linked computers), so
      the game is empty.
- [ ] Laptop on power, with sleep disabled.

---

## 9. Background service and public tunnel

**Background service (macOS).** A LaunchAgent (`com.podium.server`) starts Podium at login on port
8080 and restarts it within about two seconds if it stops.

```bash
sh scripts/install-service.sh                                        # install; HOST_PIN=… LEADER_PIN=… RACE_PIN=… in front to change the PINs
launchctl kickstart -k gui/$(id -u)/com.podium.server                # restart
launchctl bootout gui/$(id -u)/com.podium.server                     # stop until next login
sh scripts/uninstall-service.sh                                      # remove, keep the game
```

The PINs are written into the LaunchAgent plist, which only your user can read.

**Data.** The game is saved to `data/state.json` after every change, so restarts keep it. Logs go to
`data/logs/`. Set `DATA_DIR` to store the game elsewhere. Back up `data/state.json` before an event.
An unreadable save is renamed `state.json.damaged-<time>` and a blank game starts. **Older saves
migrate on load:** teams, their choices and the timer are kept; a table whose three dials hold a
choice counts as finished, whatever its old review status; queues, pitches, availability, reviews,
attempts, "last time" picks and read-brief flags are dropped; and a race saved by an older version
cannot be shown by this one, so it is cleared exactly as **Clear the race** would (play reopens,
untimed, and the race can be run again). A race in today's format is kept, in progress or finished. Saves from the old six-table game load into the four-table
game, keeping only valid choices.

**Public tunnel for testing.** A Cloudflare Quick Tunnel gives a temporary HTTPS address with no
account. It needs `cloudflared` (`brew install cloudflared`).

```bash
sh scripts/install-tunnel.sh      # install and start com.podium.tunnel
sh scripts/tunnel-url.sh          # print the current https://….trycloudflare.com address
sh scripts/uninstall-tunnel.sh    # remove it
sh scripts/start-tunnel-window.sh # fallback: run it in a Terminal window
```

The tunnel uses HTTP/2 over TCP 443 (`PODIUM_TUNNEL_PROTOCOL=quic` switches to QUIC). Its runner
lives in `~/Library/Application Support/Podium/` and its log in `~/Library/Logs/Podium/tunnel.log`,
because macOS stops LaunchAgents from reading `~/Documents`. **The URL changes whenever the tunnel
restarts.** Anyone with the URL can add a team and play, so share the URL only with the people
testing or playing, set your own PINs for anything public (section 3), and restart the experience
afterwards.

### Cloud hosting

For **one address that never changes and does not need this laptop**, Podium runs on Cloudflare: a
Worker serving `public/` as static files, with one Durable Object that runs this same server and
keeps the game. [HOSTING.md](HOSTING.md) has the click-by-click setup:

- **from any browser, no laptop:** create a Cloudflare API token, add it and the account id as two
  repository secrets on GitHub, and run the **Deploy to Cloudflare** workflow from the Actions tab.
  After that, every push to `main` deploys by itself;
- **or from the laptop:** `npx wrangler login` once, then `npm run deploy:cloud`.

The address is `https://podium.<your-account-subdomain>.workers.dev`. The game is kept across updates
and idle periods; it fits Cloudflare's free plan for a session a day (HOSTING.md, section 7, has the
limits and what happens when one is hit). With no secrets set the hosted game uses the same event
PIN as the laptop; `wrangler secret put HOST_PIN` (and `LEADER_PIN`, `RACE_PIN`) sets your own.
`npm run dev:cloud` runs the hosted version locally. The older container files (`Dockerfile`,
`render.yaml`, `fly.toml`) are still in the repository, not deployed. The laptop, the background
service and the tunnel above keep working as they are.

---

## 10. Troubleshooting

| Symptom | Fix |
| --- | --- |
| "Podium needs Node.js", or `node: command not found` | Install the LTS version from [nodejs.org](https://nodejs.org) with the default options, then start again. `start.command` also finds nvm. |
| macOS will not open `start.command` | It was downloaded, so macOS asks first: right-click → **Open**, or **System Settings** → **Privacy & Security** → **Open Anyway**, or in Terminal `sh start.command` from the Podium folder. If Terminal asks to access the folder, allow it. |
| Windows shows "Windows protected your PC" | **More info** → **Run anyway**. `start.bat` only starts Node in this folder. |
| `start.bat` says it only works inside the unzipped folder | It was run from inside the ZIP. **Extract All** first, then run it from the new folder. |
| Port 8080 in use | If it is Podium, a second start just opens the browser. Otherwise close the other program or restart the computer; or use another port: `PORT=8181 npm start` (Mac: `PORT=8181 sh start.command`; Windows: `set PORT=8181` then `start.bat`, in a Command Prompt). On a Mac, `lsof -nP -iTCP:8080 -sTCP:LISTEN` shows the program. |
| "Podium needs its server" | An `.html` file was opened as a file. Use `http://localhost:8080/`. |
| The pill says "Main host not reachable" | Carry on playing: the changes wait here and go up by themselves. Check this computer's network; the pill's second line names the main host it is trying. |
| The pill says "Not linked" on a computer that should be linked | No address is set: put it in `main-host.txt` (and start Podium again), or type it under **Host controls → Main host**. |
| "This computer is linked to a main host: the timer, the teams, the budget, the race and restart are run from there" | That is how linked games work: open the main host's Host controls (the Main host panel has the link). |
| A note says the main host did not take a change | Another computer locked that dial first, the timer had run out, ten teams were already in, or the host removed the team. The note says which; the screen now shows what the main host holds. |
| "The main host did not accept this computer's Solutions Architect PIN" | The main host has its own PINs. Start this computer with the same `HOST_PIN`, `LEADER_PIN` and `RACE_PIN`, or add the upgrade on the main host. |
| "Reconnecting to the game server" | The server is restarting. It recovers on its own. |
| An iPad shows no teams | Nobody has added one yet. Type a name under **Add your team** and tap once. |
| "There is already a team called …" | That name is taken (capitals do not count). Tap the team in the list, or choose another name. |
| "All 10 team places are taken" | Ten teams is the limit. The host can **Remove** one in the host controls. |
| "Too many new teams from this device" | One address added 30 teams in ten minutes. Wait a few minutes, or tap an existing team. |
| An iPad shows another team's hub | The last team did not switch. Tap **Switch team** (top right of the hub, or the end of the strip). |
| The header says "No timer" | That is the default: play is open and nothing expires. The host can **Start timer** in the host controls. |
| "Time is up" on an iPad | The timer reached zero. Finished tables count; the host can **Start timer**, add minutes or **Reset timer** to reopen play. |
| "Your car is on the grid" | The team has entered the race: its car is locked. Only the host's **Clear the race** releases the grid. |
| "The race has run: decisions are locked" | The host can **Clear the race** to reopen play. |
| "Another device is already driving for this team" | One driver per team. The driver can **Give up the seat**, or the host can **Free seat** in the grid panel, before the start. |
| Grey cars in the race that are nobody's team | Computer cars: they fill the grid to twelve, race on autopilot, and take no points and no step of the podium. Each team's result says how many of them it beat. |
| "A computer car drove into me" | A car on autopilot holds its line when a driver catches it, and goes round a driver it catches; a car that is run into from behind loses nothing. A driver who drives into the back of a car loses speed, or crashes if much faster than it. |
| A car is not moving in the race | Its driver is not accelerating: **Up** (or Space) on a keyboard, **GO** on a touch screen. If it says **CRASH**, it is back in three seconds; if it says **BARRIER**, steer away and accelerate, or hold Down (BRAKE) to back out. If the driver has gone, the autopilot takes the car after three seconds. |
| No thumb pads on a phone | They appear on a touch screen, at the first touch. On a laptop the arrow keys drive. |
| The driver's car jumps ahead after the phone was locked | The page was asleep: the autopilot drove the gap, as the server's did. |
| "Wrong PIN" / "Host PIN required" | The field wants the host PIN. Whoever installed Podium has it (section 3); it is not shown on any screen. |
| The budget level will not change | A dial is already locked somewhere. **Restart the experience** returns to Standard and reopens the choice. |
| "That choice is locked" / "This table is finished" | One tap decides a dial, and three decide the table. Nothing reopens them: that is the game. |
| No **Add upgrade** on a team | The table is not finished, is not in the zone (the card says why), is already upgraded, or the race has run. |
| "Too many failed PIN attempts" | Ten wrong PINs from one address in five minutes lock it out for five minutes. |
| Tunnel shows Cloudflare 530 / 1033 | `tail -40 ~/Library/Logs/Podium/tunnel.log`; re-run `sh scripts/tunnel-url.sh` (the URL may have changed); re-run `install-tunnel.sh`. |

---

## 11. Code and API

```text
start.command, start.bat  the launchers: double-click to run on a Mac or on Windows (Run it on the day)
server.mjs               Node HTTP server: static files, JSON API, state, persistence, both sides of linked games (no dependencies)
link.mjs                 linked games: the loop on a linked computer (the only timer and outgoing request; only node server.mjs loads it)
main-host.txt            the main host every downloaded copy is linked to: one address on one line, or none
wrangler.jsonc, cloud/   Podium on Cloudflare: Worker, Durable Object store, Fetch adapter, deploy and check scripts (HOSTING.md)
Dockerfile, render.yaml, fly.toml, deploy/   the container alternative, not deployed (HOSTING.md, section 13)
public/index.html        landing page            public/station.html   team hub and table iPad
public/host.html         host controls / SA view  public/race.html     projector: ladder, grid, live race, readouts
public/drive.html        the driver's page
public/js/catalog.js     tables, mission cards, targets, caps, dials, upgrades, questions, budget levels (the game data)
public/js/model.js       boardFor(): gauges, cap bars, FIA chips, FIT, seconds found; finished tables, upgrades, standings, betterSetup()
public/js/scene.js       the live scenario per table (wind tunnel, hall, data path, rack row) and its labels
public/js/board.js       the board (scene, SVG gauges, cap bars, FIT ring, dials), shared by the table and the readout
public/js/station.js     the team's screen: choose or add a team, the hub, the table, the verdict, the hint drawer
public/js/briefs.js, briefview.js   the four hints (situation, wants, rules, decisions, provider, words to know)
public/js/session.js     the phase (open, play, paused, ended, race, readout) and the countdown: the single source
public/js/car.js         the car: one attribute per table, from its result and any upgrade
public/js/track.js       the circuit: cota.js's centreline as a road with a width (tarmac, kerb, run-off, barrier), and the racing line
public/js/line.js        the racing line as data (track.js works it out; a test checks the two agree)
public/js/physics.js     the race's physics: one pure fixed-step simulation of a steered car (the driver, the autopilot, the server's checks, the tests)
public/js/f1car.js       the car, seen from above: one drawing in code for the canvas and for SVG
public/js/raceday.js     the grid and its computer cars, the official view of each car, the checks on a driver's reports, the classification
public/js/drive.js       the driver's page: the keys and the thumb pads, the canvas, the braking cue, crashes, the reports
public/js/carview.js     the car's four attributes as bars (hub, driver, projector, readout)
public/js/qr.js          a small QR code encoder for the driver's address (byte mode, level L, versions 1–5)
public/js/linkwords.js   the words for the link to a main host: one wording for the pill on every screen and the launcher window
public/js/report.js      the podium, each team's readout and What we learned
public/js/host.js, raceview.js, readoutview.js, podium.js, cota.js, ui.js
scripts/                 macOS service and tunnel helpers
tests/                   node:test suites, and a fixture: a save written by the server before the simplification
```

The browser and the server share the same ES modules, so the board an iPad shows is exactly the
board the server scores. State is one JSON document; every change increments `version`, and clients
poll `GET /api/state?since=<version>&game=<id>` once a second, slowing down by themselves when
nothing has changed for a minute or more. Nothing runs in the background: the timer expires from the
clock when the next request arrives. All persistence goes through one store: `createApp({ store })`
with `load()` and `save(state)`, which is `fileStore` in `server.mjs` on the laptop and the Durable
Object's storage on Cloudflare (`cloud/store.mjs`). Importing `server.mjs` starts nothing; only
`node server.mjs` opens a port.

**The state.** `{ id, version, settings: { budget, stations }, clock, readout, teams, teamSeq, race,
recent, seats, sync }`. `sync` is the bookkeeping for linked games and is never sent to a browser:
`{ host, via, game, full, queue, moved, notes, refs, gone }` (the address typed into Host controls
and the one the link was last made through; the main host's game this computer is in step with;
whether everything is still to be sent; the changes waiting; teams that turned out to be another
computer's; notes for the screen; and, on a main host, the ids of merged and of removed teams).
What a browser gets instead, on a computer that can be linked, is `link: { host, source, editable,
status, detail, pending, later, pinRefused, moved, notes, game }`; a hosted game has neither. A team is `{ id, name, color, choices, touched, finished, upgrades, entered }`:
`choices` holds one setting per locked dial; `finished[table] = { at, fit, seconds, status, inZone }`
is written when the third dial locks; `upgrades[table] = { id, gain, at, by }`; `entered` is null or
`{ at, by }` once the team is on the grid. `recent` is the 12 newest `{ at, team, station, kind,
text }` for the projector's ticker (`kind` is `found`, `blocked` or `upgrade`). `seats[team] =
{ hash, at }` records who holds each car's driving seat: the hash of a token only the driver's
browser has. `race` is null, or `{ format, startedBy, startsAt, grid, result }`: `startsAt` is lights
out; a team's `grid` entry is `{ id, name, color, slot, seconds, points, done, car: { aero, power,
consistency, pitwall }, hold }` and a computer car's is `{ id: "n1"…, npc: true, name, number, color,
slot, car, hold, share, bias }` (its line: the share of the racing line it uses and the metres it
keeps to its side of it); `result` is null until the race is classified, then `{ finishedAt,
classification: [...] }` with a row for every car: `{ id, position, grid, time, gap, laps, dist,
driver }` and, for a team, `teamPosition`, `racePoints`, `beat` and `npcs` (its place among the
teams, the points for it, and how many of the computer cars it beat), or for a computer car `npc:
true` and `racePoints: 0`. `format` is 4; a race saved in format 3 (before there were computer
cars) is brought up to it on load, and any other is cleared. The live race (each driver's last
report, each car's autopilot run) is kept in memory only.

**Routes.** Host routes need the header `x-pin: <HOST_PIN>`. SA routes need `x-pin: <LEADER_PIN>` and
`x-station: <table>`, and the host PIN works for any table. A PIN travels only in that header or in
the JSON body of a login or race request: never in an address, a response or a log line. PINs are
compared in constant time, and failed attempts are rate limited per client IP (`CF-Connecting-IP`
behind the tunnel, and on Cloudflare). Team routes need no PIN; entering the race and seat changes
are limited to 60 a minute per address, and a driver's reports are bounded by the seat's token, the
clock and the physics. In a container, `HOST` sets the
address to listen on and `TRUST_PROXY` names the proxy whose header gives the client IP
([HOSTING.md](HOSTING.md), section 11); a forwarded-address header from anywhere else is ignored.

| Route | Purpose |
| --- | --- |
| `GET /api/state`, `GET /api/health` | Read the game; health includes the phase. |
| `POST /api/login` | `{pin, station?}` → `{role: "host" \| "architect", station?}`. With a table it signs in that table's SA; without one, the host. |
| `POST /api/teams` | No PIN. `{name}` → `201 {team}`: a team adds itself. `400` for an empty or over-long name, `409` for a duplicate name, a full game (10 teams) or once time is up or the race has run, `429` past 30 new teams per address in ten minutes. |
| `POST /api/teams/<id>/choices` | No PIN. `{station, choices: {dial: setting}}` locks one dial at a time. Refused (`409`) for a dial already locked, a finished table, or once time is up or the race has run. The third lock finishes the table: the answer carries `finished`. |
| `POST /api/architect/upgrade` | `{station, team, upgrade, by?}`: add one upgrade. `409` unless the table is finished, in the zone and not upgraded yet, or once the race has started. |
| `POST /api/host/timer` | `{action: start \| pause \| resume \| add \| reset, minutes?}`. `start` takes 1–120 whole minutes (default 40); `add` takes whole minutes, negative to remove; `reset` returns to no timer. Refused once the race has run. |
| `POST /api/teams/<id>/enter` | No PIN. Enter the race: locks the team's car. `409` with no finished table, or once the race has started. |
| `POST /api/teams/<id>/seat` | No PIN. `{action: "claim"}` → `{token}` for the first device (`409` if another holds it); `{action: "release", token}` gives it up. `409` from lights out. |
| `POST /api/host/seat` | `{team}`: the host frees a seat before lights out. |
| `POST /api/host/race` | Start the race on the host PIN. Ends play, enters every team, saves the grid; lights out is 8 seconds later. |
| `POST /api/race/run` | Start the race from the projector: `{password}`, where `password` is the race password. |
| `GET /api/race/live` | The live race: `{ now, on, done, startsAt, cars: [{ id, d, v, f, m, l?, x? }] }` (distance, speed, finishing time, `d`river or `a`utopilot; for a driven car `l`, metres across the road, and `x: 1` while it is crashed). Never saved, never moves `version`. |
| `POST /api/race/report` | No PIN; the seat's token. `{team, token, d, v, ft?, l?, x?}`: the driver's distance and speed, the finishing time once finished, and optionally where the car is across the road (within the barriers) and whether it has crashed (0 or 1). Answers the live race. `403` without the seat, `422` for a report the car could not have made, `409` when no race is running. A page that sends only `d` and `v` still races. |
| `POST /api/host/readout`, `POST /api/host/unrace` | Show the readouts (once the race is classified); clear the race, release the grid and reopen play with no timer. |
| `POST /api/host/team` | `{team, action: rename \| remove, name?}`. Refused once the race has run. |
| `POST /api/host/budget` | `{budget: tight \| standard \| generous}`. Refused once any dial is locked. |
| `POST /api/host/reset` | Restart with an empty, open, untimed game. |
| `POST /api/sync` | No PIN (an upgrade in it needs `x-pin`). Linked games, the main host's side: `{ game, ops }`, at most 40 changes, each `{op: "team", ref, name}`, `{op: "lock", team, station, key, value}`, `{op: "enter", team}` or `{op: "upgrade", team, station, upgrade, by?}`. Each goes through the public routes' checks; anything else in the request is ignored. Answers `{ ok, known, results, later, state }`: one result per change (`{ok: true, team?}` or `{ok: false, error, kind?}`), `later` when a limit says to send the rest again, and the whole game. `known: false` (nothing applied) when `game` is not this game's id; `400` for a request that is not well formed; `409` on a computer that is itself linked. |
| `POST /api/host/link` | `{host}`: link this computer to a main host, or unlink it (`""`). `400` for an address that is not an http(s) address without credentials; `409` on a hosted game, or where `MAIN_HOST` or `main-host.txt` sets the address. |

On a linked computer the routes that run the event (`/api/host/team`, `budget`, `timer`, `race`,
`seat`, `readout`, `unrace`, `reset`, `/api/race/run`, `/api/race/report` and a team's `seat`)
answer `409` with `mainHost`, and `GET /api/race/live` answers `{ on, done, elsewhere }`. Teams made
on a computer that can be linked have ids like `x4k9q2ma`; a hosted game numbers them `t1`, `t2`.

Removed with the old pitch-and-approve flow (all answer `404`): `/api/architect/pitch`, `/decide` and
`/availability`, `/api/host/queue`, `GET /api/presence`, and the team actions `call`, `brief`,
`checkin`, `checkout`, `presence` and `sim`.

---

## 12. Tests

```bash
npm test
```

The suites (`node:test`, no dependencies) cover:

- **Catalog and model:** 4 tables × 3 dials × 3 settings, the word limits (problem ≤ 20 words, setting
  ≤ 12, why/how ≤ 18), neutral option wording with no marker of the standard setup and the best
  answer not always in the same place, the hints stripped of verdicts, FIT (a cap or FIA breach caps
  it at 40), at least two in-zone answers per table inside the caps, the standard setup out of the
  zone everywhere, the budget level moving the cap lines, finished tables and upgrades in the team
  total, the closest better setup, and What we learned.
- **Race** (no browser, no server): the circuit as a road with a width, and the racing line (kept
  as data, checked against the function that works it out); the physics (a fixed step, the same
  hands giving the same race to the last digit, a lap completes, three laps in 90–120 s); steering
  moving the car across the road and no steering following it; the racing line faster than the
  middle; the kerb and the run-off strip slowing the car, and the assist easing it back from the
  edge; a car too fast for a corner sliding to the outside; a fast barrier hit being a crash and a
  slow one not, the crash's cost, the car put back on the tarmac, a damaged front wing, reverse
  from a standstill, and a driver who never lifts still finishing; each attribute alone helping
  and a breach hurting; the best possible car 6–8% faster than the standard car on autopilot, a
  car driven on the keys a few per cent faster than its own autopilot, one with no steering slower
  and a clumsy one losing to it (printed as `[race]` lines); the braking cue, the racing line and
  the pit wall; the car's attributes from every table result; the grid; the official view of a car
  (autopilot, driver, a driver who drops); the checks on a driver's reports, with and without the
  lateral position and the crash flag; the end of the race, the classification, the podium and the
  readout; computer cars (how many for 1, 3, 5 and 10 teams, where they start, invented names and
  muted liveries, their pace from a little under the standard car to just under the reference
  build, the same cars again from the same start time, each on the road for three laps); the
  results with computer cars (every car classified, the teams ranked among themselves, the points
  and the podium theirs alone, "Beat 2 of 3 computer cars"); contact between cars (a touch, a
  crash, leaning on a car alongside, a car run into from behind losing nothing, the grace after
  the start and after a recovery, a crashed car not there to be hit, cars a lap apart, a whole
  race stuck behind a slower car); the pit wall's warning of a car ahead (in time, and lifting on
  it keeps the cars apart); and a full grid of ten teams and two computer cars.
- **Server:** a new game open with no host action, teams adding themselves (name checks, duplicates,
  the 10-team limit, the per-address limit), the timer (start, pause, resume, add, reset, expiry), the
  host PIN on every host and SA route and in no response, choices with no brief step, one-tap locks,
  the third lock finishing and scoring the table, a finished table refusing changes, the SA upgrade
  rules, the capped ticker, the removed routes answering 404, entering the race, the driving seat,
  the race from the host's start to a classification that is saved once (the live race never
  touching the saved game), twelve cars on the grid for one team and for three, the computer cars
  saved with the grid and exactly where they were after a restart, no seat and no reports for a
  computer car, a driver's reports and finish, a live snapshot lost mid-race, the teams' points and
  the computer cars each beat, a race saved before there were computer cars brought up to date
  and hostile computer cars in a save refused, clearing the race, rate limiting, persistence, migration of older saves (from a fixture written by the
  server before the simplification), a damaged save, and static-file safety.
- **QR:** the Reed–Solomon codewords against a published example, the symbol's fixed patterns, and
  a small decoder that reads every size of symbol back.
- **UX:** one vocabulary (Mission, Seconds found per lap, FIT, In the zone, the standard setup…),
  scene labels of 8 words or fewer across every dial combination, no retired product names, no tiers
  or old score bands, dead modules removed, the phases, the landing page, the driver's page (one
  control, no scrolling or zooming, the shared physics), and the host PIN appearing in no file under
  `public/` and exactly once in this README.
- **Launchers:** this page opening with the three-step quick start (the ZIP link, both launchers,
  no PIN value); `start.bat` stored with Windows line endings and plain ASCII, with the same port
  and health check as `start.command`, and its two Node one-liners run for real; `start.command`
  executable in git, run for real from a folder with spaces in its name (it starts the game and
  opens the browser, and a second run only opens the browser); and the server opening the browser
  itself when a launcher asks.
- **Linked games** (plain Node; a main host and its linked computers wired together with a stand-in
  for `fetch`: no network, no ports, no timers): the address and where it comes from; a team and a
  finished table reaching the main host, scored there, and then another computer; changes made
  offline kept across a restart and delivered once, in order; a conflicting lock (the main host's
  stands, the other computer adopts it and says so); same-name teams merged and the device's id
  followed; an eleventh team refused, with the reason on screen; a removal flowing down and a stale
  computer unable to undo it; a restart resetting every computer, one that was away included; the
  budget, the timer and the phase flowing down in each computer's own clock; the event's controls
  refused on a linked computer; an upgrade arriving with the PIN in the request's header and in no
  saved game, queue, answer or log line, a forged one refused and counted as a failed PIN, and a
  main host with other PINs; entering the race, and the race classified only by the main host;
  malformed, oversized and hostile requests refused whole; a made-up score ignored, in both
  directions; the limits for an honest room behind one address and for a dishonest computer; a
  computer that held teams before it was linked; a linked computer made the main host; every state
  of the indicator, a certificate that is not trusted and an address that is not a main host; the
  loop's pace and back-off; the same flow with the main host behind the Fetch adapter on a Durable
  Object's storage across an eviction; the loop not starting on a cloud host; and standalone play
  unchanged. In Chrome, with three real servers: a table finished on one linked computer on the
  main host's projector and the other computer's hub, the main host stopped (the indicator says a
  change is waiting, nothing moves) and started again on the same data (the change arrives); and
  Host controls, the projector and Drive on a linked computer.
- **Hosting:** where the server listens (`HOST`, `--lan`), the client IP behind each proxy
  `TRUST_PROXY` can name and forged headers being ignored, the response headers, a clean stop on
  SIGTERM, and the `Dockerfile`, `render.yaml` and `fly.toml` probing `/api/health` and holding no PIN.
- **Cloud** also runs a race through the adapter with computer cars on the grid: saved with it,
  chosen by the start time, and every car where it would have been, and classified the same, after
  an eviction mid-race; and ten drivers with two computer cars among them.
- **Cloud** (plain Node, no Workers runtime): the Fetch adapter against the real Node server (GET,
  POST with a JSON body, headers, status codes, a 404, a malformed and an oversized body), the store
  seam (the file store unchanged; on a fake of a Durable Object's storage the game survives an
  eviction and is written inside the request that changed it), PINs and the rate limit keyed on
  `CF-Connecting-IP` through the adapter, the Worker's configuration (one SQLite Durable Object,
  assets from `public/` only, no PIN), the deploy scripts, that importing the server starts
  nothing, and a short autopilot race through the adapter, classified the same after an eviction.
- **Driving in a browser** (headless Chrome): at a keyboard's size, real key events (Up, Left,
  Right, Down, reverse, W A S D and Space) moving the car along and across the road with the page
  never scrolling, then a barrier crash at speed and the recovery; at a phone's size, two thumbs
  at once on the steering pad and GO, the thumb slid from GO to BRAKE, a touch anywhere else, in
  portrait and in landscape, with nothing scrolling or zooming; then a race with two teams and ten
  computer cars: twelve cars on the projector's circuit, each the new drawing with its own name
  plate (none covering another), twelve lines in the timing tower with the computer cars marked;
  the driver's car drawn on the road in its team's colour; both teams' drivers, each at a laptop,
  let the field go; the second parks its car in the first one's lane a little way up the road, and
  the first drives flat out into the back of it and crashes on the tarmac, which the projector
  shows; the car is put back and carries on, and the car it ran into has lost nothing; at the flag
  the podium has the two teams and no computer car, the classification all twelve, and the
  readouts are the teams' only, each with the computer cars it beat; no JavaScript errors.
- **Frames** (no browser): the driver's loop fed regular frames at 60, 20 and 6 a second, irregular
  ones from 8 ms to nearly a second, and one long frame every second. In practice the car is in the
  same place at the same time, step for step, and a crash shows and ends at the same moments. In
  the race the car keeps the race clock, a slow page is never handed to the autopilot (only one
  that slept is), a whole race finishes in the same time with every report accepted by the
  officials however late the answers were heard, and the car ahead is caught at the same moment.
  The game's clock is not set back by a late answer.
- **A busy machine is slow, not wrong.** The browser tests wait for what they check (the car where
  it should be, a line on the screen) and not for a length of time; a moment that passes, like the
  five lights or a three-second crash, is noted by the page itself; and every wait is given six
  times what a healthy machine needs before it fails, saying what it was waiting for. The suite
  passes with every file running at once on a single core.
- **Browser** (headless Chrome, skipped if Chrome is not installed): from an empty game with no host
  action, a team adds itself on a table iPad, sees the mission card with nothing selected and nothing
  marked, opens and closes the hint without the page moving, locks three dials (the page holds still
  across polls and locks), gets its verdict, and finds it again after a reload; the hub, the
  projector's ladder and ticker show the result; the SA adds an upgrade from a phone; the host
  controls open behind one masked PIN field and start and reset the timer; then the race: a team
  enters from its hub, a driver takes the wheel on a phone and practises, the host starts the race,
  one car is driven by holding the control while the others (two teams' cars and nine computer
  cars) run on autopilot, the race classifies itself and the projector shows the teams' podium, the
  classification of all twelve, the readouts and What we learned; no JavaScript errors.
