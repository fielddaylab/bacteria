# Bacteria Resistance

A Yard game about antibiotic resistance. Players spawn bacteria, apply
antibiotic doses, and watch resistance evolve across three levels.

    make bundle   # build the OGD logger bundle (esbuild)
    make test     # logger smoke test: asserts the real wire format, no network
    make bytes    # byte budget: baseline vs enriched POST bodies
    make build    # produce dist/ for the Vault CDN
    make server   # play locally at http://localhost:8000

## Telemetry / data schema

Bacteria logs to OpenGameData through the `opengamedata-log-js` package
(`src/utils/ogdlog.entry.js`, bundled to `src/utils/ogdlog.bundle.js`). The
endpoint and schema version are inherited from the package — the game sets
neither.

Schema: **OGD 1.0**. `game_id` is `BACTERIA`, app version `1`, log version `1`.

### Elements sent on every event

| Element | Source | Value |
| --- | --- | --- |
| `game_id` | package | `BACTERIA` |
| `session_id` | package | 17-digit session identifier |
| `timestamp` | package | local time with UTC offset |
| `session_sequence_index` | package | 0-based counter within the session |
| `game_time` | package | seconds since the logger was constructed |
| `source_version` / `game_version` | package | `1` |
| `schema_version` | package | `1.0` |
| `log_version` | package | `1` |
| `platform` | package | `{ user_agent }` |
| `event_id` | game | standard catalog code, see below |
| `event_name` | game | unchanged from the pre-1.0 era |
| `event_data` | game | per-event fields, see below |
| `game_segment` | game | `{ level }` — the current level |
| `game_state` | game | `{ nb, rs, dz }` — see below |

Not sent, left at the schema default: `player_id`, `instance_id`, `condition`,
`game_configuration`, `player_history`, `authoritative_timestamp`,
`private_metadata`.

### `game_state`

A snapshot of the simulation **in the instant before the event**, so any event
can be interpreted in context. Three scalars with short keys, because this
object is serialised into every single event:

| Key | Meaning |
| --- | --- |
| `nb` | bacteria alive on screen (`grid.n_nodes`) |
| `rs` | mean antibiotic resistance of the bad bacteria, 2 d.p. (`grid.ave_badb_biot_resist`) |
| `dz` | antibiotic doses applied so far this session |

For `DOSE` these are the pre-dose values: the counts and resistance the player
was looking at when they chose to dose. The post-dose values are in that
event's `event_data` as `afterResistance` / `numBacteriaKilled`.

### `game_segment`

`{ "level": <int> }`. The level rides here rather than being duplicated into
`game_state`, per the OGD 1.0 standard. It also remains in `event_data.level`
for continuity with pre-1.0 queries.

### Events

Event ids are reserved codes from the OpenGameData event catalog
(`opengamedata/ogd-standards`), read from the package's generated `OGDEvents.js`.

| `event_name` | `event_id` | Catalog type | Fires when |
| --- | --- | --- | --- |
| `BEGIN` | 3100 | Segmentation → Exclusive Topological Segments → StartSegmentLevel | a level starts |
| `BACTERIA_CREATE` | 7110 | System Action → Entity/Resource Changes → CreateEntity | the player drags to spawn bacteria |
| `DOSE` | 4504 | Player Action → Resource Management → UseResource | an antibiotic dose is applied |
| `QUIT` | 1103 | Meta → Session Lifecycle → SessionEnded | the player leaves gameplay |

`event_data` fields, unchanged from the pre-1.0 era:

- `BEGIN` — `level`, `totalTime`
- `BACTERIA_CREATE` — `level`, `numberCreatedTotal`, `location` (`{col,row}`), `timeHeld`
- `DOSE` — `level`, `bacteriaOnScreen`, `numBacteriaKilled`, `timeSinceLastDose`,
  `beforeResistance`, `afterResistance`, `numDoses`
- `QUIT` — `level`, `totalTime`, `numBacteriaCreated`, `numAntibioticDoses`, `topResistance`

### Data volume

`make bytes` captures real POST bodies from the built bundle and compares the
enriched build against the pre-enrichment baseline. For a representative session
of 34 events (3 `BEGIN`, 18 `BACTERIA_CREATE`, 12 `DOSE`, 1 `QUIT`):

| | total | mean bytes/event |
| --- | --- | --- |
| baseline (`event_id` + `game_segment` only) | 22,628 B | 665.5 |
| enriched (adds `game_state`) | 24,710 B | 726.8 |

**+2,082 B, +9.20%.** The budget is under 20%, so this is implemented. CI fails
the build if the figure reaches 20%.

`game_configuration` (grid dimensions) was measured at a further +7.51% and
**dropped**: it is a build-time constant, so it would add an identical value to
every row for 45% of the total enrichment cost. It is still reported by
`make bytes` as a rejected candidate, so the cost stays reproducible.
