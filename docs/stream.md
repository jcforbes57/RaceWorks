# Stream admin

A car's live stream is run from RaceWorks: anyone who can edit the run sheet (`strategy.edit`, the permission that allows lap entry) sets the stream's mode from the run sheet's **Stream** light or the car's **Stream page**, and everyone who can see the sheet sees its status. The stream host (the overlay-server stack on zeus, `podium-tap/overlay-server/`) polls RaceWorks for the mode, applies it, and reports back. Every change is audited.

## What people see

- **Run sheet:** a **Stream** light in the feed strip, next to Telemetry and Live timing, shown only when the sheet's car has a stream record. Colour: grey off/hold/idle/auto, blue armed, amber standby, red live (with how long it has been live), dim when the host's last report is older than 30 s or there is none. A click opens the popover: host, applied mode, broadcast, car feed, YouTube (rate, fps), pull feed, the mode buttons (Hold, Auto, Live, Idle), an **Arm at** time and a link to the Stream page. Viewers see the status without the buttons. A mode asked for but not yet applied by the host shows as "…" on the light and "not applied yet" in the popover.
- **Stream page** (`/garage/{id}/stream`, linked from the car page and the popover): the same status, larger and polled every 3 s; the mode controls; the settings (YouTube key and watch link, pull feeds, overlay: see Settings below); the last 50 stream actions (who, when, old and new mode, the arm time, settings changes); and, for people who can edit the sheet, the host key (**Set up the stream** / **New host key**) with the `config.env` lines. The key is shown once, right after it is made.
- **Going live** asks first: "Go LIVE for #979?", naming the car and its YouTube watch link (set on the Stream page). The server refuses `live` without `confirm=1`.
- **Arm times** are typed in local time: the track's time zone of the car's event that is on now (within a day), else the team's. A time that is not in the future is refused. `arm_at_utc` goes to the host in UTC.

The light uses the run sheet's existing state poll (`GET /strategy/{id}/state` gains a `stream` key, `null` when the car has no stream): no second poll. The cost per poll is one indexed query for the sheet's car, plus four small ones (car, who set it, zone, arm time) when the car has a stream.

## Setting up

1. Open the car's Stream page and press **Set up the stream**. This makes the record (host `zeus`, mode `hold`, `seq` 0) and shows a host key once.
2. Put the three lines it shows into the stream host's `overlay-server/config.env`:

       RW_STREAM_URL=https://<the RaceWorks address>
       RW_STREAM_ASSET=<the car's id>
       RW_STREAM_KEY=rws_...

   and restart the stream agent. With these unset the agent is off and the host works as it always has.
3. Within a few seconds the Stream page shows the host's status. **New host key** replaces the key; the old one stops working at once.

Migration `047_car_streams` adds the `car_streams` table. Run it before the code.

## The contract (RaceWorks and the stream host)

One record per car: `host_name` (text, "zeus"), `key_hash` (sha256 of the host key; the key is shown once on create/rotate), `mode` (`hold|arm|auto|live|idle`), `arm_at_utc` (only for `arm`), `seq` (up by one on every change a person makes; 0 until someone does), `set_by`/`set_at`, and the host's last status JSON (at most 8 KiB) with its receive time.

### Host to RaceWorks, every 3 s

`GET /api/stream/{asset_id}` with `Authorization: Bearer <host key>`:

    {"v":1, "id":"<the stream record's uuid>", "seq":17, "mode":"arm", "arm_at_utc":"2026-12-07T13:00:00Z",
     "set_by":"Preston Brown", "set_at_utc":"2026-12-06T18:02:11Z", "config_seq":5}

`config_seq`: see Settings. `id` is the stream record's uuid: the host tracks its applied seq per id, so a recreated record works. `401` for no key or a wrong one (also another car's), `404` for a car with no stream record. Before anyone has asked for anything: `seq` 0, `mode` `hold`, and `set_by`, `set_at_utc` and `arm_at_utc` are `null`. The host applies the mode only when `seq` is greater than the last it applied (kept in its state file), so a local `ovctl` change stands until someone changes the mode in RaceWorks again. On any error or timeout the host keeps its mode and retries. The request reads one row and writes nothing.

### Host to RaceWorks, every 5 s and right after applying a change

`POST /api/stream/{asset_id}/status` (same bearer key, JSON object body, no form token):

    {"v":1, "applied_seq":17, "mode":"armed", "mode_set_by":"raceworks seq 17 (Preston Brown)",
     "broadcast":{"state":"standby|live|off", "since_utc":"...", "arm_at_utc":"...|null", "arm_expires_utc":"...|null"},
     "car_feed":{"up":true, "last_frame_utc":"..."},
     "youtube":{"connected":true, "fps":29.9, "kbps":4600},
     "program_feed":{"enabled":true, "readers":1}}

