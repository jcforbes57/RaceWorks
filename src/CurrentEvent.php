<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Telemetry\Fill;

/**
 * The event a car is entered in that is on at a moment. "On" is the event's dates in its own time zone (the
 * track's, else the team's), with a day's grace either side: Fill::eventCovers, the rule the bridge uses too.
 */
final class CurrentEvent {
	/**
	 * The car's entry in the event on at $utc ("Y-m-d H:i:s", UTC): { race_number, event_id, track_id, zone }, or
	 * null. With two on at once, the one that started last (then the lower id).
	 */
	public static function entry(Scope $s, string $assetId, string $utc): ?array {
		// A wide UTC window first (no zone is more than a day off UTC), then the exact test in the event's zone.
		$rows = $s->all(
			'SELECT en.race_number, e.id AS event_id, e.track_id, e.start_date, e.end_date, COALESCE(NULLIF(t.timezone, \'\'), tm.timezone) AS zone
			 FROM event_entries en
			 JOIN events e ON e.id = en.event_id AND e.team_id = en.team_id
			 LEFT JOIN tracks t ON t.id = e.track_id AND (t.team_id = e.team_id OR t.is_shared = 1)
			 JOIN teams tm ON tm.id = e.team_id
			 WHERE en.team_id = :team_id AND en.asset_id = :a
			   AND e.start_date <= DATE_ADD(DATE(:d), INTERVAL 3 DAY) AND e.end_date >= DATE_SUB(DATE(:d), INTERVAL 3 DAY)
			 ORDER BY e.start_date DESC, e.id',
			['a' => $assetId, 'd' => $utc],
		);
		foreach ($rows as $r) {
			if (Fill::eventCovers($r, (string) $r['zone'], $utc)) {
				return ['race_number' => $r['race_number'], 'event_id' => $r['event_id'], 'track_id' => $r['track_id'], 'zone' => (string) $r['zone']];
			}
		}
		return null;
	}
}
