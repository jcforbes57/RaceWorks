# Plan: one home for an event's sessions, schedule and run sheets

Status: Phases 1 and 2 built (December 2026), as one step and with the rule below in place of "offer to move".
Phase 3 is still a proposal.

## Decided: the schedule is the truth

A run sheet is tied directly to a session on the schedule (`strategy_plans.schedule_item_id`, migration 063), and
the schedule decides when it is:

- **Practice, qualifying and race sessions are fixed.** Saving the schedule item writes its start (and its length,
  when it has an end) into every run sheet on it (`ScheduleSessions::push`). On the run sheet's form those two fields
  are read-only, with a note to edit the session instead. If the schedule changes, the person edits the session: one
  edit, every car's sheet follows.
- **RaceWorks takes no action of its own.** A session that starts late (often on purpose) is still the scheduled
  session. Nothing watches the green flag or the first lap to move it, and the run sheet shows the scheduled start.
- **Open track time is the exception.** An all-day open test has one item (`session_kind = 'open'`), and the team
  goes out when it chooses: each run sheet on it keeps its own start.
- **Not every item is a session.** `session_kind` NULL means not on track (meetings, meals, "grid closed").
  Changing a session to that unlinks its run sheets, which keep their times.

Why copy the start onto the run sheet instead of reading it through the link? Everything that already reads
`race_start_at` (the sheet, the pit clock, telemetry matching, the dashboard) keeps working with no change. The cost is
keeping the copy in step, and there is exactly one writer for that: `ScheduleSessions::push`.

## The problem

One on-track session, say *Race 1, Saturday 10:00, 6 h*, is stored three times and shown in three places:

| Record | Table | Where it shows | What it is for |
|---|---|---|---|
| Schedule item | `schedule_items` | Logistics tab, at the bottom, below links, travel and lodging | When it happens: the team doc, the pit clock countdown, the dashboard's "Today's schedule" |
| Run sheet | `strategy_plans` | Run sheets tab, and the top-level **Run Sheets** menu | The live tool for one car in that session: lap log, fuel, stints |
| Track session | `track_sessions` | Sessions tab | What the car actually ran: laps and distance for car and part mileage, which setup it ran |

They are already made together. **Plan the weekend** (`StrategyController::weekend`) creates each run sheet *and* its schedule item(s)
in one step, and every lap saved on a run sheet writes its track session (`StrategyController::syncTrackSession`). But only the run
sheet and its track session are linked (`strategy_plans.session_id`). The schedule item shares a title and nothing else. So:

- Moving or renaming a run sheet leaves its schedule item and pit clock countdown behind.
- To see "what's on track Saturday, and is each car's sheet ready", you open three tabs.
- The dashboard's **Schedule** button opens Logistics, where the schedule is the fourth section down.
- **Plan the weekend** is a sub-page of Run sheets, though what it plans is the schedule.

There are real differences worth keeping:

- The schedule also holds things that aren't on track (drivers' meeting, tech, meals, load-out), and some items are internal.
- A run sheet belongs to **one car**. A session on the schedule often covers every car.
- A track session can exist **without** a run sheet (a shakedown or test day logged by hand), and it matters to the Garage
  and Parts (mileage) more than to the event.

## The idea

At an event, a **session** is a block of time on track. The schedule is the timeline of the event, and sessions are the
on-track rows of it. Each session row holds that session's run sheet per car, and the mileage shows on the row as laps
come in. So it's one tab, organised by day.

### Event tabs, before and after

| Now | Proposed |
|---|---|
| Overview · Roster · **Sessions** · **Logistics** · Team doc · **Run sheets** · Notes · Debrief | Overview · Roster · **Schedule** · Logistics · Team doc · Notes · Debrief |

- **Schedule** (new tab, `/events/{id}/schedule`): one block per day, as Logistics shows it now. An on-track row shows its
  mode tag (Practice / Qualifying / Race), and under it one chip per car: *#12 Red · Running · 84 laps*, linking to the run
  sheet. A car with no sheet for that session gets a "+ run sheet" chip. A row that isn't on track looks as it does today.
  Actions: **Plan the weekend** (now **Add sessions**), **+ Add item**, **Pit clock**.
  A **Mileage this event** fold at the bottom has the current Sessions tab's totals table, and **+ Log a session** for running with
  no run sheet. Those rows also appear on their day in the timeline, marked "logged by hand".
- **Logistics** keeps links, travel, lodging and meals: getting there and staying there.
- `/events/{id}/sessions` and `/events/{id}/strategy` keep working and forward to `/events/{id}/schedule`, as the
  `/garage` → `/parts` move did (`$moved` in `src/routes.php`).

### The top-level menu

**Run Sheets stays in the main menu** (decided December 2026): on a race weekend it has to be one tap from any page.
The event's Schedule tab is where run sheets are *made and organised*; the menu item is the fast way *in*. Worth
considering in Phase 3: have it open on the focus event's sheets (today's first) rather than every event's.

## How to get there

Each phase ships on its own and is useful by itself.

### Phase 1: one tab, no migration

- New `EventsController::schedule()` and `templates/events/schedule.php`. It merges by time: schedule items, run sheets
  (by `race_start_at`) and track sessions (by `starts_at`). A run sheet goes under the schedule item with the same
  start time and the same car (or an item for no car). If none matches, it shows as its own row, marked "not on the schedule".
- Move the Schedule section out of `templates/events/logistics.php`. Point the dashboard's **Schedule** button, the
  Overview counts, the weekend planner's breadcrumb and its redirect at the new tab.
- Forward the old tab URLs. Update `$eventTrail` uses in `src/Resources.php` (the `sessions` trail and the schedule item form).

Teaching note: matching by time is a deliberate stepping stone. It lets you see whether the merged view is right before
the data model changes. If the view is wrong, nothing has been migrated.

### Phase 2: link the records

- Migration: `strategy_plans.schedule_item_id` (nullable, `ON DELETE SET NULL`), plus a best-effort backfill. Match by
  event, car and start time. Anything that doesn't match stays unlinked and shows as in Phase 1.
- The weekend planner sets the link when it makes both.
- ~~Editing a run sheet's start time or name offers to move its schedule item too. Editing the schedule item offers to
  move its run sheets.~~ Replaced by "the schedule is the truth" above: the run sheet's start can't be edited while it
  is on a fixed session, and the session's sheets follow it without asking.
- Phase 1's time matching then only covers old, unlinked rows.

Teaching note: the link goes on the run sheet (many sheets → one item), not on the schedule item, because one session
on the schedule can have a sheet for each car. It's the same shape as `strategy_plans.session_id` → `track_sessions`.

### Phase 3: menu and naming

- The Run Sheets menu item opens on the focus event's sheets (see above).
- Rename **Plan the weekend** to **Add sessions** on the Schedule tab (the page title can stay).
- Car pages (Garage) get a **Sessions** list across events, since mileage is the car's story more than the event's.

## Tests to add

- PHP (database): the merged timeline. An item with two cars' sheets, a sheet with no item, and a session logged by hand, all
  on the right day in the event's time zone.
- PHP (database), phase 2: the backfill matches what it should and leaves the rest alone. Moving a run sheet moves its item
  only when asked.
- Routes: the old tab URLs forward, keeping their query.
