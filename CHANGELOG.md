# Changelog

Version numbers follow [semantic versioning](https://semver.org): 0.x while things are still moving. The number shown in the footer comes from the `VERSION` file.

## 0.2.1 — 2026-11-29

- **Strategy** is in the main menu: every race engineering sheet by event, with "New plan" per event.
- **Logins:** a person's page has "Create login" (role and email, temporary password shown once); a Settings link sits in the top bar for owners and admins.
- Removed the "Enter tread" button from the dashboard.

## 0.2.0 — 2026-11-28

Fuel jugs, and the strategy sheet lined up with the real race engineering workbooks.

- **Fueling per event:** fuel rig or fuel jugs (Edit event), with a fuel density per event (team default 6.05 lb/gal).
- **Fuel jug register** (Garage → Fuel jugs): number, serial, size and dry weight for each jug.
- **Jug weights** per stop (strategy page): before/after weights, fuel in each jug and fuel used, totals, flags for a missing after weight or an after heavier than before, "Unused" button, values kept on the device until saved. Stop N feeds the Nth pit lap automatically. Crew with garage access can weigh without taking control of the lap log.
- **Jugs to full, jugs to end, jugs to finish** on jug events; fuel per jug from the plan, else measured at the latest stop, else 22 L.
- **Measured L/lap** from the fuel that went in at a stop, and a "!" when more went in than the estimate said would fit.
- **Per-driver fuel rates** (green / yellow / fuel save) and a **Fuel save** toggle on laps (key f), replacing the sheet's "LanceY" / "LanceFS" rows.
- Strategy formulas now follow the latest sheet: fuel-in-car readings set that row's fuel, laps to go includes the lap in progress (+1), max laps, fuel to end includes one more lap, stint time resets at every stop. See docs/strategy-formulas.md for each column, including the spreadsheet bugs not copied.
- Fix: routes with camelCase parameters (removing a loyalty number, taking a part out of a set) never matched.

## 0.1.0 — 2026-11-28

First build.

- **Core:** front controller, router, team-scoped data access with an automatic change log, database-backed sessions, CSRF protection, setup wizard, roles, members and temporary passwords.
- **Events:** cars entered, roster with quick add, track sessions with derived distance, open-items list.
- **Garage:** part types, serialized parts, bulk add, sets, install/swap by corner, mileage and heat cycles from sessions, tread readings (inside/center/outside), wear chart and rate, end-of-life and wear flags.
- **Logistics:** links, travel, lodging and rooms, schedule by day, meals, reusable doc text with per-event overrides, team doc with print to PDF and an unlisted share link.
- **Strategy:** fuel and stint plan, live lap log with one editor and many viewers, offline outbox, pit window and fuel-to-finish, log the race as a session, CSV export.
- **Setups:** plain-text sheet templates, setups by corner and axle, immutable versions with change deltas, compare any two versions, print, sessions linked to the setup they ran.
- **Jobs:** job lists per event or car, reusable templates, one-tap check-off, assignees and due dates, my jobs.
- **People:** contact details and preferences; allergies and travel/loyalty numbers encrypted and permission-gated.
- **Import:** CSV import for tracks, crew and cars matching the existing spreadsheets.
