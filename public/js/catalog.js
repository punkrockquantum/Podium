/**
 * Podium 2027: the game catalog. Four tables; each is a customer problem with visible targets,
 * visible cost caps and three dials. Pure data plus small lookups, shared by the server, every
 * screen and the tests.
 *
 * The F1 team is the customer. Money is in US dollars; OpEx is a year. Every figure is a teaching
 * estimate, not a quote.
 */

export const byId = (list, id) => list.find((item) => item.id === id) || null

/* ------------------------------------------------------------ teams and the session budget */

/** Teams add themselves on a table iPad: a game starts with none and holds up to ten. */
export const MAX_TEAMS = 10
export const TEAM_NAME_MAX = 32

/** Ten distinct colours that stay readable on the dark theme and on a projector. */
export const TEAM_COLORS = ["#e10600", "#00a3ff", "#ffd60a", "#22c55e", "#ff7a00", "#c084fc", "#00e5d4", "#ff4fa3", "#f5f5f5", "#a3e635"]

/** One budget for every team, set by the host for the whole session. It moves every cap line. */
export const BUDGET_LEVELS = [
  { id: "tight", name: "Tight", mult: 0.85, line: "Every cap line is 15% lower: one clean answer per table, if you find it." },
  { id: "standard", name: "Standard", mult: 1, line: "The season's real allowance: two or three good answers per table." },
  { id: "generous", name: "Generous", mult: 1.25, line: "Every cap line is 25% higher: premium options come within reach." },
]
export const DEFAULT_BUDGET = "standard"
export const budgetFor = (id) => byId(BUDGET_LEVELS, id) || byId(BUDGET_LEVELS, DEFAULT_BUDGET)

/** The FIA cost cap the infrastructure allowance is carved from (shown for context). */
export const COST_CAP = 215_000_000

/* ------------------------------------------------------------ the four tables */

const fmtMs = (v) => `${Math.round(v)} ms`
const fmtPct1 = (v) => `${v.toFixed(v >= 99.95 ? 2 : 1)}%`
const fmtPct = (v) => `${Math.round(v)}%`
const fmtX = (v) => `${v.toFixed(1)}×`
const fmtH = (v) => `${Math.round(v)} h`
const fmtWk = (v) => `${Math.round(v)} weeks`
const fmtPue = (v) => v.toFixed(2)
const fmtN = (v) => `${Math.round(v * 10) / 10}`
const passFmt = (pass, fail) => (v) => (v ? pass : fail)

/**
 * Targets: `min` (at least), `max` (at most) or `pass`. `lo`/`hi` are the ends of the gauge; the
 * green zone runs from the target to the good end. `card` is the target as the mission card says it.
 *
 * Per table: `rules` is the small print of the mission card, `powerLimit` its power cap where the
 * table has one, `lesson` the principle the verdict teaches and `question` what the team talks
 * through with its Solutions Architect afterwards.
 */
