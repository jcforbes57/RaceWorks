<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Lookup;
use RaceWorks\RaceMonitorFinder;

/**
 * GET /race-monitor/find: the Race Monitor races that could be an event's,
 * for the Find button on Edit event. The event is described by the form's
 * current values (an event not saved yet works too): start, end, track_id,
 * series_id. Nothing is saved.
 */
final class RaceMonitorController {
	public function find(Request $request): Response {
		$start = $request->str('start');
		$end = $request->str('end') ?: $start;
		if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $start) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $end)) {
			return Response::json(['error' => 'Set the event\'s first and last day first.'], 422);
		}
		$track = $request->str('track_id') === '' ? null : scope()->one('SELECT name, short_name, timezone FROM tracks WHERE id = :id AND team_id = :team_id', ['id' => $request->str('track_id')]);
		$series = $request->str('series_id') === '' ? null : scope()->one('SELECT name, short_name FROM series WHERE id = :id AND team_id = :team_id', ['id' => $request->str('series_id')]);
		$zone = $track['timezone'] ?? tz();
		$found = RaceMonitorFinder::races();
		if (isset($found['error'])) {
			return Response::json(['error' => $found['error']], 502);
		}
		$races = RaceMonitorFinder::rank($found['races'], [
			'start_date' => $start, 'end_date' => $end < $start ? $start : $end, 'zone' => $zone,
			'track_name' => $track['name'] ?? null, 'track_short' => $track['short_name'] ?? null,
			'series_name' => $series['name'] ?? null, 'series_short' => $series['short_name'] ?? null,
		]);
		return Response::json(['ok' => true, 'races' => array_map(fn ($r) => [
			'id' => $r['id'], 'name' => $r['name'], 'best' => $r['best'],
			'when' => fmt_dt(gmdate('Y-m-d H:i:s', $r['start']), $zone, 'D M j') . ' to ' . fmt_dt(gmdate('Y-m-d H:i:s', $r['end']), $zone, 'D M j'),
		], array_slice($races, 0, 12))]);
	}
}
