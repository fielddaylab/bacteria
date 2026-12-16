// Runtime smoke test for the OGD 1.0 logger port.
//
//   node test/ogdlog.smoke.js        (run `make bundle` first)
//
// Loads the real built bundle (src/utils/ogdlog.bundle.js) with a minimal
// browser stub, logs Bacteria's four real events exactly as
// src/scenes/gameplayScene.js does, and asserts the request the logger would
// send. No network call is made: XMLHttpRequest.send is intercepted, so this
// does not depend on the logging server being reachable.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const sent = [];

class FakeXHR {
    constructor() { this.readyState = 0; this.status = 0; this.responseText = ""; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers = Object.assign(this.headers || {}, { [k]: v }); }
    send(body) { sent.push({ method: this.method, url: this.url, headers: this.headers, body }); }
}
FakeXHR.DONE = 4;

const sandbox = {
    console, setTimeout, clearTimeout,
    XMLHttpRequest: FakeXHR,
    TextEncoder,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    performance: { now: () => 1234.5 },
    navigator: { userAgent: "node-smoke-test" },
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

const { OGDLogger, OGDEvents, BacteriaEvents } = sandbox;

let failures = 0;
function check(cond, label) {
    if (cond) { console.log("  ok   " + label); }
    else { console.log("  FAIL " + label); failures++; }
}

check(!!OGDLogger, "bundle exposes window.OGDLogger");
check(!!OGDEvents, "bundle exposes window.OGDEvents");
check(!!BacteriaEvents, "bundle exposes window.BacteriaEvents");

// exactly how src/scenes/gameplayScene.js constructs it
const logger = new OGDLogger("BACTERIA", "1", "1");
check(logger.getSchemaVersion() === "1.0", "emits schema version 1.0");

// OGD 1.0 enrichment: syncLevelSegment() in gameplayScene.js sets both the
// segment and a 3-scalar game_state before every event. Mirrored here.
const syncState = (nb, rs, dz) => {
    logger.setGameSegment({ level: 0 });
    logger.setGameState({ nb: nb, rs: rs, dz: dz });
};

syncState(0, 0, 0);
logger.logEvent(BacteriaEvents.BEGIN.id, BacteriaEvents.BEGIN.name, { level: 0, totalTime: 0 });
syncState(84, 0.12, 0);
logger.logEvent(BacteriaEvents.BACTERIA_CREATE.id, BacteriaEvents.BACTERIA_CREATE.name,
    { level: 0, numberCreatedTotal: 3, location: "4,7", timeHeld: 120 });
syncState(12, 0.1, 1);  // pre-dose snapshot, as log_dose() passes it
logger.logEvent(BacteriaEvents.DOSE.id, BacteriaEvents.DOSE.name,
    { level: 0, bacteriaOnScreen: 12, numBacteriaKilled: 5, timeSinceLastDose: 900,
      beforeResistance: 0.1, afterResistance: 0.4, numDoses: 2 });
syncState(7, 0.4, 2);
logger.logEvent(BacteriaEvents.QUIT.id, BacteriaEvents.QUIT.name,
    { level: 0, totalTime: 60000, numBacteriaCreated: 20, numAntibioticDoses: 2, topResistance: 0.4 });
logger.flush();

check(sent.length === 1, "logger produced exactly one batched request");
const req = sent[0];
const params = new URLSearchParams(req.body);
const events = JSON.parse(Buffer.from(params.get("data"), "base64").toString("utf8"));
const url = new URL(req.url);

check(req.method === "POST", "POSTs");
check(url.searchParams.get("game_id") === "BACTERIA", "game_id=BACTERIA");
check(url.searchParams.get("schema_version") === "1.0", "schema_version=1.0 on the query string");
check(params.get("log_version") === "1", "log_version sent as a session form field");
check(params.get("session_id") && params.get("session_id").length === 17, "17-digit session_id");
check(events.length === 4, "all four events in the batch");
check(JSON.stringify(events.map(e => e.event_name)) ===
      JSON.stringify(["BEGIN", "BACTERIA_CREATE", "DOSE", "QUIT"]),
      "event names unchanged from the simplelog era");
check(events.every(e => typeof e.event_id === "number"), "every event carries a numeric event_id");
// Pin the actual catalog codes. A mistyped OGDEvents path yields undefined
// silently, and a plausible-looking wrong code is worse than a crash: it
// mis-aligns this game against every other game in cross-game analyses.
check(JSON.stringify(events.map(e => e.event_id)) === JSON.stringify([3100, 7110, 4504, 1103]),
      "event_ids are the reserved catalog codes 3100/7110/4504/1103");
check(events.every(e => "event_data" in e), "every event carries event_data (log.php rejects v1.0 events without it)");
check(events.every(e => "game_segment" in e), "game_segment carries the level");

// --- OGD 1.0 enrichment -------------------------------------------------
check(events.every(e => "game_state" in e), "every event carries game_state");
const states = events.map(e => JSON.parse(e.game_state));
check(states.every(s => Object.keys(s).join(",") === "nb,rs,dz"),
      "game_state has the same three keys on every event (nb,rs,dz), as the schema requires");
check(states.every(s => typeof s.nb === "number" && typeof s.rs === "number" && typeof s.dz === "number"),
      "game_state values are all plain scalars - no arrays, no nesting");
// The DOSE event must describe the state BEFORE the dose, not after it.
const dose = events.find(e => e.event_name === "DOSE");
const doseState = JSON.parse(dose.game_state);
const doseData = JSON.parse(dose.event_data);
check(doseState.rs === doseData.beforeResistance,
      "DOSE game_state.rs is the pre-dose resistance, not the post-dose value");
check(doseState.dz === doseData.numDoses - 1,
      "DOSE game_state.dz excludes the dose being logged");
check(events.every(e => "session_sequence_index" in e), "session_sequence_index present");

// The endpoint must be whatever the module ships with -- the port sets no override.
console.log("\nendpoint in use (module default, not overridden): " + url.origin + url.pathname);

console.log(failures === 0 ? "\nPASS" : "\n" + failures + " FAILURE(S)");
process.exit(failures === 0 ? 0 : 1);
