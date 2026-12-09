<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * The event debrief: every session (run sheet) summed up, with the event's
 * notes, on one page.
 *
 * Lap rules are the run sheet's own (public/js/strategy-engine.js stats()),
 * so the numbers match what the crew saw on the sheet:
 *   - a lap counts unless it's a pace lap;
 *   - best lap: the fastest timed lap that isn't a pace lap or left out
 *     ("Include" off);
 *   - average green: green-flag laps that aren't an in-lap or out-lap.
 * Laps are labelled as on the sheet: P1, P2… for pace laps, 1, 2, 3… after.
 */
final class Debrief {
	/** Kinds of event note, in the order they're reviewed. */
	public const KINDS = ['issue' => 'Issue', 'suggestion' => 'Suggestion', 'learned' => 'Learned', 'note' => 'Note'];

	public function __construct(private Scope $s) {
	}

	/** Every run sheet of the event, oldest first, each summed up. */
	public function sessions(string $eventId): array {
		$plans = $this->s->all(
			'SELECT sp.*, en.race_number, en.asset_id, a.nickname
			 FROM strategy_plans sp
			 LEFT JOIN event_entries en ON en.id = sp.entry_id AND en.team_id = sp.team_id
			 LEFT JOIN assets a ON a.id = en.asset_id AND a.team_id = sp.team_id
			 WHERE sp.team_id = :team_id AND sp.event_id = :event ORDER BY sp.race_start_at IS NULL, sp.race_start_at, sp.name',
			['event' => $eventId],
		);
		$names = [];
		foreach ($this->s->all('SELECT id, first_name, last_name, nickname FROM people WHERE team_id = :team_id') as $p) {
			$names[$p['id']] = $p['nickname'] ?: person_name($p);
		}
		$out = [];
		foreach ($plans as $plan) {
			$rows = $this->s->all(
				'SELECT seq, flag, driver_person_id, lap_ms, lap_source, is_pit, excluded, notes FROM strategy_laps
				 WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL ORDER BY seq',
				['plan' => $plan['id']],
			);
			$out[] = ['plan' => $plan] + self::summarize($rows, $names) + ['class_best' => $this->classBest($plan)];
		}
		return $out;
	}

	/**
	 * One session's laps summed up: per driver and overall (laps, best and
	 * its lap, average green lap, drive time) and the laps with a note.
	 *
	 * @param array<int, array> $rows the sheet's rows in order
	 * @param array<string, string> $names person id → name
	 */
	public static function summarize(array $rows, array $names): array {
		$blank = fn (?string $id, string $name) => ['id' => $id, 'name' => $name, 'laps' => 0, 'best_ms' => null, 'best_lap' => null, 'green_sum' => 0, 'green_n' => 0, 'drive_ms' => 0];
		$drivers = [];
		$all = $blank(null, 'All');
		$notes = [];
		$pace = 0;
		$race = 0;
		$prevPit = false;
		foreach ($rows as $r) {
			$isPace = $r['flag'] === 'P';
			$label = $isPace ? 'P' . (++$pace) : (string) (++$race);
			$id = $r['driver_person_id'];
			$key = $id ?? '';
			$drivers[$key] ??= $blank($id, $id === null ? 'No driver set' : ($names[$id] ?? 'Unknown'));
			$ms = $r['lap_ms'] === null ? null : (int) $r['lap_ms'];
			$isPit = (int) $r['is_pit'] === 1;
			if (!$isPace) {
				foreach ([&$drivers[$key], &$all] as &$b) {
					$b['laps']++;
					if ($ms !== null) {
						$b['drive_ms'] += $ms;
						if ((int) $r['excluded'] !== 1 && ($b['best_ms'] === null || $ms < $b['best_ms'])) {
							[$b['best_ms'], $b['best_lap']] = [$ms, $label];
							$b['best_driver'] = $drivers[$key]['name'];
						}
						if ($r['flag'] === 'G' && !$isPit && !$prevPit && (int) $r['excluded'] !== 1) {
							$b['green_sum'] += $ms;
							$b['green_n']++;
						}
					}
				}
				unset($b);
			}
			$prevPit = $isPit;
			if (trim((string) $r['notes']) !== '') {
				$notes[] = ['lap' => $label, 'driver' => $drivers[$key]['name'], 'lap_ms' => $ms, 'flag' => $r['flag'], 'is_pit' => $isPit, 'notes' => trim((string) $r['notes'])];
			}
		}
		$finish = function (array $b): array {
			$b['avg_green_ms'] = $b['green_n'] ? (int) round($b['green_sum'] / $b['green_n']) : null;
			unset($b['green_sum']);
			return $b;
		};
		// Drivers in the order they first drove.
		return [
			'drivers' => array_values(array_map($finish, array_filter($drivers, fn ($d) => $d['laps'] > 0 || $d['id'] !== null))),
			'overall' => $finish($all),
			'lap_notes' => $notes,
		];
	}

