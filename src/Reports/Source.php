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
	 * A session's export, as a Builder session (the block chosen), or null if it has none. from: 'report' (its own
	 * upload) or 'run sheet' (the run sheet's Logger data); blocks: how many sessions the file holds.
	 *
	 * @return array{name: string, columns: list<string>, rows: list<array>, source: string, plan_id: string, from: string, blocks: int, block: int}|null
	 */
	public function session(array $plan): ?array {
		$from = 'report';
		$row = $this->s->one('SELECT source_name, columns_json, rows_json FROM report_uploads WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $plan['id']]);
		if (!$row) {
			$from = 'run sheet';
			$row = $this->s->one('SELECT source_name, columns_json, rows_json FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $plan['id']]);
		}
		if (!$row) {
			return null;
		}
		$meta = json_decode((string) $row['columns_json'], true);
		$blocks = json_decode((string) $row['rows_json'], true);
		$blocks = is_array($blocks) ? array_values($blocks) : [];
		$columns = is_array($meta['columns'] ?? null) ? array_values(array_filter($meta['columns'], 'is_string')) : [];
		$at = max(0, min(count($blocks) - 1, (int) ($meta['block'] ?? 0)));
		$block = $blocks[$at] ?? [];
		return ['name' => (string) $plan['name'], 'columns' => $columns, 'rows' => is_array($block) ? array_values($block) : [], 'source' => (string) $row['source_name'],
			'plan_id' => (string) $plan['id'], 'from' => $from, 'blocks' => count($blocks), 'block' => $at];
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
			        (ru.id IS NOT NULL OR lg.id IS NOT NULL) AS has_data
			 FROM strategy_plans sp
			 LEFT JOIN report_uploads ru ON ru.plan_id = sp.id AND ru.team_id = sp.team_id
			 LEFT JOIN strategy_logger lg ON lg.plan_id = sp.id AND lg.team_id = sp.team_id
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