export const STATIONS = [
  {
    id: "network",
    name: "Connectivity",
    color: "#38bdf8",
    architect: "Connectivity Solutions Architect",
    problem: "Get car data from the track to the factory strategists fast and reliably at every race.",
    today: "One encrypted tunnel over the public internet; car data on the wired umbilical.",
    looking: "A fast, legal link that survives a cut fibre, inside both caps.",
    caps: { capex: 600_000, opex: 700_000 },
    rules: "FIA 5.3: two encrypted tunnels on separate paths. FIA 5.2: car data leaves the garage by wire.",
    question: "If this customer's main link dropped at the worst moment, what would it cost them, and what would you offer so it never does?",
    targets: [
      { id: "latency", name: "Round-trip latency", kind: "max", target: 120, lo: 0, hi: 250, fmt: fmtMs, zone: "120 ms or less", card: "Latency 120 ms or less", miss: "Latency is still too high" },
      { id: "availability", name: "Weekend availability", kind: "min", target: 99.9, lo: 98.5, hi: 100, fmt: fmtPct1, zone: "99.9% or more", card: "Up 99.9% or more", miss: "The link is offline too often" },
      { id: "fia", name: "FIA compliance", kind: "pass", fmt: passFmt("Pass", "Breach"), zone: "Pass", card: "FIA pass", miss: "The design breaks an FIA rule" },
    ],
    lesson: {
      why: "Strategy calls only win races if race data arrives fast and never drops.",
      provider: "Connectivity partners sell diverse fibre paths and private interconnects as a managed service.",
    },
  },
  {
    id: "oem",
    name: "OEMs",
    color: "#f97316",
    architect: "OEM Solutions Architect",
    problem: "Refresh the hardware this season without blowing the CapEx envelope or the yearly cost cap.",
    today: "Last-generation servers bought outright from the incumbent, with basic support.",
    looking: "Twice today's performance, on site before the first race, fixed fast, inside both caps.",
    caps: { capex: 3_400_000, opex: 1_900_000 },
    rules: "Anything bought outright is CapEx; anything paid monthly or yearly is OpEx under the cost cap.",
    question: "When a customer says budget is the blocker, how would you use leasing or as-a-service to get new hardware on site in time?",
    targets: [
      { id: "perf", name: "Performance vs today", kind: "min", target: 2, lo: 1, hi: 3.5, fmt: fmtX, zone: "2.0× or more", card: "2.0× performance or more", miss: "Not enough performance over today's kit" },
      { id: "fix", name: "Race-weekend fix time", kind: "max", target: 4, lo: 0, hi: 72, fmt: fmtH, zone: "4 hours or less", card: "Fixed in 4 hours or less", miss: "A failed node would wait too long for a fix" },
      { id: "lead", name: "Delivery lead time", kind: "max", target: 12, lo: 0, hi: 24, fmt: fmtWk, zone: "12 weeks or less", card: "Delivered in 12 weeks or less", miss: "The hardware would arrive after the first race" },
    ],
    lesson: {
      why: "New hardware only helps if it arrives before the first race and is fixed fast.",
      provider: "OEMs offer leasing and as-a-service, so customers refresh without spending the CapEx envelope.",
    },
  },
  {
    id: "dc",
    name: "Datacenter & Power",
    color: "#a855f7",
    architect: "Datacenter Solutions Architect",
    problem: "House, power and cool the 400 kW cluster so it runs at full speed, inside the cost cap.",
    today: "The factory server room: air cooling, one power feed, no backup.",
    looking: "Enough power and cooling, an efficient PUE and N+1 backup, inside both caps.",
    caps: { capex: 1_000_000, opex: 1_000_000 },
    need: 400,
    powerLimit: "power within the site's supply",
    rules: "FIA 4.1: race-critical infrastructure needs N+1 power and cooling.",
    question: "How would you show a customer what their chips lose when power or cooling falls short, and why a colo beats building it themselves?",
    targets: [
      { id: "capacity", name: "Power & cooling vs need", kind: "min", target: 100, lo: 0, hi: 200, fmt: fmtPct, zone: "100% or more", card: "Power and cooling 100% or more", miss: "The site cannot power and cool the cluster" },
      { id: "pue", name: "PUE (power efficiency)", kind: "max", target: 1.3, lo: 1, hi: 1.8, fmt: fmtPue, zone: "1.30 or less", card: "PUE 1.30 or less", miss: "Too much power goes on cooling" },
      { id: "nplus1", name: "N+1 backup", kind: "pass", fmt: passFmt("N+1", "None"), zone: "N+1", card: "N+1 backup", miss: "There is no N+1 backup for power and cooling" },
    ],
    lesson: {
      why: "Chips only run at full speed when power and cooling keep up, with a backup.",
      provider: "A colo with liquid-ready halls gives N+1 power and cooling as OpEx, not a building project.",
    },
  },
  {
    id: "compute",
    name: "CFD Supercomputer",
    color: "#22c55e",
    architect: "CFD Solutions Architect",
    problem: "Run the season's aero simulations inside the FIA compute cap, with each design cycle back the same day.",
    today: "An ageing eight-node CPU cluster on shared office storage.",
    looking: "Ten or more design cycles a week, under the FIA cap, with every node kept fed.",
    caps: { capex: 3_600_000, opex: 500_000 },
    hallKW: 400,
    powerLimit: "power 400 kW (the hall)",
    rules: "FIA 2.4: CFD compute stays inside the allowance. FIA 2.2: GPUs count at their peak FP64 rate.",
    question: "What is this customer's version of the compute cap, and how would you size a cluster to do the most work inside it?",
    targets: [
      { id: "cycles", name: "Design cycles a week", kind: "min", target: 10, lo: 0, hi: 20, fmt: fmtN, zone: "10 or more", card: "10 design cycles a week or more", miss: "Too few design cycles a week" },
      { id: "usage", name: "Compute vs FIA cap", kind: "max", target: 100, lo: 0, hi: 180, fmt: fmtPct, zone: "100% or less", card: "100% of the FIA compute cap or less", miss: "The cluster is over the FIA compute cap" },
      { id: "feed", name: "Nodes kept fed", kind: "min", target: 90, lo: 40, hi: 100, fmt: fmtPct, zone: "90% or more", card: "Nodes fed 90% or more", miss: "Storage cannot keep the nodes fed" },
    ],
    lesson: {
      why: "Aero gains come from design cycles per week, inside the FIA's compute cap.",
      provider: "Partners size the cluster to the cap and pair it with storage that keeps nodes fed.",
    },
  },
]

