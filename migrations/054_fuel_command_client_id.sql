-- 054_fuel_command_client_id.sql — the browser's id for a "Refuelled now" or
-- "Undo last refuel" press (a UUID it makes per press). A request that times
-- out on the browser may still have been stored; sending it again with the
-- same id returns the stored command instead of making a second one, whatever
-- its status, so one press never refuels or undoes twice. NULL from pages
-- that send none.

ALTER TABLE fuel_commands ADD COLUMN client_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER asset_id;
ALTER TABLE fuel_commands ADD UNIQUE KEY uq_fuel_commands_client (team_id, client_id);
