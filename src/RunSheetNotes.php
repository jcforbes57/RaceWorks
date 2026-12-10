<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Telemetry\Fill;
use RaceWorks\Telemetry\PitStops;

/**
 * A run sheet's lap notes on the event's Notes tab and debrief (migration 064).
 *
 * Each lap with a note has an event note tied to it (event_notes.lap_id), so it can be given a kind and marked
 * reviewed like a note typed on the Notes tab. The lap stays the source of the text: the event note follows
 * the lap, and goes when the lap or its note does.
 *
 * Laps are written in many places (the lap form, the sheet's inline edits, planned notes, telemetry), so
 * rather than each of them keeping notes in step, the notes catch up when they are read: sync() runs before
 * the Notes tab, the debrief and the dashboard's count. Like the Schedule tab catching up track sessions.
 */
final class RunSheetNotes {
	/**
	 * Bring the event's lap notes up to date. Returns how many notes it added, changed or removed.
	 * Only real changes are written, so reading the Notes tab twice writes nothing the second time.
	 */
	public static function sync(Scope $s, string $eventId): int {
		$want = self::fromLaps($s, $eventId);
		$have = [];
		foreach ($s->all('SELECT * FROM event_notes WHERE team_id = :team_id AND event_id = :event AND lap_id IS NOT NULL', ['event' => $eventId]) as $n) {
			$have[$n['lap_id']] = $n;
		}
		$changed = 0;
		foreach ($want as $lapId => $w) {
			$n = $have[$lapId] ?? null;
			if ($n === null) {
				// Derived from the lap, so the change log doesn't get a line per lap note.
				$s->insert('event_notes', $w + ['event_id' => $eventId, 'lap_id' => $lapId, 'kind' => 'note'], false);
				$changed++;
				continue;
			}
			$diff = array_filter($w, fn ($v, $k) => (string) $n[$k] !== (string) $v, ARRAY_FILTER_USE_BOTH);
			unset($diff['created_at'], $diff['created_by']);
			if (!$diff) {
				continue;
			}
			if (isset($diff['body']) && $n['reviewed_at'] !== null) {
				// Something was added to a note already dealt with: it needs looking at again.
				$diff += ['reviewed_at' => null, 'reviewed_by' => null];
			}
			$s->update('event_notes', $n['id'], $diff, false);
			$changed++;
		}
		foreach (array_diff_key($have, $want) as $n) {
			// The lap was deleted, or its note cleared on the sheet.
			$s->execute('DELETE FROM event_notes WHERE team_id = :team_id AND id = :id', ['id' => $n['id']]);
			$changed++;
		}
		return $changed;
	}

	/**
	 * What the event's notes should hold for its laps: [lap id => columns]. The text a person typed, without
	 * the automatic pieces ("refuel detected", a pit stop waiting for its lap).
	 *
	 * @return array<string, array<string, mixed>>
	 */
	public static function fromLaps(Scope $s, string $eventId): array {
		$names = [];
		foreach ($s->all('SELECT id, first_name, last_name, nickname FROM people WHERE team_id = :team_id') as $p) {
			$names[$p['id']] = $p['nickname'] ?: person_name($p);
		}
		$out = [];
		$plans = $s->all(
			'SELECT sp.id, en.asset_id FROM strategy_plans sp LEFT JOIN event_entries en ON en.id = sp.entry_id AND en.team_id = sp.team_id
			 WHERE sp.team_id = :team_id AND sp.event_id = :event',
			['event' => $eventId],
		);
		foreach ($plans as $plan) {
			$rows = $s->all(
				'SELECT id, seq, flag, driver_person_id, lap_ms, is_pit, notes, entered_ms, created_by, created_at FROM strategy_laps
				 WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL ORDER BY seq',
				['plan' => $plan['id']],
			);
			$byId = array_column($rows, null, 'id');
			foreach (Debrief::lapNotes($rows, $names) as $ln) {
				$body = self::typed($ln['notes']);
				if ($body === '') {
					continue;
				}
				$lap = $byId[$ln['id']];
				$out[$ln['id']] = [
					'plan_id' => $plan['id'],
					'asset_id' => $plan['asset_id'],
					'body' => $body,
					'lap_label' => mb_substr(($ln['flag'] === 'P' ? 'Pace lap ' . substr($ln['lap'], 1) : 'Lap ' . $ln['lap']) . ($ln['is_pit'] ? ' (pit)' : '') . ' · ' . $ln['driver'], 0, 120),
					// Dated when the lap was, so the notes read in race order.
					'created_at' => $lap['entered_ms'] ? gmdate('Y-m-d H:i:s', intdiv((int) $lap['entered_ms'], 1000)) : ($lap['created_at'] ?? Time::nowUtc()),
					'created_by' => $lap['created_by'],
				];
			}
		}
		return $out;
	}

	/** A lap's notes without the pieces RaceWorks wrote itself. */
	public static function typed(string $notes): string {
		$machine = '/^(' . preg_quote(Fill::REFUEL_NOTE, '/') . '|' . str_replace(preg_quote('%s', '/'), '.*', preg_quote(PitStops::STOP_WAITING_NOTE, '/')) . ')$/i';
		$pieces = preg_split('/\R|' . preg_quote(PlannedNotes::JOIN, '/') . '/u', $notes) ?: [];
		$kept = array_filter(array_map('trim', $pieces), fn ($p) => $p !== '' && !preg_match($machine, $p));
		return implode(PlannedNotes::JOIN, $kept);
	}
}
