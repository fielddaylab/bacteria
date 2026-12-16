// OGD 1.0 enrichment measurement for Bacteria Resistance.
//
//   node test/ogdlog.bytes.js            (run `make bundle` first)
//
// Measures MEAN BYTES PER EVENT ON THE WIRE, baseline vs enriched, by driving a
// representative Bacteria session through the REAL built bundle
// (src/utils/ogdlog.bundle.js) with a fake XMLHttpRequest and summing the
// actual POST bodies the logger produces. Nothing here is estimated: every
// number printed is the byte length of request bodies log.php would receive.
//
// Percentage = (enriched - baseline) / baseline * 100.
//
// The per-field table is a DIFFERENTIAL CAPTURE: each field is measured by
// re-running the whole session with that field removed and diffing the totals.
// That is why it accounts for base64 expansion (4/3) and the urlencoding of the
// `data=` payload, which hand-counting the raw JSON would miss.
//
// Wire shape of opengamedata-log-js 3.0.0-rc1, verified by reading
// node_modules/opengamedata-log-js/src/{OGDLogger,LogUtils}.js:
//   * game_state and game_segment are serialised INTO EACH EVENT, then the whole
//     batch is JSON'd, base64'd and urlencoded into the `data=` form field.
//   * log_version, game_version, source_version, session_id, platform,
//     player_history, game_configuration, condition, player_id and instance_id
//     are session form fields written ONCE PER POST by BuildOGDSessionParams().
//   * At human pace each logEvent() flushes on its own 0ms timer, so real play
//     is ~1 event per POST and the "once per POST" fields are paid on
//     effectively every event. This harness reproduces that pacing rather than
//     logging synchronously, which would batch everything and flatter the
//     result by hiding the per-POST cost.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

// ---------------------------------------------------------------------------
// Representative session (also recorded on the Planka card).
//
// Derived from Bacteria's actual logging call sites, not guessed:
//   * 3 levels exist (grep "n_lvls++" in src/scenes/gameplayScene.js); each
//     logs one BEGIN via self.log_level_begin (called at line 1876).
//   * BACTERIA_CREATE fires when the player drags to spawn bacteria (line 1366).
//   * DOSE fires once per antibiotic application (line 963).
//   * QUIT fires exactly once, from src/game.js:67, on leaving gameplay.
// Mix below is a session that reaches level 3 with moderate interaction.
const SESSION = [
    { evt: "BEGIN", n: 3 },
    { evt: "BACTERIA_CREATE", n: 18 },
    { evt: "DOSE", n: 12 },
    { evt: "QUIT", n: 1 },
];
const TOTAL_EVENTS = SESSION.reduce((a, s) => a + s.n, 0); // 34

// Realistic payloads, field-for-field what the real call sites pass.
const PAYLOADS = {
    BEGIN: (i) => ({ level: i, totalTime: i * 41000 }),
    BACTERIA_CREATE: (i) => ({
        level: Math.min(2, (i / 7) | 0), numberCreatedTotal: 3 + i * 4,
        location: { col: 7 + (i % 13), row: 4 + (i % 11) }, timeHeld: 110 + i * 7,
    }),
    DOSE: (i) => ({
        level: Math.min(2, (i / 5) | 0), bacteriaOnScreen: 40 + i * 9,
        numBacteriaKilled: 12 + i * 3, timeSinceLastDose: 6.4 + i,
        beforeResistance: 0.1 + i * 0.05, afterResistance: 0.14 + i * 0.05,
        numDoses: i + 1,
    }),
    QUIT: () => ({
        level: 2, totalTime: 184000, numBacteriaCreated: 76,
        numAntibioticDoses: 12, topResistance: 0.71,
    }),
};

// ---------------------------------------------------------------------------
// Enrichment fields, each independently switchable so each one's real cost can
// be captured by difference. `state` entries go in game_state (per event);
// `session` entries go in the session form fields (per POST).
const FIELDS = {
    // --- game_state: small scalars describing the simulation BEFORE the event
    nb: { scope: "state", why: "bacteria alive on screen - the core simulation variable" },
    rs: { scope: "state", why: "mean antibiotic resistance of bad bacteria - the thing the game teaches" },
    dz: { scope: "state", why: "doses applied so far this session" },
    // --- session fields
    // REJECTED by the measurement, kept here so the cost stays reproducible:
    // game_configuration is written once per POST, and because real play is
    // ~1 event per POST that is effectively per-event, for a value that is a
    // build-time constant and identical in every row. Not implemented.
    cfg: { scope: "session", why: "REJECTED - grid dimensions; build constant, 7.5% for a column of identical values" },
};