/** Tables from earlier versions: old links show a friendly message instead of an error. */
export const RETIRED_STATIONS = { ai: "AI & strategy", storage: "Storage", governance: "Governance" }

/* ------------------------------------------------------------ dials (3 per table × 3 settings) */

/**
 * opt(id, name, text, fact, as, data): `text` says what the setting is in one neutral sentence and
 * `fact` gives its figures, so a team can compare settings without a brief; neither judges the
 * setting. `as` is how the verdict names it ("a private cross-connect would fix that").
 *
 * `today` is the customer's standard setup: the model scores unlocked dials on it, and no screen
 * marks it. Settings are listed in a plain order (cost, size or kind), not best first.
 */
const opt = (id, name, text, fact, as, data = {}) => ({ id, name, text, fact, as, ...data })

export const DECISIONS = [
  /* Connectivity */
  {
    id: "link", station: "network", name: "Paths to the factory", today: "single",
    what: "How many routes carry the tunnel from the track to the factory.",
    why: "If the only link drops, the pit wall loses its strategy calls mid-race.",
    how: "Carriers provide two diverse fibre routes plus satellite backup, monitored around the clock.",
    options: [
      opt("satellite", "Two paths + satellite", "Two diverse tunnels plus a satellite link.", "Up 99.99% · $300k + $380k a year", "a satellite backup", { capex: 300_000, opex: 380_000, avail: 99.99 }),
      opt("redundant", "Two diverse paths", "Two encrypted tunnels on two separate fibre routes.", "Up 99.9% · $150k + $220k a year", "two tunnels on diverse paths", { capex: 150_000, opex: 220_000, avail: 99.9 }),
      opt("single", "Single tunnel", "One encrypted tunnel over one fibre path.", "Up 99.0% · $50k + $100k a year", "a single tunnel", { capex: 50_000, opex: 100_000, avail: 99.0, fia: "5.3", fiaText: "FIA 5.3 asks for two encrypted tunnels on separate paths." }),
    ],
  },
  {
    id: "path", station: "network", name: "Route to the data centre", today: "public",
    what: "What the tunnels ride on between the factory and the data centre.",
    why: "Every millisecond of latency is added to every strategy call on the pit wall.",
    how: "A private cross-connect in a carrier-neutral data centre gives steady low latency without building fibre.",
    options: [
      opt("public", "Public internet", "The tunnels ride the public internet.", "About 180 ms · $30k a year", "the public internet", { capex: 0, opex: 30_000, ms: 180 }),
      opt("crossconnect", "Private cross-connect", "A private interconnect straight into the data centre.", "About 95 ms · $100k + $250k a year", "a private cross-connect", { capex: 100_000, opex: 250_000, ms: 95 }),
      opt("darkfibre", "Dark fibre", "A dedicated fibre from the factory to the data centre.", "About 70 ms · $400k + $450k a year", "dark fibre", { capex: 400_000, opex: 450_000, ms: 70 }),
    ],
  },
  {
    id: "garage", station: "network", name: "Car data out of the garage", today: "umbilical",
    what: "How the car's data leaves the garage on its way to the factory.",
    why: "How car data leaves the garage decides how fast engineers see it, and legality.",
    how: "An edge cache in the garage keeps telemetry flowing when the link to the factory blips.",
    options: [
      opt("umbilical", "Wired umbilical", "Car data leaves over the wired Gigabit umbilical.", "Adds 15 ms · $50k a year", "the wired umbilical", { capex: 0, opex: 50_000, ms: 15 }),
      opt("edge", "Umbilical + edge cache", "The wired umbilical plus an edge cache in the garage.", "Saves 20 ms · $250k + $100k a year", "an edge cache in the garage", { capex: 250_000, opex: 100_000, ms: -20 }),
      opt("wifi", "Garage Wi-Fi", "Car data leaves the garage over Wi-Fi.", "Saves 15 ms · no cost", "garage Wi-Fi", { capex: 0, opex: 0, ms: -15, fia: "5.2", illegal: true, fiaText: "FIA 5.2: car data must leave the garage on the wired umbilical." }),
    ],
  },

  /* OEMs */
  {
    id: "vendor", station: "oem", name: "Hardware", today: "incumbent",
    what: "Which systems the team buys. The price is the list price, before you choose how to pay.",
    why: "Newer hardware runs more simulations per dollar, but only if it arrives in time.",
    how: "OEMs offer current-generation systems with delivery slots booked ahead of the season.",
    options: [
      opt("incumbent", "Last-generation servers", "The previous server generation, in stock at the supplier.", "$2.4M · 1.4× · 4 weeks", "last-generation servers", { price: 2_400_000, perf: 1.4, lead: 4, aas: false }),
      opt("tier1", "Dell, HPE or Lenovo", "The latest server generation from a tier-one OEM.", "$4.0M · 2.2× · 10 weeks (4 as-a-service)", "current-generation Dell, HPE or Lenovo servers", { price: 4_000_000, perf: 2.2, lead: 10, aasLead: 4, aas: true }),
      opt("dgx", "NVIDIA DGX, newest", "The newest GPU systems.", "$6.5M · 3.2× · 18 weeks", "NVIDIA DGX", { price: 6_500_000, perf: 3.2, lead: 18, aas: false }),
    ],
  },
  {
    id: "payment", station: "oem", name: "How you pay", today: "buy",
    what: "Whether the price lands on CapEx now or on OpEx every year.",
    why: "Buying spends the CapEx envelope now; leasing moves the cost into yearly OpEx.",
    how: "Leasing and as-a-service let the customer refresh now and pay monthly, inside the cap.",
    options: [
      opt("buy", "Buy outright", "Pay the whole price this year.", "100% of the price as CapEx", "buying outright", { rate: 0 }),
      opt("lease", "Lease", "Lease the hardware over three years.", "32% of the price a year as OpEx", "leasing", { rate: 0.32 }),
      opt("aas", "As-a-service", "Pay monthly; the OEM holds stock and bundles support.", "35% a year as OpEx · Dell, HPE or Lenovo", "as-a-service", { rate: 0.35 }),
    ],
  },
  {
    id: "support", station: "oem", name: "Race-weekend support", today: "basic",
    what: "How fast the OEM fixes a failed node. Priced as a share of the hardware price each year.",
    why: "A node that fails on Saturday must be back before Sunday's race.",
    how: "OEM 4-hour on-site support puts an engineer and parts at the factory, 24/7.",
    options: [
      opt("basic", "Basic", "Parts by post; your own team swaps them.", "Fixed in 72 hours · +2% a year", "basic support", { hours: 72, rate: 0.02, aasRate: 0 }),
      opt("nbd", "Next business day", "An engineer on site the next working day.", "Fixed in 24 hours · +4% a year", "next-business-day support", { hours: 24, rate: 0.04, aasRate: 0.005 }),
      opt("4h", "4-hour, 24/7", "An engineer and parts on site within four hours.", "Fixed in 4 hours · +6% a year", "4-hour support", { hours: 4, rate: 0.06, aasRate: 0.02 }),
    ],
  },

  /* Datacenter & Power */
  {
    id: "location", station: "dc", name: "Where it lives", today: "factory",
    what: "The site that houses the cluster. It sets the power price, the supply and the backup.",
    why: "The site sets the power price, the backup and the room the cluster has.",
    how: "A colo near the factory provides N+1 power and cooling as a monthly service.",
    options: [
      opt("cheap", "Cheap-power region", "A remote hall on one grid feed.", "$900 per kW a year · 2,000 kW supply", "the cheap-power region", { capex: 0, kwPrice: 900, siteKW: 2000, pueAdd: -0.05, nplus1: false, fia: "4.1", fiaText: "FIA 4.1: race-critical infrastructure needs N+1 power and cooling." }),
      opt("factory", "Factory server room", "The room at the factory, on one power feed.", "$1,500 per kW a year · 300 kW supply · $300k fit-out", "the factory server room", { capex: 300_000, kwPrice: 1500, siteKW: 300, pueAdd: 0.1, nplus1: false, fia: "4.1", fiaText: "FIA 4.1: race-critical infrastructure needs N+1 power and cooling." }),
      opt("colo", "Colo near the factory", "A colocation hall 30 km away with N+1 power.", "$1,900 per kW a year · 1,500 kW supply", "a colo near the factory", { capex: 0, kwPrice: 1900, siteKW: 1500, pueAdd: 0, nplus1: true }),
    ],
  },
  {
    id: "cooling", station: "dc", name: "Cooling", today: "air",
    what: "How the heat leaves the racks. Each setting cools a fixed amount and sets the PUE.",
    why: "Hot chips on weak cooling slow down exactly when the team needs them.",
    how: "Liquid-ready halls let the customer run GPUs at full power without building a facility.",
    options: [
      opt("air", "Air", "Fans and cold aisles.", "Cools 280 kW · PUE 1.50 · no CapEx", "air cooling", { capex: 0, coolKW: 280, pue: 1.5 }),
      opt("reardoor", "Rear-door water", "Water-cooled doors on the back of every rack.", "Cools 450 kW · PUE 1.30 · $400k", "rear-door water cooling", { capex: 400_000, coolKW: 450, pue: 1.3 }),
      opt("liquid", "Direct-to-chip liquid", "Liquid cold plates on every chip.", "Cools 800 kW · PUE 1.12 · $750k", "direct-to-chip liquid cooling", { capex: 750_000, coolKW: 800, pue: 1.12 }),
    ],
  },
  {
    id: "power", station: "dc", name: "Power setting", today: "standard",
    what: "How hard the chips run. It changes the kW the site must power and cool.",
    why: "Running chips harder needs more power and cooling, and costs more every year.",
    how: "Providers meter power per rack, so a power cap turns straight into a lower bill.",
    options: [
      opt("cap85", "Capped at 85%", "Chips capped at 85% power: about 4% slower.", "The cluster needs 340 kW", "an 85% power cap", { needMult: 0.85, speed: 0.96 }),
      opt("standard", "Standard", "Chips at their standard power limit.", "The cluster needs 400 kW", "the standard power limit", { needMult: 1, speed: 1 }),
      opt("boost", "Max boost", "Chips unlocked to 110% power: about 5% faster.", "The cluster needs 440 kW", "max boost", { needMult: 1.1, speed: 1.05 }),
    ],
  },

  /* CFD Supercomputer */
  {
    id: "size", station: "compute", name: "Cluster size", today: "small",
    what: "How many nodes. Cycles, cost, power and the share of the FIA cap all scale with it.",
    why: "More nodes mean more design cycles, until the FIA compute cap stops you.",
    how: "Partners size the cluster to the FIA cap, so no paid-for node sits idle.",
    options: [
      opt("small", "8 nodes", "Eight nodes in one rack.", "Every per-node figure × 8", "eight nodes", { nodes: 8 }),
      opt("medium", "16 nodes", "Sixteen nodes in two racks.", "Every per-node figure × 16", "sixteen nodes", { nodes: 16 }),
      opt("large", "28 nodes", "Twenty-eight nodes in four racks.", "Every per-node figure × 28", "twenty-eight nodes", { nodes: 28 }),
    ],
  },
  {
    id: "chips", station: "compute", name: "Chips", today: "cpu",
    what: "What is in each node. The figures are per node.",
    why: "CFD runs well on CPUs; GPUs are faster but burn the FIA allowance faster.",
    how: "OEMs benchmark the customer's CFD code to pick the chips that do most inside the cap.",
    options: [
      opt("cpu", "CPU only", "High-memory CPUs in every node.", "0.75 cycles a week · 5.6% of the FIA cap · $150k", "CPU-only nodes", { nodePrice: 150_000, nodeOpex: 15_000, nodeKW: 10, cycles: 0.75, capShare: 5.625, io: 4 }),
      opt("mixed", "Mixed CPU + GPU", "CPUs plus a small GPU partition in every node.", "0.8 cycles a week · 5.3% of the FIA cap · $185k", "mixed CPU and GPU nodes", { nodePrice: 185_000, nodeOpex: 22_000, nodeKW: 13, cycles: 0.8, capShare: 5.3, io: 6 }),
      opt("gpu", "GPU heavy", "Mostly GPUs, measured at their peak FP64 rate.", "1 cycle a week · 6.5% of the FIA cap · $300k", "GPU-heavy nodes", { nodePrice: 300_000, nodeOpex: 35_000, nodeKW: 18, cycles: 1, capShare: 6.5, io: 9 }),
    ],
  },
  {
    id: "storage", station: "compute", name: "Storage", today: "basic",
    what: "What feeds the nodes their data. A node waiting for data does no simulating.",
    why: "Slow storage leaves expensive nodes waiting for data instead of simulating.",
    how: "A parallel file system from a storage partner keeps every node fed at full speed.",
    options: [
      opt("cache", "Parallel + flash cache", "A parallel file system plus a flash cache.", "Feeds 40 CPU or 17 GPU nodes · $900k", "a flash cache", { price: 900_000, opex: 90_000, kw: 12, bandwidth: 160 }),
      opt("parallel", "Parallel file system", "A parallel file system built for CFD.", "Feeds 30 CPU or 13 GPU nodes · $600k", "a parallel file system", { price: 600_000, opex: 60_000, kw: 10, bandwidth: 120 }),
      opt("basic", "Office NAS", "Shared office storage on the corporate network.", "Feeds 10 CPU or 4 GPU nodes · $150k", "the office NAS", { price: 150_000, opex: 20_000, kw: 5, bandwidth: 40 }),
    ],
  },
]

