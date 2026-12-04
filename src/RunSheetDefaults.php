<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Run sheet basics that live elsewhere: the car's usable fuel capacity (on
 * the car) and the target lap time (on the event, since it depends on the
 * track). A new run sheet takes them; a run sheet saved with either left
 * blank takes them then.
 *
 * Changing the setting updates the run sheets that still have the old value
 * (so nobody changed them by hand), and only those of events that haven't
 * ended: a finished event's sheets are the record of what happened.
 */
final class RunSheetDefaults {
	public function __construct(private Scope $s) {}

	/** The usable fuel capacity (L) of an entry's car, or null. */
	public function tankForEntry(?string $entryId): ?float {
		if ($entryId === null || $entryId === '') {
			return null;
		}
		$v = $this->s->value(
			'SELECT a.tank_capacity_l FROM event_entries en JOIN assets a ON a.id = en.asset_id WHERE en.id = :id AND en.team_id = :team_id',
			['id' => $entryId],
		);
		return $v === null ? null : (float) $v;
	}

	/** The event's target lap time (ms), or null. */
	public function lapForEvent(?string $eventId): ?int {
		if ($eventId === null || $eventId === '') {
			return null;
		}
		$v = $this->s->value('SELECT target_lap_ms FROM events WHERE id = :id AND team_id = :team_id', ['id' => $eventId]);
		return $v === null ? null : (int) $v;
	}

	/**
	 * The tank to show on a new run sheet's form: the car's when every car
	 * entered agrees (the form's car picker starts on the first one, and
	 * another car's tank would be wrong), else null (filled on save).
	 *
	 * @param array<string, string> $entries id => label
	 */
	public function tankForForm(array $entries): ?float {
		$tanks = array_unique(array_map(fn ($id) => $this->tankForEntry((string) $id), array_keys($entries)), SORT_REGULAR);
		return count($tanks) === 1 ? reset($tanks) : null;
	}

	/**
	 * A run sheet being saved: blanks take the car's tank and the event's
	 * lap; still blank is an error, with where to set it.
	 *
	 * @param array<string, string> $errors
	 */
	public function fill(array $data, string $eventId, array &$errors): array {
		if (($data['tank_capacity_l'] ?? null) === null) {
			$data['tank_capacity_l'] = $this->tankForEntry($data['entry_id'] ?? null);
			if ($data['tank_capacity_l'] === null) {
				$errors['tank_capacity_l'] = 'Type the usable fuel capacity, or set it on the car (Garage → the car → Edit).';
			}
		}
		if (($data['target_lap_ms'] ?? null) === null) {
			$data['target_lap_ms'] = $this->lapForEvent($eventId);
			if ($data['target_lap_ms'] === null) {
				$errors['target_lap_ms'] = 'Type the target lap time, or set it on the event (Edit event).';
			}
		}
		return $data;
	}

	/**
	 * The car's capacity changed from $old to $new: its run sheets at events
	 * not yet over that still say $old follow. A sheet with another value was
	 * typed on purpose and stays; with no old value there's nothing to match.
	 * Returns how many run sheets changed.
	 */
	public function carTankChanged(string $assetId, ?float $old, ?float $new): int {
		if ($new === null || $old === null || abs($old - $new) < 0.005) {
			return 0;
		}
		return $this->follow(
			'SELECT sp.id FROM strategy_plans sp
			 JOIN event_entries en ON en.id = sp.entry_id
			 JOIN events e ON e.id = sp.event_id
			 WHERE sp.team_id = :team_id AND en.asset_id = :asset AND e.end_date >= :today AND ABS(sp.tank_capacity_l - :old) < 0.005',
			['asset' => $assetId, 'today' => gmdate('Y-m-d'), 'old' => $old],
			['tank_capacity_l' => $new],
		);
	}

	/** The event's target lap changed: its run sheets still on the old one follow (unless the event is over). */
	public function eventLapChanged(string $eventId, ?int $old, ?int $new): int {
		if ($new === null || $old === null || $old === $new) {
			return 0;
		}
		return $this->follow(
			'SELECT sp.id FROM strategy_plans sp JOIN events e ON e.id = sp.event_id
			 WHERE sp.team_id = :team_id AND sp.event_id = :event AND e.end_date >= :today AND sp.target_lap_ms = :old',
			['event' => $eventId, 'today' => gmdate('Y-m-d'), 'old' => $old],
			['target_lap_ms' => $new],
		);
	}

	/** Update the matching run sheets and bump each one's revision so open screens redraw. */
	private function follow(string $sql, array $params, array $set): int {
		$ids = $this->s->column($sql, $params);
		foreach ($ids as $id) {
			$this->s->update('strategy_plans', (string) $id, $set);
			$this->s->execute('UPDATE strategy_plans SET revision = revision + 1 WHERE id = :id AND team_id = :team_id', ['id' => $id]);
		}
		return count($ids);
	}
}
