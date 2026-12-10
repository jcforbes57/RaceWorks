<?php
declare(strict_types=1);

namespace RaceWorks\Controllers\Strategy;

use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\LapLog;

/** What a run sheet reads besides its laps: weather at the track, race control's messages, and the laps as CSV. */
final class InfoController {
	use PlanAccess;

	/**
	 * The forecast for the run sheet header: at green (before the session)
	 * or now (during and after), with any rain spells from then to the end of
	 * the session. Ready to show, in the team's units.
	 */
	public function weather(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$event = scope()->findOrFail('events', $plan['event_id']);
		$track = $event['track_id'] ? scope()->find('tracks', $event['track_id']) : null;
		if (!$track) {
			return Response::json(['unavailable' => 'Set the event\'s track for a forecast.']);
		}
		$fc = \RaceWorks\Weather::forTrack(scope(), $track);
		if (!$fc) {
			return Response::json(['unavailable' => trim((string) $track['city']) === '' ? 'Add the track\'s city (or its coordinates) for a forecast.' : 'Forecast unavailable right now.']);
		}
		$zone = $track['timezone'] ?: tz();
		$now = time();
		$start = $plan['race_start_at'] ? strtotime($plan['race_start_at'] . ' UTC') : null;
		$end = $start ? $start + intdiv((int) $plan['race_length_ms'], 1000) : $now + 3 * 3600;
		$at = $start && $start > $now ? $start : $now;
		$h = \RaceWorks\Weather::hour($fc, $at);
		if (!$h) {
			$from = $start ? $start - \RaceWorks\Weather::DAYS_AHEAD * 86400 : null;
			return Response::json(['unavailable' => $from ? 'Forecast from ' . Time::local(gmdate('Y-m-d H:i:s', $from), $zone, 'M j') . '.' : 'No forecast for this time.']);
		}
		$local = fn (int $ts, string $f) => Time::local(gmdate('Y-m-d H:i:s', $ts), $zone, $f);
		$spells = array_map(fn ($sp) => $local($sp['from'], 'g:i A') . ' – ' . $local($sp['to'], 'g:i A'),
			array_slice(\RaceWorks\Weather::spells($fc, max($now, $start ?? $now), max($end, $at + 3600)), 0, 2));
		return Response::json([
			'when' => $at === $now ? 'Now' : 'At green ' . $local($at, 'D g:i A'),
			'icon' => asset('img/weather/' . $h['icon'] . '.svg'),
			'label' => $h['label'],
			'temp' => temperature($h['temp_c']) . '°' . temp_unit(),
			'rain_pct' => $h['rain_pct'],
			'wind' => \RaceWorks\Weather::compass($h['wind_deg']) . ' ' . \RaceWorks\Weather::wind($h['wind_kmh']),
			'wind_deg' => $h['wind_deg'],
			'gust' => $h['gust_kmh'] !== null && $h['gust_kmh'] > $h['wind_kmh'] + 10 ? \RaceWorks\Weather::wind($h['gust_kmh']) : null,
			'rain' => $spells,
			'track' => $track['name'],
		]);
	}

