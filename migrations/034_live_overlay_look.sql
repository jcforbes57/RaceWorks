-- Which overlay look a car's OBS page uses, and where its blocks sit.
--
-- assets.live_look: 'b' (TV broadcast) or 'c' (minimal HUD); NULL means 'c'.
-- assets.live_layout: JSON of block placements that replace the look's defaults,
-- e.g. {"hud": {"pos": "bl", "scale": 0.8}}. Checked on save (Live::cleanLayout).
ALTER TABLE assets ADD COLUMN live_look CHAR(1) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER live_youtube_url;
ALTER TABLE assets ADD COLUMN live_layout TEXT NULL AFTER live_look;
