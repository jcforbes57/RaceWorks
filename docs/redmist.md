# Red Mist live timing, as RaceWorks uses it

Red Mist (redmist.racing, "Red Mist Timing & Scoring") is an open-source (MIT)
timing platform. World Racing League runs on it (organization 1; COTA 2026 is
event 540 with race sessions 34 and 35, Sebring is 485). RaceWorks reads it in
the browser as the run sheet's primary live timing source; Race Monitor is the
backup (`public/js/timing-source.js` decides which).

Every claim below is marked:

- **[verified]**: seen in a response from api.redmist.racing, or read in the
  server's own source code where the code leaves no doubt.
- **[client]**: what Red Mist's own web app (redmist.racing) does, read from
  its shipped JavaScript. It works for their users, so it is strong evidence,
  but we haven't watched it on the wire.
- **[guess]**: inferred, not yet confirmed. Each one names what would settle it.

Sources (all public, read 2026-12-07):

- Backend: github.com/bgriggs/redmist-timing-scoring-backend.
  `RedMist.Backend.Shared/Hubs/StatusHub.cs`,
  `RedMist.Backend.Shared/Utilities/SignalRExtensions.cs`,
  `RedMist.StatusApi/Program.cs`, `RedMist.StatusApi/Controllers/EventsControllerBase.cs`,
  `RedMist.StatusApi/Controllers/V2/EventsController.cs`,
  `RedMist.EventProcessor/EventStatus/PipelineBlocks/UpdateConsolidator.cs`.
- Models and decoders: github.com/bgriggs/redmist-timing-common,
  `RedMist.TimingCommon/TypeScript/generated/decode-functions.ts` (MessagePack
  arrays), `from-json-functions.ts` (JSON keys), `flags.ts`, `pit-phase.ts`.
- Web app: https://redmist.racing, `appconfig.production.json`,
  `chunk-RVKYB242.js` (hub client), `chunk-FELU55C6.js` (REST client),
  `main-7TW3DXJV.js` (live page: merge of patches), `chunk-Y23HE5YI.js`
  (config loading).

## Endpoints

