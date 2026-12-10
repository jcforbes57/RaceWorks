<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Telemetry\LapRows;

/** A run sheet's track session on the event's Sessions tab. */
final class RunSheetSession {
	/**
	 * Keep the event's Sessions tab in step with the lap log: a run sheet
	 * with laps is a track session, so its laps count toward the car's and
	 * every installed part's mileage without typing them in twice. Called
	 * after every lap save; the same session is updated, never duplicated.
	 * Pace laps count, as they're still distance on the car. If every lap
	 * is deleted, a session this made is removed again.
	 *
	 * Returns the lap count, or null when the run sheet has no car.
	 */
	public static function syncTrackSession(Scope $s, array $plan, bool $audit = true): ?int {
		// Under the plan row's lock, reading session_id afresh: two syncs at
		// once (a telemetry lap and the event page) mustn't both create one.
		return $s->transaction(function () use ($s, $plan, $audit) {
			$plan['session_id'] = $s->value('SELECT session_id FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['id']]);
			return self::syncTrackSessionLocked($s, $plan, $audit);
		});
	}

	private static function syncTrackSessionLocked(Scope $s, array $plan, bool $audit): ?int {
		$assetId = $plan['entry_id'] ? $s->value('SELECT asset_id FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		if (!$assetId) {
			return null;
		}
		$existing = $plan['session_id'] ? $s->one('SELECT * FROM track_sessions WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['session_id']]) : null;
		$laps = (int) $s->value('SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL', ['plan' => $plan['id']]);
		if ($laps === 0) {
			if ($existing && ($existing['notes'] ?? '') === 'From the run sheet') {
				$s->update('strategy_plans', $plan['id'], ['session_id' => null], false);
				$s->delete('track_sessions', $existing['id']);
			}
			return 0;
		}
		$event = $s->findOrFail('events', $plan['event_id']);
		// Start: the planned start, else when the first lap was typed.
		$firstMs = $s->value('SELECT MIN(entered_ms) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL', ['plan' => $plan['id']]);
		$start = $plan['race_start_at'] ?? ($firstMs ? gmdate('Y-m-d H:i:s', intdiv((int) $firstMs, 1000)) : ($existing['starts_at'] ?? Time::nowUtc()));
		$data = [
			'event_id' => $event['id'],
			'asset_id' => $assetId,
			'layout_id' => $event['layout_id'],
			'kind' => $plan['mode'] ?? 'race',
			'name' => $plan['name'],
			'starts_at' => $start,
			'laps' => $laps,
		];
		if ($existing) {
			// Only write when something changed, so the change log doesn't get a line for every lap.
			if (array_diff_assoc(array_map('strval', $data), array_map('strval', array_intersect_key($existing, $data)))) {
				if ($audit) {
					$s->update('track_sessions', $existing['id'], $data);
				} else {
					LapRows::write($s, 'track_sessions', $existing['id'], $data);
				}
			}
		} else {
			$sessionId = $s->insert('track_sessions', $data + ['notes' => 'From the run sheet'], $audit);
			$s->update('strategy_plans', $plan['id'], ['session_id' => $sessionId], false);
		}
		return $laps;
	}
}