	/**
	 * The best lap in our class for the session: typed on the debrief (wins,
	 * as a correction), else from official timing. ['ms', 'by', 'source',
	 * 'session'] or null.
	 */
	public function classBest(array $plan): ?array {
		if ($plan['class_best_ms'] !== null) {
			return ['ms' => (int) $plan['class_best_ms'], 'by' => (string) $plan['class_best_by'], 'source' => 'typed', 'session' => null];
		}
		$key = $plan['timing_session'] ?? $plan['timing_seen_session'] ?? null;
		if ($key === null) {
			return null;
		}
		// One session may be known by two keys (Timing aliases), and class bests come under either: the browser's under the
		// session's key, the bridge's under its source's.
		$asset = $plan['entry_id'] ? $this->s->value('SELECT asset_id FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		$params = [];
		foreach ($asset === null ? [(string) $key] : (new Timing($this->s))->sessionKeys((string) $asset, (string) $key) as $i => $k) {
			$params['session' . $i] = $k;
		}
		$sql = 'SELECT * FROM timing_class_bests WHERE team_id = :team_id AND session_key IN (:' . implode(', :', array_keys($params)) . ')';
		if ($plan['timing_class'] !== null) {
			$sql .= ' AND class_name = :class';
			$params['class'] = $plan['timing_class'];
		}
		$rows = $this->s->all($sql . ' ORDER BY best_ms', $params);
		if (count($rows) !== 1 && $plan['timing_class'] === null) {
			return null;   // several classes and we don't know ours
		}
		$r = $rows[0] ?? null;
		return $r === null ? null : [
			'ms' => (int) $r['best_ms'],
			'by' => '#' . $r['best_car'] . ($r['best_name'] ? ' ' . $r['best_name'] : ''),
			'source' => 'official',
			'session' => $r['session_name'],
			'class' => $r['class_name'],
		];
	}

	/** The event's notes, open ones first, then by kind and time. */
	public function notes(string $eventId): array {
		return $this->s->all(
			"SELECT n.*, a.nickname AS car_name, sp.name AS plan_name,
				COALESCE(NULLIF(u.name, ''), u.email) AS author, COALESCE(NULLIF(r.name, ''), r.email) AS reviewer
			 FROM event_notes n
			 LEFT JOIN assets a ON a.id = n.asset_id AND a.team_id = n.team_id
			 LEFT JOIN strategy_plans sp ON sp.id = n.plan_id AND sp.team_id = n.team_id
			 LEFT JOIN users u ON u.id = n.created_by
			 LEFT JOIN users r ON r.id = n.reviewed_by
			 WHERE n.team_id = :team_id AND n.event_id = :event
			 ORDER BY n.reviewed_at IS NOT NULL, FIELD(n.kind, 'issue', 'suggestion', 'learned', 'note'), n.created_at",
			['event' => $eventId],
		);
	}
}