| What | URL | Auth |
| --- | --- | --- |
| REST base | `https://api.redmist.racing/status` | |
| Hub | `wss://api.redmist.racing/status/event-status` | none needed [verified: `StatusHub` has `//[Authorize]` commented out, and a code comment says "The hub itself is not [Authorize]d"; on 2026-12-07 an anonymous connection's MessagePack handshake was accepted and it stayed open 8 s after a ping (no subscribe), `/tmp/claude-1000/rw-redmist/capture/handshake-anonymous.log`] |
| Event list | `GET /v2/Events/LoadLiveAndRecentEvents` | anonymous [verified: 200 without a token; `[AllowAnonymous]`] |
| Snapshot | `GET /v2/Events/GetCurrentSessionState?eventId=N` | anonymous [verified in source: `[AllowAnonymous]`, rate-limited by the "current-session-polling" policy; an event with no live session answers 404 anonymously, verified for 540 and 576. The v1 `GetCurrentSessionStateJson` answers 401 without a token.] |
| Token | `POST https://auth.redmist.racing/realms/redmist/protocol/openid-connect/token` | client-credentials grant with a Red Mist developer's client id and secret; a 300 s Bearer token [verified] |
| Sessions | `GET /v2/Events/LoadSessions?eventId=N` | anonymous [verified] |

- The URLs come from `https://redmist.racing/appconfig.production.json`
  (`serviceBaseUrlStatusApiClient`, `hubUrl`) [verified].
- CORS allows any origin, with credentials [verified: `Program.cs`
  `SetIsOriginAllowed(_ => true)`; a request with `Origin: https://example.org`
  got `access-control-allow-origin: https://example.org`]. So a RaceWorks page
  can call it straight from the browser.
- Private events need an access code (`X-Event-Access-Code` header on REST,
  `SubscribeToEventV2WithCode` on the hub). WRL's events are public
  (`priv: false` in the list) [verified].

### Event list (JSON)

`LoadLiveAndRecentEvents` answers JSON when asked with
`Accept: application/json`, MessagePack with `Accept: application/x-msgpack`
[verified: `[Produces("application/json", "application/x-msgpack")]`, and a
plain request got JSON]. The newest 25 unarchived events, live or not.
JSON keys (`eventListSummaryFromJson`) [verified against a response]:

| key | meaning |
| --- | --- |
| `eid` | event id |
| `oid`, `on` | organization id and name ("World Racing League") |
| `en` | event name |
| `ed` | event date, `YYYY-MM-DD` (its first day) |
| `l` | live now |
| `t` | track name ("Circuit of the Americas") |
| `priv` | private (needs an access code) |
| `sim`, `arch` | simulation, archived |

### Snapshot (MessagePack only)

`GetCurrentSessionState` proxies the event's processor and always answers
`application/x-msgpack` [verified in source]: one SessionState array, decoded
like the session patch below (every field present). The web app fetches it
with `Accept: application/x-msgpack` and decodes with `decodeSessionState`
[client], on load and every 5 s while the page is open [client]. RaceWorks
fetches it once when it connects, after a `ReceiveReset`, and after every
reconnect, never on a timer.

## The hub: SignalR over a WebSocket

ASP.NET Core SignalR. The server registers the JSON protocol (SignalR's
default) and MessagePack [verified: `AddSignalR(...).AddMessagePackProtocol(...)`
with `ContractlessStandardResolver`]. The web app uses MessagePack with
`skipNegotiation: true` and the WebSocket transport, and an empty access
token when not signed in [client: `buildConnection`, `getToken`]. RaceWorks
does the same: MessagePack, no negotiate request.

With Red Mist developer credentials in `config.php` (`'redmist' =>
['client_id', 'client_secret']`), the server mints a token
(`src/RedMistToken.php`, the client-credentials grant, one token shared until
30 s before it expires) and the run sheet fetches it from
`GET /strategy/{id}/redmist-token`, which returns only `{token, expires_utc}`.
The page sends it as `Authorization: Bearer` on the snapshot and as
`?access_token=` on the hub URL, as Red Mist's own client does (a browser
can't set headers on a WebSocket). Without credentials the page reads
anonymously.

Server timing [verified: `SignalRExtensions.cs`]: KeepAlive 15 s (the server
pings at least that often), ClientTimeout 60 s (it drops a client it hasn't
heard from for 60 s), Handshake timeout 30 s.

### Wire format

This is the standard SignalR hub protocol (dotnet/aspnetcore
`src/SignalR/docs/specs/HubProtocol.md`); nothing Red Mist-specific.

1. Open `wss://api.redmist.racing/status/event-status` (no query string
   anonymously; a signed-in client adds `?access_token=`) [verified:
   `Program.cs` reads `access_token` from the query on `/event-status`].
2. Handshake: send the text `{"protocol":"messagepack","version":1}` followed
   by the record separator `0x1E`. The server answers `{}` + `0x1E` (as a
   binary frame for a binary protocol), or `{"error":"..."}` + `0x1E`.
   Anything after the separator in that frame is already hub messages.
   [verified 2026-12-07: version 1 answered with `{}` + `0x1E`, 3 bytes in
   one binary frame, 0.4 s after opening; the web app sends version 2, which
   this server also accepts.]
3. After the handshake every frame holds one or more messages, each a
   VarInt length (7 bits per byte, low bits first, top bit = more) and then
   that many bytes of one MessagePack array:

| type | array | direction |
| --- | --- | --- |
| 1 Invocation | `[1, {}, invocationId \| nil, target, [args...], []]` | both |
| 3 Completion | `[3, {}, invocationId, resultKind, result?]`: 1 error (result is the message), 2 void, 3 has a result | server → client |
| 6 Ping | `[6]` | both |
| 7 Close | `[7, error \| nil, allowReconnect?]` | server → client |

- RaceWorks sends `[6]` every 15 s and treats 30 s with no frame at all as
  a dead socket (SignalR's own client defaults).
- Calls: `[1, {}, "1", "SubscribeToEventV2", [eventId], []]`. The Completion
  for id "1" says whether it worked (resultKind 1 with an error message,
  such as an access-code refusal, means it didn't) [client:
  `isAccessDeniedError` matches "access code", "Unauthorized", 401, 403].
- Dates inside messages are the MessagePack timestamp extension (type -1)
  [guess: MessagePack-CSharp's standard resolver writes `DateTime` that way].

### Hub methods (client → server) [verified: `StatusHub.cs`]

- `SubscribeToEventV2(int eventId)`, `SubscribeToEventV2WithCode(int, string?)`
- `UnsubscribeFromEventV2(int eventId)`
- also control logs and in-car driver mode, which RaceWorks doesn't use.

### Client events (server → client) [client: `registerEventHandlers`]

| target | argument | meaning |
| --- | --- | --- |
| `ReceiveSessionPatch` | one SessionStatePatch array | session fields that changed |
| `ReceiveCarPatches` | an array of CarPositionPatch arrays | car fields that changed |
| `ReceiveReset` | none | drop what you have; fetch the snapshot again |

The server collects changes for 20 ms and sends one session patch and one
batch of car patches per pass, each car's changes merged into one patch
[verified: `UpdateConsolidator`, `DebounceInterval = 20 ms`]. The session
patch carries `eventId` and `sessionId` [verified: set on every send].

## Shapes

MessagePack carries each model as an array indexed by its `[Key(n)]`
(`decode-functions.ts` reads them by index) [verified in source; the web app
decodes them the same way: its `_t` and `mt` are `decodeCarPositionPatch` and
`decodeSessionStatePatch`]. A patch is the same array with `nil` for "no
change"; the full models (snapshot) fill every index. The JSON names
(the stored laps `LoadSessionLaps` returns, `carPositionFromJson`) are the
short keys in the table.

### SessionState / SessionStatePatch

| idx | field | used by RaceWorks as |
| --- | --- | --- |
| 0 | eventId | |
| 1 | eventName | |
| 2 | sessionId | `session.sessionId` (and the lap key) |
| 3 | sessionName | `session.name` |
| 4 | lapsToGo | `session.lapsToGo` |
| 5 | timeToGo `"HH:MM:SS"` | `session.timeToGo` |
| 6 | localTimeOfDay | `session.timeOfDay` |
| 7 | runningRaceTime `"HH:MM:SS"` | sets `session.startedAt` (now − race time) |
| 8 | isPracticeQualifying | `session.sortMode` `'qualifying'` / `'race'` |
| 9, 10 | sessionStartTime, sessionEndTime (dates) | |
| 11 | localTimeZoneOffset | |
| 12 | isLive | `session.isLive` |
| 13 | eventEntries: `[[number, name, team, class], ...]` | car name and class |
| 14 | carPositions: full CarPosition arrays | |
| 15 | currentFlag (Flags) | `session.flag` (text), `session.flagCode` |
| 16 | flagDurations `[[flag, start, end], ...]` | |
| 17–24 | green/yellow/red time and laps, yellows, average speed, lead changes | |
| 25 | sections | |
| 26 | classColors `{class: "#rrggbb"}` | |
| 27 | announcements | |
| 28 | lastUpdated (date) | |
| 29 | classOrder | |
| 30, 31 | isSimulation, isArchived | |
| 32, 33 | track temperature °F, precipitation % | |
| 34, 35 | hasTelemetrySource, gpsSourceHealth | |
| 36, 37 | sectorLayout `[[index, label, length], ...]`, sectorSource | |

### CarPosition / CarPositionPatch

| idx | key | field | RaceWorks car field |
| --- | --- | --- | --- |
| 0 | eid | eventId | |
| 1 | sid | sessionId | |
| 2 | n | number (string) | `number`, `id` |
| 3 | tp | transponderId | |
| 4 | class | class | `classId` (the class name) |
| 5 | bt | bestTime `"HH:MM:SS.mmm"` | `bestMs` |
| 6 | bl | bestLap | `bestLap` |
| 7, 8 | ibt, btc | isBestTime, isBestTimeClass | |
| 9, 10 | cg, cd | in class: gap to the car ahead, difference to the leader (text; cg is blank for the leader and on some rows where the car ahead leads) | `classGapText`, `classDiffText` |
| 11, 12 | og, od | overall: gap to the car ahead, difference to the leader (text) | `gapText`, `diffText` |
| 13 | ttm | totalTime (race time at the line) | `totalMs` |
| 14 | ltm | lastLapTime | `lastMs` |
| 15 | llp | lastLapCompleted | `laps` |
| 16 | psc | pitStopCount | `pitCount` |
| 17 | lastLapPitted | lastLapPitted | `lastLapPitted` |
| 18, 19 | llo, llic | laps led overall, in class | |
| 20 | ovp | overallPosition | `position` |
| 21 | clp | classPosition | `classPosition` |
| 22–27 | osp, opg, icsp, cpg, ompg, cmpg | starting positions and positions gained | |
| 28 | pl | penalty laps ("penality" in their names) | `penaltyLaps` |
| 29 | pw | penalty warnings | `penaltyWarnings` |
| 30 | bf | black flags | `blackFlags` |
| 31 | enp | isEnteredPit | |
| 32 | psf | isPitStartFinish | |
| 33 | exp | isExitedPit | |
| 34 | ip | isInPit | `inPit` |
| 35 | lip | lapIncludedPit | `lapIncludedPit` |
| 36 | ln | lastLoopName | |
| 37 | st | isStale | `stale` |
| 38, 39 | flg, lflg | track flag, local flag (Flags) | `trackFlag` |
| 40 | lhlf | lapHadLocalFlag | |
| 41 | csec | completedSections | |
| 42 | plt | projectedLapTimeMs | `projectedMs` |
| 43 | lstt | lapStartTime | |
| 44 | dn | driverName | `driver` |
| 45 | did | driverId | `driverId` |
| 46 | vid | inCarVideo | |
| 47, 48 | lat, lon | GPS | `lat`, `lon` |
| 49 | mcs | currentStatus | |
| 50, 51 | iw, faic | impact warning, fastest average pace in class | |
| 52, 53 | temp, precip | | |
| 54 | spd | speedMph | `speedMph` |
| 55 | pet | pitEntryTime (date) | `pitEntryMs` |
| 56 | pdm | pitDurationMs | `pitDurationMs` |
| 57, 58 | sv, pse | speed violation, pit speed enforced | |
| 59 | fz | flaggingZone | |
| 60 | ds | driverSource ("rfidHelmet") | |
| 61 | hg | hasGps | |
| 62–65 | cgft, cdft, ogft, odft | gaps by fastest time | |
| 66 | lapposp | lapPositionPercent (0–100) | `lapPercent` |
| 67, 68 | sb, gh | signal bars, GPS health | |
| 69 | pph | pitPhase (PitPhase) | `pitPhase` |
| 70 | pst | pitStopStartTime (date) | `pitStopStartMs` |
| 71 | lpsd | lastPitStopDurationMs | `lastPitMs` |
| 72 | sec | sectors `[[index, lap, timeMs, invalid, personalBest, overallBest, classBest], ...]` | `sectors` |

Enums [verified: `flags.ts`, `pit-phase.ts`]:

- Flags: 0 Unknown, 1 Green, 2 Yellow, 3 Red, 4 White, 5 Checkered,
  6 Black, 7 Purple35, 8 Purple60, 9 Blue, 10 MeatBall, 11 Debris,
  12 WavingYellow. RaceWorks shows them as Race Monitor's words (Green,
  Yellow, Red, White, Finish, ...), so the flag chip and strategy.js need no
  change.
- PitPhase: 0 None, 1 EnteredPit, 2 InPitBox, 3 ExitingPit, 4 ExitedPit,
  5 InPit.

Stored WRL COTA laps (session 35, 9,686 rows) [verified]: times are
`"HH:MM:SS.mmm"`, gaps are seconds as text (`"12.163"`), `sec` and `csec` are
empty on every row (WRL doesn't publish sectors), `lat`/`lon`/`spd` are filled
for most cars, `ds` is `"rfidHelmet"`. Some pit fields hold placeholder
values (`pet` `"0001-04-11T00:00:26Z"`), so RaceWorks ignores a pit entry
time before 2000.

## Merging (RaceWorks' `RedMist.Session`)

What the web app does [client: `applySessionPatch`, `applyCarPatches`,
`handleReset`]: take each non-null field of a patch over the stored value;
ignore a car patch for a car it doesn't have yet (cars come from the snapshot's
`eventEntries` and `carPositions`); never read the session id from a patch
(patches carry only what changed); re-read the snapshot every 5 s while live
(`initializeLive`: `refreshStatus()` on a 5 s interval), which is where the
session id and name come from; on `ReceiveReset` clear only when the flag is
0, then read the snapshot.

RaceWorks (`public/js/redmist.js`) does the same, with these differences:

0. It re-reads the snapshot every 5 s only until the session is named, then
   every 15 s (every open sheet polls on its own); a 429 doubles the wait,
   up to 60 s, until a read works. A snapshot is older than any patch that
   arrived after it was asked for: a field such a patch set keeps the
   patch's value, a car's completed-lap count never goes down, and a
   snapshot asked for before a patch named another session id is dropped
   (and the snapshot read again at once). A patch never switches the
   session itself.

1. A car patch for an unknown car makes the car (it fills in as patches
   arrive) instead of waiting for the next snapshot.
2. On `ReceiveReset` it keeps everything and reads the snapshot at once; a
   different session id there starts afresh, the same one carries on.
3. Red Mist counts as live (`Feed.status.state === 'live'`, which the source
   choice reads) only once a snapshot has named the session: a non-zero id
   and a name. A connection that has none after 30 s is closed and retried.
   A failed snapshot read (429, a timeout) waits for the next poll.
4. It keeps the same car records as `RMonitor.Session` (Race Monitor), so the
   gaps box, Rivals, the track map, strategy and `RMonitor.gap/around/pitGhost`
   work unchanged. Red Mist's extras are additional fields on the car (the
   table above).
5. It derives what Race Monitor sends and Red Mist doesn't: a car's
   per-lap history (lap count and race time at each new lap) for gaps and
   trends; the crossings (lap, lap time, race time) for official laps; best-lap
   positions for practice and qualifying order.

A lap is complete when a patch raises `llp` (lastLapCompleted). Its race time
is `ttm` and its lap time `ltm`, from the same patch or a later one for the
same race time; RaceWorks pairs them by race time, as it does Race Monitor's
`$G` and `$J` [guess: the server's merge makes them arrive together; the
pairing copes either way].

When a lap crossed on the wall clock: the session's start (the earliest
now − `runningRaceTime`) plus the lap's race time, the same estimate as Race
Monitor's [guess: `runningRaceTime` and `totalTime` count from the same zero
as they do in Race Monitor; settled by comparing with a car's telemetry lap
end at the next event].