function runSession(enabled) {
    const on = (k) => enabled.has(k);
    const sent = [];

    class FakeXHR {
        constructor() { this.readyState = 0; this.status = 0; this.responseText = ""; }
        open(method, url) { this.method = method; this.url = url; }
        setRequestHeader(k, v) { this.headers = Object.assign(this.headers || {}, { [k]: v }); }
        send(body) {
            sent.push(body);
            // OGDLogger assigns onreadystatechange AFTER send(), so the response
            // must land on a later turn or the queue never drains.
            setTimeout(() => {
                this.readyState = 4; this.status = 200; this.responseText = "ok";
                if (this.onreadystatechange) this.onreadystatechange();
            }, 0);
        }
    }
    FakeXHR.DONE = 4;

    const sandbox = {
        console, setTimeout, clearTimeout,
        XMLHttpRequest: FakeXHR,
        TextEncoder,
        btoa: (s) => Buffer.from(s, "binary").toString("base64"),
        performance: { now: () => 1234.5 },
        // a real desktop Chrome UA: platform.user_agent rides every POST
        navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" },
        Date, Math, JSON, encodeURIComponent,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);

    const bundle = path.join(__dirname, "..", "src", "utils", "ogdlog.bundle.js");
    if (!fs.existsSync(bundle)) {
        console.error("missing " + bundle + " -- run `make bundle` first");
        process.exit(1);
    }
    vm.runInContext(fs.readFileSync(bundle, "utf8"), sandbox);

    const { OGDLogger, BacteriaEvents } = sandbox;
    const logger = new OGDLogger("BACTERIA", "1", "1");

    if (on("cfg")) logger.setGameConfiguration({ grid: "22x16" });

    let nodes = 0, resist = 0, doses = 0, level = 0;
    const tick = () => new Promise((r) => setTimeout(r, 2));

    const logOne = (name, i) => {
        if (name === "BEGIN") level = i;
        if (name === "BACTERIA_CREATE") nodes = 60 + i * 11;
        if (name === "DOSE") { doses = i + 1; resist = 0.1 + i * 0.05; nodes = 40 + i * 9; }

        logger.setGameSegment({ level: level });

        const gs = {};
        if (on("nb")) gs.nb = nodes;
        if (on("rs")) gs.rs = Number(resist.toFixed(2));
        if (on("dz")) gs.dz = doses;
        // an empty object is falsy-checked by the logger, so only set a real one
        if (Object.keys(gs).length > 0) logger.setGameState(gs);

        const e = BacteriaEvents[name];
        logger.logEvent(e.id, e.name, PAYLOADS[name](i));
    };

    return (async () => {
        for (const step of SESSION) {
            for (let i = 0; i < step.n; i++) {
                logOne(step.evt, i);
                await tick(); // human pacing: one flush per event
            }
        }
        logger.flush();
        await tick(); await tick();
        return {
            posts: sent.length,
            bytes: sent.reduce((a, b) => a + Buffer.byteLength(b, "utf8"), 0),
            sample: sent[sent.length - 1],
        };
    })();
}

