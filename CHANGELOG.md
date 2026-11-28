# Changelog

Version numbers follow [semantic versioning](https://semver.org): 0.x while things are still moving. The number shown in the footer comes from the `VERSION` file.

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
