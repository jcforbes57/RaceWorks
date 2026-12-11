<?php
declare(strict_types=1);

namespace RaceWorks\Reports;

use RaceWorks\Core\Scope;

/**
 * What a report reads from the database: a session's logger export, and the layout for a car. The export is the
 * report's own upload (report_uploads), which the run sheet never reads; a session without one uses the run sheet's
 * Logger data import (strategy_logger) if it has one.
 */
final class Source {
	public function __construct(private Scope $s) {
	}

	/**
	 * A session's data, as one Builder session: its uploads in order, every run in them that is used, laps numbered
	 * on through the session (a race's second stint starts at the lap after the first's last), or null with none.
	 * stints: the same laps a run at a time, for the session report's bands. from: 'report' (its own uploads) or
	 * 'run sheet' (the run sheet's Logger data, its chosen run). uploads: Source::uploads.
	 *
	 * @return array{name: string, columns: list<string>, rows: list<array>, source: string, plan_id: string, from: string,
	 *               stints: list<array{name: string, columns: list<string>, rows: list<array>, source: string}>, uploads: list<array>}|null
	 */
	public function session(array $plan): ?array {
		$uploads = $this->uploads($plan['id']);
		$runs = [];
		$from = 'report';
		foreach ($uploads as $u) {
			foreach ($u['use'] as $b) {
				$runs[] = ['columns' => $u['columns'], 'rows' => $u['blocks'][$b], 'source' => $u['source']];
			}
		}
		if (!$uploads) {
			$row = $this->s->one('SELECT source_name, columns_json, rows_json FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $plan['id']]);
			if (!$row) {
				return null;
			}
			$from = 'run sheet';
			[$meta, $blocks] = self::decode($row);
			$at = max(0, min(count($blocks) - 1, (int) ($meta['block'] ?? 0)));
			$runs[] = ['columns' => self::columns($meta), 'rows' => $blocks[$at] ?? [], 'source' => (string) $row['source_name']];
		}
		$stints = [];
		$all = [];
		$columns = [];
		$lastLap = 0;
		$unnumbered = 0;
		foreach ($runs as $i => $run) {
			// A row with no lap number in a run that numbers its laps isn't a lap (engine on to the first
			// line crossing: a 0:00 lap at walking pace): left out, and counted. One named as a lap stays.
			$numbered = array_filter($run['rows'], fn ($r) => $r['lap'] !== null);
			if ($numbered) {
				$keep = array_values(array_filter($run['rows'], fn ($r) => $r['lap'] !== null || preg_match(Builder::NAMED_LAP, (string) $r['label'])));
				$unnumbered += count($run['rows']) - count($keep);
				$run['rows'] = $keep;
			}
			// A run numbered from 1 again moves on past the last; one the logger kept counting stays as it is.
			$laps = array_values(array_filter(array_column($run['rows'], 'lap'), fn ($l) => $l !== null));
			$offset = $laps && min($laps) <= $lastLap ? $lastLap - min($laps) + 1 : 0;
			$rows = [];
			foreach ($run['rows'] as $r) {
				$rows[] = self::renumber($r, $offset);
			}
			$lastLap = $laps ? max($lastLap, max($laps) + $offset) : $lastLap;
			$stints[] = ['name' => 'Stint ' . ($i + 1), 'columns' => $run['columns'], 'rows' => $rows, 'source' => $run['source'], 'plan_id' => (string) $plan['id']];
			$all = array_merge($all, $rows);
			$columns = array_merge($columns, $run['columns']);
		}
		$sources = array_values(array_unique(array_column($runs, 'source')));
		return ['name' => (string) $plan['name'], 'columns' => array_values(array_unique($columns)), 'rows' => $all,
			'source' => count($sources) === 1 ? $sources[0] : plural(count($sources), 'file'), 'plan_id' => (string) $plan['id'],
			'from' => $from, 'stints' => $stints, 'uploads' => $uploads, 'unnumbered' => $unnumbered];
	}

	/**
	 * A session's own uploads in order: each with its runs (blocks) and the runs used.
	 *
	 * @return list<array{id: string, source: string, seq: int, columns: list<string>, blocks: list<list<array>>, use: list<int>}>
	 */
	public function uploads(string $planId): array {
		$out = [];
		foreach ($this->s->all('SELECT * FROM report_uploads WHERE team_id = :team_id AND plan_id = :plan ORDER BY seq, created_at, id', ['plan' => $planId]) as $row) {
			[$meta, $blocks] = self::decode($row);
			$use = isset($meta['use']) && is_array($meta['use'])
				? array_values(array_filter(array_map('intval', $meta['use']), fn ($b) => isset($blocks[$b])))
				: array_keys($blocks);
			$out[] = ['id' => (string) $row['id'], 'source' => (string) $row['source_name'], 'seq' => (int) $row['seq'], 'columns' => self::columns($meta), 'blocks' => $blocks, 'use' => $use];
		}
		return $out;
	}

	/** A lap moved on by $offset laps: its number, and the number its label starts with ("1 (Out Lap)" → "13 (Out Lap)"). */
	private static function renumber(array $r, int $offset): array {
		if ($offset === 0 || $r['lap'] === null) {
			return $r;
		}
		$r['lap'] = (int) $r['lap'] + $offset;
		$r['label'] = (string) preg_replace('/^\d+/', (string) $r['lap'], (string) $r['label']);
		return $r;
	}

	/** @return array{0: array, 1: list<list<array>>} an import row's meta and its runs */
	private static function decode(array $row): array {
		$meta = json_decode((string) $row['columns_json'], true);
		$blocks = json_decode((string) $row['rows_json'], true);
		return [is_array($meta) ? $meta : [], is_array($blocks) ? array_values(array_map(fn ($b) => is_array($b) ? array_values($b) : [], $blocks)) : []];
	}

	/** @return list<string> */
	private static function columns(array $meta): array {
		return is_array($meta['columns'] ?? null) ? array_values(array_filter($meta['columns'], 'is_string')) : [];
	}

	/** The car a run sheet is for (with its race number at the event), or null. */
	public function car(array $plan): ?array {
		return $plan['entry_id'] ? $this->s->one(
			'SELECT a.*, en.race_number FROM event_entries en JOIN assets a ON a.id = en.asset_id AND a.team_id = en.team_id
			 WHERE en.team_id = :team_id AND en.id = :entry',
			['entry' => $plan['entry_id']],
		) : null;
	}

	/**
	 * The car's layout, or one guessed from the export's columns. [Layout,
	 * the layout's row or null when guessed].
	 *
	 * @param list<string> $columns
	 */
	public function layout(?array $car, array $columns): array {
		$row = !empty($car['report_layout_id']) ? $this->s->find('report_layouts', (string) $car['report_layout_id']) : null;
		return $row ? [Layout::fromRow($row), $row] : [Layout::guess($columns), null];
	}

	/** Who drove the run sheet's laps, in the order they first drove. @return list<string> */
	public function drivers(array $plan): array {
		$names = [];
		foreach ($this->s->all(
			'SELECT p.first_name, p.last_name, p.nickname FROM strategy_laps l JOIN people p ON p.id = l.driver_person_id AND p.team_id = l.team_id
			 WHERE l.team_id = :team_id AND l.plan_id = :plan AND l.deleted_at IS NULL ORDER BY l.seq',
			['plan' => $plan['id']],
		) as $p) {
			$names[$p['nickname'] ?: person_name($p)] = true;
		}
		return array_keys($names);
	}

	/**
	 * The event's cars with run sheets, and each one's run sheets in session order, with or without data:
	 * has_data says whether the session has an export to report on.
	 *
	 * @return array<string, array{car: array, plans: list<array>}>
	 */
	public function eventCars(string $eventId): array {
		$out = [];
		foreach ($this->s->all(
			'SELECT sp.*, a.id AS car_id, a.nickname AS car_nickname, a.report_layout_id AS car_layout_id, en.race_number AS car_number,
			        (EXISTS (SELECT 1 FROM report_uploads ru WHERE ru.plan_id = sp.id AND ru.team_id = sp.team_id)
			         OR EXISTS (SELECT 1 FROM strategy_logger lg WHERE lg.plan_id = sp.id AND lg.team_id = sp.team_id)) AS has_data
			 FROM strategy_plans sp
			 JOIN event_entries en ON en.id = sp.entry_id AND en.team_id = sp.team_id
			 JOIN assets a ON a.id = en.asset_id AND a.team_id = sp.team_id
			 WHERE sp.team_id = :team_id AND sp.event_id = :event
			 ORDER BY en.race_number, a.nickname, sp.race_start_at IS NULL, sp.race_start_at, sp.name',
			['event' => $eventId],
		) as $p) {
			$out[$p['car_id']] ??= ['car' => ['id' => $p['car_id'], 'nickname' => $p['car_nickname'], 'race_number' => $p['car_number'], 'report_layout_id' => $p['car_layout_id']], 'plans' => []];
			$out[$p['car_id']]['plans'][] = $p;
		}
		return $out;
	}
}
