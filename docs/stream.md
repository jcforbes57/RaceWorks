# Stream admin

A car's live stream is run from RaceWorks: anyone who can edit the run sheet (`strategy.edit`, the permission that allows lap entry) sets the stream's mode from the run sheet's **Stream** light or the car's **Stream page**, and everyone who can see the sheet sees its status. The stream host (the overlay-server stack on zeus, `podium-tap/overlay-server/`) polls RaceWorks for the mode, applies it, and reports back. Every change is audited.

## What people see

- **Run sheet:** a **Stream** light in the feed strip, next to Telemetry and Live timing, shown only when the sheet's car has a stream record. Colour: grey off/hold/idle/auto, blue armed, amber standby, red live (with how long it has been live), dim when the host's last report is older than 30 s or there is none. A click opens the popover: host, applied mode, broadcast, car feed, YouTube (rate, fps), pull feed, the mode buttons (Hold, Auto, Live, Idle), an **Arm at** time and a link to the Stream page. Viewers see the status without the buttons. A mode asked for but not yet applied by the host shows as "…" on the light and "not applied yet" in the popover.
- **Stream page** (`/assets/{id}/stream`, linked from the car page and the popover): the same status, larger and polled every 3 s; the mode controls; the last 50 stream actions (who, when, old and new mode, the arm time); and, for people who can edit the sheet, the host key (**Set up the stream** / **New host key**) with the `config.env` lines. The key is shown once, right after it is made.
- **Going live** asks first: "Go LIVE for #979?", naming the car and its YouTube live URL (the car's *YouTube live URL* field). The server refuses `live` without `confirm=1`.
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
     "set_by":"Preston Brown", "set_at_utc":"2026-12-06T18:02:11Z"}

`id` is the stream record's uuid: the host tracks its applied seq per id, so a recreated record works. `401` for no key or a wrong one (also another car's), `404` for a car with no stream record. Before anyone has asked for anything: `seq` 0, `mode` `hold`, and `set_by`, `set_at_utc` and `arm_at_utc` are `null`. The host applies the mode only when `seq` is greater than the last it applied (kept in its state file), so a local `ovctl` change stands until someone changes the mode in RaceWorks again. On any error or timeout the host keeps its mode and retries. The request reads one row and writes nothing.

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

## Tests

`php tests/run.php` (the stream section at the end) and `node tests/stream.test.js` (`public/js/stream-core.js`: the light's colour and words, staleness, the status rows).
