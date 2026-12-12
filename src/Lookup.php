<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Option lists for select boxes: [id => label], always for the current team.
 * Because every list comes from a team-scoped query, Form::parse() accepting
 * only offered values also guarantees nobody can attach another team's id.
 */
final class Lookup {
	public static function people(bool $activeOnly = true): array {
		$rows = scope()->all(
			'SELECT id, first_name, last_name FROM people WHERE team_id = :team_id'
			. ($activeOnly ? ' AND is_active = 1' : '') . ' ORDER BY first_name, last_name'
		);
		return options($rows, fn ($p) => person_name($p));
	}

	public static function drivers(): array {
		$rows = scope()->all(
			'SELECT id, first_name, last_name FROM people WHERE team_id = :team_id AND is_driver = 1 AND is_active = 1 ORDER BY first_name, last_name'
		);
		return options($rows, fn ($p) => person_name($p));
	}

	/** @param string[]|null $kinds e.g. ['car'] or ['truck','trailer'] */
	public static function assets(?array $kinds = null, bool $activeOnly = true): array {
		$sql = 'SELECT id, nickname, year, make, model, kind FROM assets WHERE team_id = :team_id';
		$params = [];
		if ($kinds) {
			$placeholders = [];
			foreach (array_values($kinds) as $i => $kind) {
				$placeholders[] = ':k' . $i;
				$params['k' . $i] = $kind;
			}
			$sql .= ' AND kind IN (' . implode(', ', $placeholders) . ')';
		}
		if ($activeOnly) {
			$sql .= ' AND is_active = 1';
		}
		return options(scope()->all($sql . ' ORDER BY kind, nickname', $params), fn ($a) => asset_label($a, true));
	}

	public static function tracks(): array {
		// The team's own and the shared ones, less a shared track the team has its own copy of (that copy stands in for it).
		return options(scope()->all(
			'SELECT t.id, t.name FROM tracks t WHERE ' . Tracks::visible() . '
			 AND NOT (t.is_shared = 1 AND EXISTS (SELECT 1 FROM tracks c WHERE c.team_id = :team_id AND c.copied_from = t.id))
			 ORDER BY t.name'
		), 'name');
	}

	/** "COTA — Full course (3.426 mi)" for every layout, or one track's layouts. */
	public static function layouts(?string $trackId = null): array {
		$sql = 'SELECT l.id, l.name, l.length_km, t.name AS track_name
			FROM track_layouts l JOIN tracks t ON t.id = l.track_id
			WHERE ' . Tracks::childVisible('l') . '
			AND NOT (t.is_shared = 1 AND EXISTS (SELECT 1 FROM tracks c WHERE c.team_id = :team_id AND c.copied_from = t.id))';
		$params = [];
		if ($trackId !== null) {
			$sql .= ' AND l.track_id = :track';
			$params['track'] = $trackId;
		}
		$rows = scope()->all($sql . ' ORDER BY t.name, l.is_default DESC, l.name', $params);
		return options($rows, fn ($l) => ($trackId === null ? $l['track_name'] . ' — ' : '') . $l['name'] . ' (' . dist($l['length_km'], 3) . ')');
	}

	public static function series(): array {
		return options(scope()->all('SELECT id, name FROM series WHERE team_id = :team_id ORDER BY name'), 'name');
	}

	public static function partTypes(): array {
		return options(scope()->all('SELECT id, name FROM part_types WHERE team_id = :team_id ORDER BY sort_order, name'), 'name');
	}

	/** Entries of one event: "#979 · 965". */
	public static function entries(string $eventId): array {
		$rows = scope()->all(
			'SELECT e.id, e.race_number, a.nickname FROM event_entries e JOIN assets a ON a.id = e.asset_id
			 WHERE e.team_id = :team_id AND e.event_id = :event ORDER BY a.nickname',
			['event' => $eventId],
		);
		return options($rows, fn ($e) => trim(($e['race_number'] ? '#' . $e['race_number'] . ' · ' : '') . $e['nickname']));
	}

	/** Cars entered in an event, keyed by asset id (for sessions). */
	public static function eventAssets(string $eventId): array {
		$rows = scope()->all(
			'SELECT a.id, a.nickname, a.year, a.make, a.model, e.race_number FROM event_entries e JOIN assets a ON a.id = e.asset_id
			 WHERE e.team_id = :team_id AND e.event_id = :event ORDER BY a.nickname',
			['event' => $eventId],
		);
		return options($rows, fn ($a) => trim(($a['race_number'] ? '#' . $a['race_number'] . ' · ' : '') . asset_label($a, true)));
	}

	/** People on an event's roster. */
	public static function eventPeople(string $eventId): array {
		$rows = scope()->all(
			'SELECT p.id, p.first_name, p.last_name FROM event_assignments ea JOIN people p ON p.id = ea.person_id
			 WHERE ea.team_id = :team_id AND ea.event_id = :event ORDER BY ea.sort_order, p.first_name',
			['event' => $eventId],
		);
		return options($rows, fn ($p) => person_name($p));
	}

	/** Each date of an event, for picking a meal's day: ['2026-12-02' => 'Wed Dec 2'] */
	public static function eventDates(array $event): array {
		$out = [];
		$day = strtotime($event['start_date']);
		$end = strtotime($event['end_date']);
		for ($i = 0; $day <= $end && $i < 31; $i++, $day = strtotime('+1 day', $day)) {
			$out[date('Y-m-d', $day)] = date('D M j', $day);
		}
		return $out;
	}

	/** Current and upcoming events (plus the last month), for "which event is this for?" selects. */
	public static function upcomingEvents(): array {
		$since = date('Y-m-d', strtotime('-30 days'));
		$rows = scope()->all(
			'SELECT id, name, start_date FROM events WHERE team_id = :team_id AND end_date >= :since ORDER BY start_date',
			['since' => $since],
		);
		return options($rows, fn ($e) => $e['name'] . ' (' . fmt_date($e['start_date'], 'M j') . ')');
	}

	public static function setupTemplates(): array {
		return options(scope()->all('SELECT id, name FROM setup_templates WHERE team_id = :team_id ORDER BY name'), 'name');
	}

	/** Setups for the cars entered in an event: "979 · Quali (Dec 4)". */
	public static function eventSetups(string $eventId): array {
		$rows = scope()->all(
			'SELECT s.id, s.name, s.created_at, a.nickname FROM setups s JOIN assets a ON a.id = s.asset_id
			 WHERE s.team_id = :team_id AND s.asset_id IN (SELECT asset_id FROM event_entries WHERE team_id = :team_id AND event_id = :event)
			 ORDER BY a.nickname, s.created_at DESC',
			['event' => $eventId],
		);
		return options($rows, fn ($s) => $s['nickname'] . ' · ' . $s['name'] . ' (' . fmt_dt($s['created_at'], null, 'M j g:i A') . ')');
	}

	/** The time zone of an event's track, or the team's zone if it has none. */
	public static function eventZone(?array $event): string {
		if ($event !== null && !empty($event['track_id'])) {
			$zone = scope()->value('SELECT timezone FROM tracks t WHERE t.id = :id AND ' . Tracks::visible(), ['id' => $event['track_id']]);
			if (is_string($zone) && $zone !== '') {
				return $zone;
			}
		}
		return tz();
	}
}