RaceWorks keeps the body as sent with its receive time: `200 {"ok":true}`; `413` over 8192 bytes, `400` when it is not a JSON object (the last good status stays). Pages show a status older than 30 s (`Stream::STALE_S`, sent as `stale_s` with every stream; the host posts every 5 s and the sheet's editor polls every 10 s) as stale. Only the fields above reach the pages; anything else in the body is stored and never shown. The host never sends secrets.

### People to RaceWorks

- `POST /assets/{asset_id}/stream/mode` (session, form token, `strategy.edit`; JSON body `mode`, `arm_at` for arm as `YYYY-MM-DDTHH:MM` local, `confirm` `1` for live). Bumps `seq`, writes the audit entry, answers `{"ok":true,"stream":{...}}` or `422 {"error":...}`.
- `POST /assets/{asset_id}/stream/key` (same checks): make the record or replace its key. Replacing is refused unless the latest fresh status shows the host on hold or idle with the broadcast off; with no fresh status it is refused when arm, auto or live is asked for (set Hold or Idle first): a host whose key stops working keeps its mode, and RaceWorks could not stop it.

The mode buttons need `strategy.edit` but do not follow the run sheet's editing lock: anyone with the permission can change the mode, whoever holds the lock.
- `GET /assets/{asset_id}/stream.json` (signed in): the stream as the page polls it. It never contains the key or its hash.

### Audit

Entries are in `audit_log` with `entity_type` `car_streams` and the record's id: mode changes as `{"mode":[old,new],"arm_at_utc":[old,new],"seq":[old,new]}`; key events as `{"key":"created"|"rotated"}` (never the key or hash). They also appear in Settings → Change log as "car stream".

## Settings: YouTube key, pull feeds, overlay

On the Stream page, for anyone who can edit the run sheet (everyone who can see it sees them, without the secrets):

- **YouTube stream key:** write-only. Typed into a password field (8 to 128 of `A-Z a-z 0-9 _ . -`), stored encrypted in `car_streams.youtube_key_enc` (`Core\Crypto`, AES-256-GCM from `app_key`), sent only to the host, and never put in a page, `stream.json`, the audit log or a log file again; the page shows who set it and when. Parameters that carry it are `#[\SensitiveParameter]`, so an exception trace never shows it. Setting or replacing it while a fresh status shows the broadcast live or on standby needs `confirm=1` (the page asks): the host swaps to a key that differs from its own, restarting its encoder. `Core\Crypto::encrypt` marks its plaintext the same way. If `app_key` changes the key can't be read: the host is sent null (it keeps its own) and the page says to set it again.
- **Watch link:** the car's `live_youtube_url` (embedded on the public live page; named when going live). Edited here, also for a car with no stream record. rw.js strips `https://` from form fields before they are sent (the host's firewall), so the server puts it back when there is no scheme and checks the address, as the forms' `url` fields do (`Form::webAddress`).
- **Pull feeds** (`car_stream_feeds`): named records, each a secret path `pgm-` + 32 of `A-Za-z0-9_-`, stored encrypted in `path_enc`, at most 2 readers at a time and 5 feeds per car. Who a feed is for may hold contact details: only editors see it, and it stays out of the audit log. **Copy link** posts to `/garage/{id}/stream/feeds/{feed}/link` and gets `pull_base/path` (audited "link copied"), only while the host's status is fresh (an old address may have moved); the link is never in the page's HTML. A live feed whose path can't be decrypted (after an `app_key` change) is not sent to the host, so it is dropped there: the page shows it as "needs a new link" and the status rows count it, until Replace link mends it. Replace and Revoke lock the feed's row, so a replace racing a revoke finds it revoked. **Replace link** gives the feed a new path; **Revoke** wipes the path for good and keeps the record. The feed made by hand on the host (`tools/program-feed.sh`, the status's `program_feed`) is shown read-only while the host reports it on; revoke it on the host.
- **Overlay:** the car's `live_look` and the HUD's position in `live_layout` (`hud.pos`), the same settings as its OBS overlay page. A layout keeps the blocks of both looks (each page places only its own), so switching looks and back loses nothing.

Every change is audited on the stream record (`{"youtube_key":"set"|"replaced"}`, `{"feed":"created"|"link replaced"|"revoked"|"link copied","name":...}`, `{"overlay":{...}}`; never a key or path) and bumps `config_seq`, as does a look or layout change in the car's edit form.

### Host to RaceWorks: the settings

When the poll's `config_seq` differs from the last one the host applied for that `id`, and at every start, the host fetches `GET /api/stream/{asset_id}/config` (same bearer key; `no-store`; https only, except to localhost):

    {"v":1, "id":"...", "config_seq":5,
     "youtube":{"key":"..."|null, "set_at_utc":"...|null"},
     "pull_feeds":[{"id":"<feed uuid>", "name":"Speedvision", "path":"pgm-...", "max_readers":2}],
     "overlay":{"look":"c", "layout":{"hud":{"pos":"bl"}}|null}}

`youtube.key` null: keep the host's own key. `pull_feeds` is the complete list of feeds made here (a new path for the same id replaces it; a missing id is revoked); the hand-made `PROGRAM_PATH` feed is never in it and the agent never touches it. The host turns `overlay.layout` into the overlay page's URL overrides and reloads only the overlay.

The status gains (all optional): `"config":{"applied_seq":5, "error":null}`, `"pull_base":"rtmp://<public address>:1935"` (only `rtmp`/`rtmps` with a host and port, nothing after, is kept), `"pull_feeds":[{"id":"<feed uuid>", "up":true, "readers":1|null}]` (never paths) and `"overlay":{"look":"c"}`. The page shows "Settings: applied" once `config.applied_seq` reaches `config_seq`, and each feed's readers ("1 of 2", "not on the host yet").

### People to RaceWorks (session, form token, `strategy.edit`)

- `POST /assets/{id}/stream/youtube`: `key` (and `confirm`), and/or `watch_url`.
- `POST /assets/{id}/stream/feeds`: `name`, `for_whom`. `POST .../feeds/{feed}/replace`, `.../revoke`, `.../link` (JSON).
- `POST /assets/{id}/stream/overlay`: `look`, `pos` (blank for the default).

Migration `051_stream_settings` adds the settings columns and `car_stream_feeds`.

## Sentinel: check and apply

The car's Sentinel (in-car video unit) is read by the podium-tap bridge on the stream host, which holds the Sentinel login and the wanted values (its `[sentinel]` config; podium-tap docs/raceworks-api.md section 6). RaceWorks shows what it reports and queues **Check now** and **Apply** for it. It never changes Sentinel on its own.

- **Storage:** each bridge status report may carry a top-level `sentinel` list. The entry for each of the team's cars is kept in `sentinel_status` (one row per car), reduced to the fields shown (`Sentinel::clean`: state, serial, checked time, error, settings with key/label/ok/want/have, `start_needed`, device, last apply), with the bridge that sent it. Any rtmp URL's last path segment is masked as `•••` on the way in, in case a key ever slipped through. Entries for a car of another team, or none, are dropped.
- **Stream page → Sentinel:** the state in one line (as wanted, N settings differ, the bridge can't sign in, couldn't read, not read yet; with the read's age when stale: over 15 min, `Sentinel::STALE_S`), a table of setting / wanted / Sentinel has / ⚠, the device's status, the last three commands with their messages, and for editors **Check now** and **Apply** (Apply only while the last read shows drift and none is pending). Apply first lists the changes ("GPS overlay: on → off"). The list also says in red "Saving may stop the car's stream mid-session", and Apply sends `confirm_stream_risk: true`, always while the host's fresh status shows the car feed up (the server refuses an unconfirmed one then), and otherwise unless RaceWorks can see the car stopped: its telemetry standing still (every sample of the last 30 s under 1 mph, the latest under 10 s old and not over 2 s in the future (a device clock running fast), none more than 5 s apart: `sentinel.motion` "standing", trusted for 10 s after the page read it), or no telemetry for over 10 min ("idle") with a fresh host status showing the car feed down. When unsure it warns. The bridge saves without the confirmation only when its own telemetry shows the car standing for the last 30 s; if it refuses one anyway as the car may be moving, the next Apply warns (`apply_needs_confirm`; another failure does not).
- **Press Start:** while the report says `start_needed` (Sentinel saved settings nobody has started it with), the Sentinel section and the run sheet's Stream popover show an amber line "Sentinel has saved settings it has not started with: press Start at scc.candelaria-racing.com" with the link.
- **Run sheet:** the Stream light gets a ⚠ badge while Sentinel shows drift or a failed login, and its popover a Sentinel row. Nothing is blocked.
- **Commands** (`sentinel_commands`): `POST /assets/{id}/sentinel/check` and `/sentinel/apply` (session, form token, `strategy.edit`; JSON, apply with `confirm_stream_risk`), audited on the stream ("Sentinel Apply sent (stream risk confirmed)"). Refused when no bridge reports the car's Sentinel, an unconfirmed Apply while the host's fresh status shows the car feed up (`Stream::carFeedUp`), and Apply when the last read shows no drift. A second press while the same command (same kind and confirmation) is pending is that command. `GET /api/bridge` lists pending ones in the car's `commands` after its fuel commands, only to the bridge whose report last carried the car's Sentinel (the car must have a Podium device to be listed): `{"id","kind":"sentinel_check","created_utc"}` and `{"id","kind":"sentinel_apply","created_utc","confirm_stream_risk":bool}`. Acks come in the report's `commands` list (read once for fuel and Sentinel commands, `Bridge::acks`) and count only from that bridge; their messages are masked too. One nobody acked in 5 minutes is `expired` ("Expired, press again"); an ack that comes later is still recorded and says so ("Expired, then applied at 23:59:03 UTC: …"). Ack messages are masked, then cut to 250 characters; an ack the database refuses anyway is stored with a placeholder message (`Bridge::storeAcks`, shared with fuel commands), so one bad ack never fails the bridge's report. Commands are stamped from one clock read (`Telemetry\Convert::nowDt`), so two made within a second keep their order.

Migration `052_sentinel` adds `sentinel_status` and `sentinel_commands`.

## Tests

`php tests/run.php` (the stream and stream settings sections) and `node tests/stream.test.js` (`public/js/stream-core.js`: the light's colour, words and Sentinel badge, staleness, the status rows, the settings row, feed readers, the hand-made feed's row, the Sentinel summary, the press-Start line, what Apply changes and when it names the stream risk).
