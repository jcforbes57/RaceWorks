-- Lap flags: R (red flag, session stopped) and B (black flag to every car,
-- all to the pits) join G, Y, GY, YG and P. Both burn fuel at the caution
-- rate and are never green laps.
ALTER TABLE strategy_laps MODIFY flag ENUM('P','G','Y','GY','YG','R','B') NOT NULL DEFAULT 'G';