## Other series (ChampCar)

Nothing in the adapter names a series: the event's Red Mist id is
`events.redmist_event`, set from a pasted link, Suggest (date, track, series) or
Browse (any organization's recent events). What a feed carries depends on the
series' setup [verified 2026-12-08, stored laps]:

| | WRL (540/34) | ChampCar (575/46) |
|---|---|---|
| position, gaps, lap and race times, class, flags, penalties | yes | yes |
| in pit, lap included a pit | yes | yes |
| stop count, pit duration, last stop | yes | no |
| driver name, driver id | yes | no |
| GPS, speed, lap position | yes | no |
| sectors | no | no |
| `GetPitStops` | yes | 404 ("no Flagtronics driver and pit data") |

ChampCar has two organizations (5 and 25); an event of one carries its own race
times, not a copy of the other's. A car with no class has class `"0"`, which is
no class. Live fields for ChampCar are unverified (no event was live).

## Open questions

- Does the live hub accept an anonymous `SubscribeToEventV2` and send patches?
  The handshake is accepted anonymously (verified); the subscription is not yet
  seen, since no event has been live. The first live session settles it
  (`/tmp/claude-1000/rw-redmist/capture/`).
- Whether the server sends anything before `SubscribeToEventV2` completes.
- How often session patches arrive (the race clock suggests every second) and
  how often GPS moves.
- Red Mist has no published terms of use for third parties; the team should
  ask (redmist.racing/contact) before depending on it.

## Laps before this page connected

The hub sends no history, so a page opened or reloaded mid-race would know each car only from its next lap. On the first snapshot that names a session, `Feed.backfill` reads `Events/LoadSessionLaps?eventId=&sessionId=` (anonymous, no token) once. `Session.seedLaps` plays those rows through a scratch session, the same code as live patches, and adds the history points and crossings the page lacks (lap time, flag, driver, pit mark). What the live feed set stays. A failed read is tried again on a later snapshot, three times at most; the live feed carries on either way. Rivals then counts stints from lap 1, so its "?" and "≥" marks go. A Race Monitor-only page has no such read and shows them as before.

## Race reports (the whole field, after the fact)

An event's **Race report** tab (`EventsController::race`, `src/Reports/Race.php`) reads, all anonymous:

| What | URL | Kept in `feed_cache` |
| --- | --- | --- |
| The event's sessions | `Events/LoadSessions?eventId=` | `rm-sessions:E`, 5 minutes; merged with the sessions run sheets point at |
| Every car's laps | `Events/LoadSessionLaps?eventId=&sessionId=` | `rm-field:E:S`, compacted (`RedMistField::compact`); for good once `Exports/GetAvailability` says `sessionCompleted`, else 60 s |
| Pit lane times | `Exports/GetPitStops?…&format=json` | as for run sheets (`RedMistPitStops`) |

A 7-hour race is about 10,000 rows (about 7 MB as sent; the compact form keeps only what the report reads). What the analysis finds in Red Mist's data:

- `lip` marks both the in-lap and the out-lap of a stop. A stop's out-lap is sometimes left unmarked (a long stop, or one where the car crossed the line in the lane), so the lap after a marked run that is still over 15% slower than the class at that minute is taken as part of the stop, up to two laps.
- Pit lane times (`pitDurationMs`) are sometimes far too short to be real (3 or 8 seconds against a class median over a minute). The pit stop comparison (`Race::pits`) treats one under a fifth of the class median (`PIT_FLOOR`) as no reading; one far over (a red flag held in the lane) is drawn off the chart's end (`PIT_CAP`), its time kept.
- WRL teams pit under full-course yellow: in COTA Race 2 the winner (#678) made all 8 of its stops under caution. So a stop's cost is measured against what the class lapped in the same minute, not against green-flag pace.
- The flag is the flag at the line (`flg`), per car, so caution periods are read from the whole field's crossings (within a few seconds).
- Positions and gaps (`ovp`, `clp`, `cg`) are Red Mist's at each lap; the report orders the class by laps then race time and works gaps out itself, so a car that stopped is placed where it stopped.

