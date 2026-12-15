// Entry point bundled to src/utils/ogdlog.bundle.js by `npm run build:log` (esbuild).
//
// Bacteria loads its scripts as plain <script> tags, so the ES module package
// opengamedata-log-js cannot be imported by the game directly. This entry
// bundles it to an IIFE and publishes the pieces the game uses onto window,
// replacing the hand-rolled src/utils/simplelog.js.
//
// The logging endpoint is deliberately NOT set here: the module's shipped
// default is used as-is (per David's ruling, OGD1.0 migration).
import { OGDLogger, OGDEvents } from "opengamedata-log-js";

window.OGDLogger = OGDLogger;
window.OGDEvents = OGDEvents;

// Event codes from the OpenGameData event standard that Bacteria's four
// existing events map onto. Names are unchanged from the simplelog era so the
// game's event semantics are identical; only the transport changed.
window.BacteriaEvents = Object.freeze({
    // "BEGIN" - a challenge/level starts
    BEGIN: {
        id: OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel,
        name: "BEGIN"
    },
    // "QUIT" - the player leaves gameplay or the page unloads
    QUIT: {
        id: OGDEvents.Meta.SessionLifecycle.SessionEnded,
        name: "QUIT"
    },
    // "BACTERIA_CREATE" - the simulation spawns bacteria
    BACTERIA_CREATE: {
        id: OGDEvents.SystemAction.EntityResourceChanges.CreateEntity,
        name: "BACTERIA_CREATE"
    },
    // "DOSE" - the player applies a dose of antibiotic
    DOSE: {
        id: OGDEvents.PlayerAction.ResourceManagement.UseResource,
        name: "DOSE"
    }
});