export const decision = (id) => byId(DECISIONS, id)
export const decisionsFor = (stationId) => DECISIONS.filter((d) => d.station === stationId)
/** The standard setup (what the customer has today): a table that is not finished counts as this. */
export const BASELINE_CHOICES = Object.fromEntries(DECISIONS.map((d) => [d.id, d.today]))
export const validChoice = (id, value) => Boolean(decision(id)?.options.some((o) => o.id === value))
/** One in-zone answer per table at the Standard budget (the tests). */
export const REFERENCE_BUILD = {
  link: "redundant", path: "crossconnect", garage: "umbilical",
  vendor: "tier1", payment: "aas", support: "4h",
  location: "colo", cooling: "liquid", power: "cap85",
  size: "medium", chips: "cpu", storage: "parallel",
}

/* ------------------------------------------------------------ Solutions Architect upgrades */

/**
 * What a Solutions Architect can add to a finished, in-zone table when the team argues its case:
 * one per team per table. Each is something a provider or partner really adds on top of a sound
 * design, worth 1–2%: `gain` is that percentage, added to the table's seconds found per lap.
 */
const up = (id, name, gain, text) => ({ id, name, gain, text })
export const UPGRADES = {
  network: [
    up("steering", "SD-WAN path steering", 1.5, "Application-aware routing sends race telemetry down the best path, second by second."),
    up("onramp", "Second cloud on-ramp", 1.2, "A second cross-connect to a cloud on-ramp, in a different meet-me room."),
    up("timing", "PTP timing sync", 1.0, "Precision-time sync lines up car and factory telemetry to the microsecond."),
  ],
  oem: [
    up("tuning", "Firmware and BIOS tuning", 1.8, "The OEM's engineers tune firmware and BIOS settings for the CFD code."),
    up("burnin", "Factory burn-in and pre-staging", 1.5, "Racks are built, tested and imaged at the factory, so they work the day they land."),
    up("locker", "On-site parts locker", 1.0, "Spare parts kept at the factory, so a fix never waits for a courier."),
  ],
  dc: [
    up("warmwater", "Warm-water loop tuning", 2.0, "A warmer liquid loop needs less chilling and lets the chips hold their top frequency."),
    up("freecooling", "Free-cooling economiser", 1.5, "Outside air cools the loop on cool days, cutting chiller hours."),
    up("telemetry", "Per-rack power telemetry", 1.2, "Live power capping per rack moves headroom to the racks that need it."),
  ],
  compute: [
    up("mpi", "Compiler and MPI tuning", 2.0, "A tuning engagement rebuilds the solver with the best compiler flags and MPI settings."),
    up("scheduler", "Job-scheduler tuning", 1.5, "Queue and placement rules tuned so no node waits between CFD jobs."),
    up("checkpoint", "Checkpoint-restart on flash", 1.0, "Jobs checkpoint to flash, so a failed node costs minutes, not a whole run."),
  ],
}
export const upgradesFor = (stationId) => UPGRADES[stationId] || []
export const upgrade = (stationId, id) => byId(upgradesFor(stationId), id)
/** Seconds per lap an upgrade of `gain` percent adds to its table: 1.0% is 0.02 s, 2.0% is 0.04 s. */
export const UPGRADE_SECONDS_PER_PERCENT = 0.02
export const upgradeSeconds = (gain) => Math.round(gain * UPGRADE_SECONDS_PER_PERCENT * 100) / 100
/** "+1.5% · Free-cooling economiser": an upgrade as every screen shows it. */
export const upgradeLabel = (u) => `+${u.gain.toFixed(1)}% · ${u.name}`

/* ------------------------------------------------------------ scoring and the session */

/** Table points for a finished table: a little over a quarter of its FIT, so four tables give about 100. */
export const tablePoints = (fit) => Math.round(Math.max(0, Math.min(100, fit)) * 0.275)
export const TABLE_POINTS_MAX = tablePoints(100)

/** The session runs untimed unless the host starts the timer: 40 minutes by default, 120 at most. */
export const SESSION = {
  timerMinutes: 40,
  maxMinutes: 120,
}

/** The ticker on the projector keeps this many latest results. */
export const RECENT_MAX = 12

export const FINALE = { race: "Austin, Texas 2027 Grand Prix", circuit: "Circuit of the Americas", laps: 56, lapKm: 5.513, turns: 20 }
