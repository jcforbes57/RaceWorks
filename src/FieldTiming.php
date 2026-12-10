<?php
declare(strict_types=1);

namespace RaceWorks;

/** Live field timing for a run sheet's pages (field-timing.js). */
final class FieldTiming {
	/**
	 * What field-timing.js needs for a run sheet (or its track map): the
	 * event's live timing (its Red Mist event, the primary, and its Race
	 * Monitor race, the backup; either may be missing), our car, every car we
	 * have entered, what a stop costs, and where to send our laps (null: this
	 * page doesn't). Null when the event has neither source.
	 */
	public static function boot(array $event, array $plan, mixed $car, int $pitLossMs, ?string $post): ?array {
		$race = $event['race_monitor_race'] ?: null;
		$redmist = $event['redmist_event'] ? (int) $event['redmist_event'] : null;
		if ($race === null && $redmist === null) {
			return null;
		}
		return [
			'race' => $race,
			'redmist' => $redmist,
			'car' => $car === null || $car === '' ? null : (string) $car,
			'ours' => array_values(array_filter(array_map('strval', scope()->column(
				'SELECT race_number FROM event_entries WHERE team_id = :team_id AND event_id = :event AND race_number IS NOT NULL', ['event' => $event['id']],
			)))),
			'pitLossMs' => $pitLossMs,
			'host' => (string) ($_SERVER['HTTP_HOST'] ?? ''),
			// Sends our car's laps to the server (kept for the car; fill the log when on).
			'post' => $post,
			// Live timing on for this sheet: off, no screen reads Red Mist or Race Monitor.
			'on' => (bool) $plan['timing_fill'],
			// Where the page gets a Red Mist token; null reads Red Mist anonymously.
			'redmistToken' => $redmist !== null && \RaceWorks\RedMistToken::configured() ? url('/strategy/' . $plan['id'] . '/redmist-token') : null,
		];
	}
}
