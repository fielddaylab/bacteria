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

logger.setGameSegment({ level: 0 });
logger.logEvent(BacteriaEvents.BEGIN.id, BacteriaEvents.BEGIN.name, { level: 0, totalTime: 0 });
logger.logEvent(BacteriaEvents.BACTERIA_CREATE.id, BacteriaEvents.BACTERIA_CREATE.name,
    { level: 0, numberCreatedTotal: 3, location: "4,7", timeHeld: 120 });
logger.logEvent(BacteriaEvents.DOSE.id, BacteriaEvents.DOSE.name,
    { level: 0, bacteriaOnScreen: 12, numBacteriaKilled: 5, timeSinceLastDose: 900,
      beforeResistance: 0.1, afterResistance: 0.4, numDoses: 2 });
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
check(events.every(e => "event_data" in e), "every event carries event_data (log.php rejects v1.0 events without it)");
check(events.every(e => "game_segment" in e), "game_segment is present on every event");
check(events.every(e => "session_sequence_index" in e), "session_sequence_index present");

// --- each event's ACTUAL code, paired by position AND name -----------------
// `typeof event_id === "number"` only catches an undefined OGDEvents path. Both
// this test and src/utils/ogdlog.entry.js read the SAME BacteriaEvents map, so a
// wrong-but-valid mapping (DOSE pointed at CreateEntity, say) would satisfy a
// type check in both places and ship silently. Naming the expected enum path per
// event breaks that agreement: the test now states what each event MUST be
// rather than echoing whatever the map happens to say. The name is asserted
// alongside the code so a reordering fails loudly instead of quietly checking
// the wrong row.
const EXPECTED_EVENTS = [
    ["BEGIN",           OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel],
    ["BACTERIA_CREATE", OGDEvents.SystemAction.EntityResourceChanges.CreateEntity],
    ["DOSE",            OGDEvents.PlayerAction.ResourceManagement.UseResource],
    ["QUIT",            OGDEvents.Meta.SessionLifecycle.SessionEnded],
];
check(events.length === EXPECTED_EVENTS.length,
      "the batch holds exactly the " + EXPECTED_EVENTS.length + " events asserted below");
EXPECTED_EVENTS.forEach(([name, id], i) => {
    const e = events[i] || {};
    check(e.event_name === name && e.event_id === id,
          "events[" + i + "] is " + name + " carrying event_id " + id +
          " (got " + e.event_name + "/" + e.event_id + ")");
});

// --- literal pins: catch a silent upstream RENUMBERING ---------------------
// Every assertion above is expressed in enum paths, so it follows the package
// wherever it goes -- if opengamedata-log-js renumbered StartSegmentLevel from
// 3100 to something else, the game and this test would both move together and
// nothing would fail, while every already-collected row in the database kept
// the old code. These literals are the only check that can see that happen.
// There is no documented code table in this repo's readme.md to assert against,
// so the literal lives here with the enum it must equal named beside it.
// Verified against opengamedata-log-js 3.0.0-rc1 (package.json dependency).
check(OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel === 3100,
      "package code pin: Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel === 3100");
check(OGDEvents.SystemAction.EntityResourceChanges.CreateEntity === 7110,
      "package code pin: SystemAction.EntityResourceChanges.CreateEntity === 7110");
check(OGDEvents.PlayerAction.ResourceManagement.UseResource === 4504,
      "package code pin: PlayerAction.ResourceManagement.UseResource === 4504");
check(OGDEvents.Meta.SessionLifecycle.SessionEnded === 1103,
      "package code pin: Meta.SessionLifecycle.SessionEnded === 1103");

// --- payload VALUES, not just presence -------------------------------------
// The package serialises event_data and game_segment to JSON strings on the
// wire, so parse them back before inspecting. These assert the exact values
// this test passed in above: presence alone would pass even if the adapter
// dropped or rewrote the payload.
const dataOf = (e) => typeof e.event_data === "string" ? JSON.parse(e.event_data) : (e.event_data || {});
const segOf = (e) => typeof e.game_segment === "string" ? JSON.parse(e.game_segment) : (e.game_segment || {});

check(events.every(e => segOf(e).level === 0),
      "game_segment carries the level set via setGameSegment({level: 0})");

const begin = dataOf(events[0]);
check(begin.level === 0 && begin.totalTime === 0,
      "BEGIN event_data round-trips {level: 0, totalTime: 0}");

const create = dataOf(events[1]);
check(create.numberCreatedTotal === 3 && create.location === "4,7" && create.timeHeld === 120,
      "BACTERIA_CREATE event_data round-trips numberCreatedTotal=3, location=\"4,7\", timeHeld=120");

const dose = dataOf(events[2]);
check(dose.bacteriaOnScreen === 12 && dose.numBacteriaKilled === 5 &&
      dose.timeSinceLastDose === 900 && dose.beforeResistance === 0.1 &&
      dose.afterResistance === 0.4 && dose.numDoses === 2,
      "DOSE event_data round-trips all seven dose fields including the 0.1/0.4 resistances");

const quit = dataOf(events[3]);
check(quit.totalTime === 60000 && quit.numBacteriaCreated === 20 &&
      quit.numAntibioticDoses === 2 && quit.topResistance === 0.4,
      "QUIT event_data round-trips totalTime=60000, numBacteriaCreated=20, numAntibioticDoses=2, topResistance=0.4");

// The endpoint must be whatever the module ships with -- the port sets no override.
console.log("\nendpoint in use (module default, not overridden): " + url.origin + url.pathname);

console.log(failures === 0 ? "\nPASS" : "\n" + failures + " FAILURE(S)");
process.exit(failures === 0 ? 0 : 1);