(async () => {
    const ALL = Object.keys(FIELDS);

    console.log("Bacteria Resistance (BACTERIA) - OGD 1.0 enrichment, bytes on the wire");
    console.log("CAPTURED from the real built bundle via a fake XMLHttpRequest.\n");
    console.log("representative session: " + SESSION.map(s => s.n + " " + s.evt).join(", ")
        + "   (" + TOTAL_EVENTS + " events)\n");

    const base = await runSession(new Set());
    const full = await runSession(new Set(ALL));

    // Differential capture: drop one field, re-run, diff.
    const costs = [];
    for (const k of ALL) {
        const without = await runSession(new Set(ALL.filter((x) => x !== k)));
        costs.push({ k, bytes: full.bytes - without.bytes, ...FIELDS[k] });
    }

    const report = (label, r) => {
        const d = r.bytes - base.bytes;
        const pct = (d / base.bytes) * 100;
        console.log("  " + label.padEnd(26)
            + String(r.bytes).padStart(6) + " B  "
            + (r.bytes / TOTAL_EVENTS).toFixed(1).padStart(7) + " B/event  "
            + (d === 0 ? "     -" : ("+" + d).padStart(6)) + "  "
            + (d === 0 ? "       -" : ((pct >= 0 ? "+" : "") + pct.toFixed(2) + " %").padStart(8)));
        return pct;
    };

    console.log("                              total   mean/event    delta        pct");
    report("baseline (OGD1.0 head)", base);
    const fullPct = report("enriched (full plan)", full);

    console.log("\nper-field contribution (differential capture - field removed, session re-run):");
    for (const c of costs.sort((a, b) => b.bytes - a.bytes)) {
        console.log("  " + (c.k + " (" + c.scope + ")").padEnd(18)
            + String(c.bytes).padStart(5) + " B  "
            + ((c.bytes / base.bytes) * 100).toFixed(2).padStart(5) + " %   " + c.why);
    }

    // The marginal costs above do not sum to the total delta: whichever
    // game_state fields survive still pay for the shared wrapper (the
    // "game_state":"{...}" key, braces, and the backslash-escaping of
    // JSON-inside-JSON). Measure that remainder rather than leaving it
    // unexplained.
    const marginalSum = costs.reduce((a, c) => a + c.bytes, 0);
    const wrapper = (full.bytes - base.bytes) - marginalSum;
    console.log("  " + "game_state wrapper".padEnd(18)
        + String(wrapper).padStart(5) + " B  "
        + ((wrapper / base.bytes) * 100).toFixed(2).padStart(5)
        + " %   shared cost of the key+braces+JSON-in-JSON escaping, paid once per event");
    console.log("  " + "".padEnd(18) + String(marginalSum + wrapper).padStart(5) + " B  "
        + (((marginalSum + wrapper) / base.bytes) * 100).toFixed(2).padStart(5) + " %   = total delta");

    // The SHIPPED plan: game_state only. Revision 1 included
    // game_configuration; it passed the gate at +16.71% but cost 45% of the
    // whole delta for a build-time constant, so revision 2 dropped it.
    const SHIPPED = ALL.filter((x) => x !== "cfg");
    const ship = await runSession(new Set(SHIPPED));
    console.log("");
    const shipPct = report("enriched (SHIPPED)", ship);

    console.log("\n20% GATE  (threshold: <20%)");
    console.log("  rev 1  game_state + game_configuration : +"
        + fullPct.toFixed(2) + " %  -> " + (fullPct < 20 ? "PASS" : "FAIL")
        + "   (not shipped: cfg is poor value)");
    console.log("  rev 2  game_state only  [SHIPPED]      : +"
        + shipPct.toFixed(2) + " %  -> " + (shipPct < 20 ? "PASS" : "FAIL"));

    console.log("\nlast enriched POST body (truncated):\n  " + full.sample.slice(0, 200) + " ...");

    fs.writeFileSync(path.join(__dirname, "bytes.json"), JSON.stringify({
        game: "BACTERIA",
        measured: "captured POST bodies from the real built bundle",
        session: SESSION, events: TOTAL_EVENTS,
        baseline: { bytes: base.bytes, posts: base.posts, bytes_per_event: +(base.bytes / TOTAL_EVENTS).toFixed(2) },
        enriched_rev1_with_game_configuration: { bytes: full.bytes, posts: full.posts, bytes_per_event: +(full.bytes / TOTAL_EVENTS).toFixed(2), delta_pct: +fullPct.toFixed(2), shipped: false },
        enriched_rev2_shipped: { bytes: ship.bytes, posts: ship.posts, bytes_per_event: +(ship.bytes / TOTAL_EVENTS).toFixed(2), delta_pct: +shipPct.toFixed(2), shipped: true, fields: SHIPPED },
        per_field: costs.map((c) => ({ field: c.k, scope: c.scope, bytes: c.bytes, pct: +((c.bytes / base.bytes) * 100).toFixed(2) })),
        passes_20pct_gate: shipPct < 20,
    }, null, 2) + "\n");
    console.log("\nwrote test/bytes.json");

    process.exit(shipPct < 20 ? 0 : 1);
})();
