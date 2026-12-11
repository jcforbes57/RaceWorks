<?php
declare(strict_types=1);

namespace RaceWorks\Reports;

use RaceWorks\Core\Scope;
use RaceWorks\Http;
use RaceWorks\RedMistApi;
use RaceWorks\RedMistField;
use RaceWorks\RedMistPitStops;

/** The Red Mist sessions an event's race report can show, and one session's field and pit report. */
final class RaceSource {
	public function __construct(private Scope $s) {
	}

	/**
	 * The event's Red Mist sessions, newest first: every session of the event's Red Mist event (when it has one),
	 * and any session a run sheet was timed from. Keyed "event:session": ['event', 'session', 'name', 'start', 'sheets'].
	 *
	 * @return array<string, array>
	 */
	public function sessions(array $event): array {
		$out = [];
		$rmEvent = (int) ($event['redmist_event'] ?? 0);
		if ($rmEvent > 0) {
			$r = Http::cached('rm-sessions:' . $rmEvent, RedMistApi::base() . '/Events/LoadSessions?eventId=' . $rmEvent, 300);
			foreach ((array) json_decode((string) $r['body'], true) as $x) {
				if (is_array($x) && isset($x['sid'])) {
					$out[$rmEvent . ':' . (int) $x['sid']] = ['event' => $rmEvent, 'session' => (int) $x['sid'], 'name' => (string) ($x['n'] ?? 'Session ' . $x['sid']), 'start' => (string) ($x['st'] ?? ''), 'sheets' => []];
				}
			}
		}
		foreach ($this->s->all(
			'SELECT name, timing_session, timing_seen_session, race_start_at FROM strategy_plans WHERE team_id = :team_id AND event_id = :event ORDER BY race_start_at',
			['event' => $event['id']],
		) as $p) {
			foreach (array_unique(array_filter([$p['timing_session'], $p['timing_seen_session']])) as $key) {
				$ids = RedMistPitStops::idsOf((string) $key);
				if ($ids === null) {
					continue;
				}
				$k = $ids[0] . ':' . $ids[1];
				$out[$k] ??= ['event' => $ids[0], 'session' => $ids[1], 'name' => $p['name'], 'start' => (string) $p['race_start_at'], 'sheets' => []];
				$out[$k]['sheets'][$p['name']] = true;
			}
		}
		uasort($out, fn ($a, $b) => strcmp($b['start'], $a['start']));
		return $out;
	}

	/** One session: ['field' => compact field or null, 'pits' => pit report or null]. */
	public function load(int $event, int $session): array {
		$pits = RedMistPitStops::report($event, $session);
		return ['field' => RedMistField::field($event, $session), 'pits' => $pits['report'] ?? null];
	}

	/** Our cars' numbers at the event, in entry order. @return list<string> */
	public function ourNumbers(string $eventId): array {
		return array_values(array_filter(array_map('strval', $this->s->column(
			'SELECT race_number FROM event_entries WHERE team_id = :team_id AND event_id = :event AND race_number IS NOT NULL ORDER BY race_number',
			['event' => $eventId],
		)), fn ($n) => $n !== ''));
	}
}