	/**
	 * Race-control messages for this run sheet's day, from the series'
	 * public sheet: newest first, with ours marked (any car the team has in
	 * the event) and our cars' warnings and penalties summed up.
	 */
	public function raceControl(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$event = scope()->findOrFail('events', $plan['event_id']);
		$track = $event['track_id'] ? scope()->find('tracks', $event['track_id']) : null;
		$zone = $track['timezone'] ?? tz();
		// The session's day at the track (else today, within the event).
		$day = $plan['race_start_at'] ? Time::local($plan['race_start_at'], $zone, 'Y-m-d') : Time::local(Time::nowUtc(), $zone, 'Y-m-d');
		if (!$plan['race_start_at'] && ($day < $event['start_date'] || $day > $event['end_date'])) {
			$day = $event['start_date'];
		}
		$src = \RaceWorks\RaceControl::source(scope(), $event, $day);
		if (isset($src['error'])) {
			return Response::json(['unavailable' => $src['error'], 'manage' => url('/events/' . $event['id'] . '/edit')]);
		}
		$read = \RaceWorks\RaceControl::rows($src['sheet'], $src['gid']);
		if (!$read['ok']) {
			return Response::json(['unavailable' => 'Couldn\'t read the race control sheet. Check it\'s shared as "anyone with the link can view".']);
		}
		$ours = array_values(array_filter(array_map('strval', scope()->column(
			'SELECT race_number FROM event_entries WHERE team_id = :team_id AND event_id = :event AND race_number IS NOT NULL', ['event' => $event['id']],
		))));
		$rows = array_reverse($read['rows']);
		$summary = [];
		foreach ($rows as &$r) {
			$r['ours'] = (bool) array_intersect($r['cars'], $ours);
			foreach (array_intersect($r['cars'], $ours) as $car) {
				$summary[$car] ??= ['car' => $car, 'warnings' => 0, 'penalties' => [], 'latest' => null];
				if ($r['kind'] === 'warning') {
					$summary[$car]['warnings']++;
				} elseif ($r['kind'] === 'penalty') {
					$summary[$car]['penalties'][] = ['time' => $r['time'], 'note' => $r['note'], 'action' => $r['penalty'], 'penalty' => $r['penalty'], 'corner' => $r['corner'], 'cars' => $r['cars'], 'kind' => $r['kind']];
				}
				$summary[$car]['latest'] ??= $r;   // newest first
			}
		}
		unset($r);
		return Response::json([
			'tab' => $src['tab'],
			'auto' => $src['auto'],
			'link' => 'https://docs.google.com/spreadsheets/d/' . $src['sheet'] . '/edit#gid=' . $src['gid'],
			'manage' => url('/events/' . $event['id'] . '/edit'),
			'day' => date('l', strtotime($day)),
			'fetched' => $read['fetched_at'] ? Time::local(gmdate('Y-m-d H:i:s', $read['fetched_at']), $zone, 'g:i:s A') : null,
			'stale' => $read['stale'],
			'ours' => $ours,
			'summary' => array_values($summary),
			'rows' => array_slice($rows, 0, 400),
		]);
	}

	/** Raw lap log as CSV (the sheet page can also download the calculated columns). */
	public function export(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$names = [];
		foreach (scope()->all('SELECT id, first_name, last_name, nickname FROM people WHERE team_id = :team_id') as $p) {
			$names[$p['id']] = $p['nickname'] ?: person_name($p);
		}
		$out = fopen('php://temp', 'r+');
		// Each source's own time for the lap, and how official timing and
		// telemetry compare (lap time difference, clock offset at the line).
		$official = [];
		foreach (scope()->all(
			'SELECT tl.id, tl.lap_no, tl.lap_ms, tl.crossed_at, tl.telemetry_lap_ms, tl.lap_delta_ms, tl.clock_offset_ms
			 FROM timing_laps tl JOIN strategy_laps sl ON sl.timing_lap_id = tl.id AND sl.team_id = tl.team_id
			 WHERE tl.team_id = :team_id AND sl.plan_id = :plan',
			['plan' => $id],
		) as $t) {
			$official[$t['id']] = $t;
		}
		$telemetryMs = [];
		foreach (scope()->all(
			'SELECT t.id, t.lap_ms FROM telemetry_laps t JOIN strategy_laps sl ON sl.telemetry_lap_id = t.id AND sl.team_id = t.team_id WHERE t.team_id = :team_id AND sl.plan_id = :plan',
			['plan' => $id],
		) as $t) {
			$telemetryMs[$t['id']] = $t['lap_ms'];
		}
		fputcsv($out, ['seq', 'flag', 'driver', 'lap_time', 'lap_ms', 'lap_source', 'official_lap', 'official_ms', 'official_crossed_utc', 'telemetry_ms', 'telemetry_minus_official_ms', 'clock_offset_ms',
			'pit', 'full_tank', 'fuel_in_car_l', 'fuel_added_l', 'seconds_plugged', 'dash_fuel_used_l', 'notes']);
		foreach ((new LapLog())->laps($id) as $l) {
			$o = $official[$l['timing_lap_id']] ?? null;
			$tMs = $telemetryMs[$l['telemetry_lap_id']] ?? $o['telemetry_lap_ms'] ?? null;
			fputcsv($out, [
				$l['seq'], $l['flag'], $names[$l['driver_person_id']] ?? '', Time::duration($l['lap_ms']), $l['lap_ms'], $l['lap_source'],
				$o['lap_no'] ?? '', $o['lap_ms'] ?? '', $o['crossed_at'] ?? '', $tMs, $o === null || $tMs === null ? '' : (int) $tMs - (int) $o['lap_ms'], $o['clock_offset_ms'] ?? '',
				$l['is_pit'] ? 'yes' : '', $l['full_tank'] ? 'yes' : '', $l['fuel_in_car_l'], $l['fuel_added_l'], $l['seconds_plugged'], $l['dash_fuel_used_l'], $l['notes'],
			]);
		}
		rewind($out);
		return Response::download((string) stream_get_contents($out), $plan['name'] . '-laps.csv');
	}
}
