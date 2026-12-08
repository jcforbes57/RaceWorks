# Used dash backfill

`bin/dash-backfill.php` fills a plan's blank Used dash cells from bridge readings the live ingest never got (link holes). It writes only rows that exist, are not pit rows and have no Used dash. Each filled cell is marked as telemetry's (`telemetry_fuel_done`), written to the audit log, and the plan's revision is bumped once so open sheets reload. Without `--apply` it only lists what it would do.

    php bin/dash-backfill.php <plan-id> <readings.json>            # dry run
    php bin/dash-backfill.php <plan-id> <readings.json> --apply

## Race1, 2026-12-05 (WRL COTA)

- `race1-20261205-dash.json`: the readings, from `race1-counter-at-line.py` over the bridge's recorded samples and the sheet's export. A reading is the injector count (calc_fuel_used_l) at the official crossing. That is the value the live ingest puts in Used dash, so it is in the sheet's own units. Only counts the bridge marked trusted are included. These run until 17:00Z; after that, link-hole estimates made the count untrusted.
- `race1-20261205-dryrun.txt`: the dry run against a copy of the sheet. It would fill rows 1, 2, 3, 12, 24 and 27.
- Plan id: `01a229e5-92f2-7227-934e-8a35ba6b3c5e`.
- The fix is `bin/one-off/race1-20261205-dash-backfill.sql`, generated from the JSON with the same rules as the script. A database that ran it as migration 045 keeps that row in `schema_migrations`; elsewhere it matches nothing. The script stays for future gaps.
