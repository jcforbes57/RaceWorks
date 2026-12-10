<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;

/**
 * Sessions on the schedule and the run sheets tied to them (migration 063).
 *
 * The schedule is the truth. A fixed session (practice, qualifying, race) gives its run sheets their start
 * and length: saving the schedule item writes them into the sheets, and nothing else moves them. RaceWorks
 * takes no action of its own when a session starts late (often on purpose); if the schedule really changes,
 * the person edits the item and every sheet on it follows. Open track time (a test day) is different: you
 * go out when you choose, so its sheets keep their own start times.
 *
 * The start is copied onto the run sheet rather than read through the link, so everything that already
 * reads race_start_at (the sheet, the pit clock, telemetry, the dashboard) keeps working unchanged.
 */
final class ScheduleSessions {
	public const KINDS = ['practice' => 'Practice', 'qualifying' => 'Qualifying', 'race' => 'Race', 'open' => 'Open track time'];

	/** A session whose run sheets take their start and length from it. */
	public static function isFixed(?array $item): bool {
		return $item !== null && in_array($item['session_kind'] ?? null, ['practice', 'qualifying', 'race'], true);
	}

	/**
	 * What a fixed session gives its run sheets: the start, and the length when the item has an end.
	 *
	 * @return array{race_start_at: string, race_length_ms?: int}
	 */
	public static function timing(array $item): array {
		$out = ['race_start_at' => (string) $item['starts_at']];
		if ($item['ends_at']) {
			$ms = (strtotime($item['ends_at'] . ' UTC') - strtotime($item['starts_at'] . ' UTC')) * 1000;
			if ($ms > 0) {
				$out['race_length_ms'] = $ms;
			}
		}
		return $out;
	}

	/** The run sheet mode for a session kind: open track time is practice. */
	public static function mode(?string $kind): string {
		return in_array($kind, ['qualifying', 'race'], true) ? $kind : 'practice';
	}

	/**
	 * A schedule item was saved: its run sheets follow it. Sheets already in step aren't written, so the
	 * change log and open sheets only hear about a real change. Returns how many sheets changed.
	 */
	public static function push(Scope $s, string $itemId): int {
		$item = $s->find('schedule_items', $itemId);
		if ($item && $item['session_kind'] === null) {
			// No longer time on track: its run sheets keep their times and show as not on the schedule.
			$s->execute('UPDATE strategy_plans SET schedule_item_id = NULL WHERE team_id = :team_id AND schedule_item_id = :item', ['item' => $itemId]);
			return 0;
		}
		if (!self::isFixed($item)) {
			return 0;
		}
		$timing = self::timing($item);
		$changed = 0;
		foreach ($s->all('SELECT * FROM strategy_plans WHERE team_id = :team_id AND schedule_item_id = :item', ['item' => $itemId]) as $plan) {
			$diff = array_filter($timing, fn ($v, $k) => (string) $plan[$k] !== (string) $v, ARRAY_FILTER_USE_BOTH);
			if (!$diff) {
				continue;
			}
			$s->update('strategy_plans', $plan['id'], $diff);
			// Open copies of the sheet reload, and its track session (mileage) takes the new start.
			Plans::touch($s, $plan['id']);
			RunSheetSession::syncTrackSession($s, $s->find('strategy_plans', $plan['id']));
			$changed++;
		}
		return $changed;
	}

	/**
	 * The event's sessions a run sheet can be on, for a select: [item id => "Sat 10:00 AM · Race 1 · Race"].
	 *
	 * @return array<string, string>
	 */
	public static function options(Scope $s, string $eventId, string $zone): array {
		$out = [];
		foreach (self::sessions($s, $eventId) as $item) {
			$kind = self::KINDS[$item['session_kind']];
			// "Race · Race" says it twice: the kind only when the title doesn't already.
			$out[$item['id']] = Time::local($item['starts_at'], $zone, 'D g:i A') . ' · ' . $item['title']
				. (stripos((string) $item['title'], $kind) === false ? ' · ' . $kind : '');
		}
		return $out;
	}

	/** The event's sessions (schedule items on track), in time order. */
	public static function sessions(Scope $s, string $eventId): array {
		return $s->all(
			'SELECT * FROM schedule_items WHERE team_id = :team_id AND event_id = :event AND session_kind IS NOT NULL ORDER BY starts_at, title',
			['event' => $eventId],
		);
	}

	/**
	 * The session for a run sheet the weekend planner makes: one already on the schedule at that moment
	 * for that car or every car (the series schedule typed in first, say), else a new one for the car.
	 *
	 * @param array{event_id: string, entry_id: ?string, starts_at: string, ends_at: ?string, title: string, kind: string, notes: ?string} $want
	 */
	public static function findOrMake(Scope $s, array $want): string {
		$found = $s->one(
			'SELECT * FROM schedule_items WHERE team_id = :team_id AND event_id = :event AND starts_at = :start
			 AND (entry_id = :entry OR entry_id IS NULL) AND (session_kind IS NOT NULL OR title NOT LIKE :grid)
			 ORDER BY entry_id IS NULL, session_kind IS NULL, created_at LIMIT 1',
			['event' => $want['event_id'], 'start' => $want['starts_at'], 'entry' => $want['entry_id'], 'grid' => '%grid closed'],
		);
		if ($found) {
			if ($found['session_kind'] === null) {
				$s->update('schedule_items', $found['id'], ['session_kind' => $want['kind']]);
			}
			return $found['id'];
		}
		return $s->insert('schedule_items', [
			'event_id' => $want['event_id'],
			'starts_at' => $want['starts_at'],
			'ends_at' => $want['ends_at'],
			'title' => $want['title'],
			'session_kind' => $want['kind'],
			'entry_id' => $want['entry_id'],
			'is_internal' => 0,
			'on_clock' => 1,
			'notes' => $want['notes'],
		]);
	}
}
