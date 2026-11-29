<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;

final class TracksController {
	public function index(Request $request): string {
		$tracks = scope()->all(
			'SELECT t.*, (SELECT COUNT(*) FROM events e WHERE e.track_id = t.id) AS event_count
			 FROM tracks t WHERE t.team_id = :team_id ORDER BY t.name'
		);
		$layouts = [];
		foreach (scope()->all('SELECT * FROM track_layouts WHERE team_id = :team_id ORDER BY is_default DESC, name') as $l) {
			$layouts[$l['track_id']][] = $l;
		}
		return view('tracks/index', [
			'title' => 'Tracks',
			'nav' => 'tracks',
			'tracks' => $tracks,
			'layouts' => $layouts,
		]);
	}

	public function show(Request $request, string $id): string {
		$track = scope()->findOrFail('tracks', $id);
		$layouts = scope()->all('SELECT * FROM track_layouts WHERE team_id = :team_id AND track_id = :track ORDER BY is_default DESC, name', ['track' => $id]);
		$events = scope()->all(
			'SELECT e.*, l.name AS layout_name FROM events e LEFT JOIN track_layouts l ON l.id = e.layout_id
			 WHERE e.team_id = :team_id AND e.track_id = :track ORDER BY e.start_date DESC',
			['track' => $id],
		);
		$totals = scope()->one(
			'SELECT COUNT(s.id) AS sessions, COALESCE(SUM(s.laps), 0) AS laps, COALESCE(SUM(' . session_km_sql('s', 'l') . '), 0) AS km
			 FROM track_sessions s JOIN track_layouts l ON l.id = s.layout_id
			 WHERE s.team_id = :team_id AND l.track_id = :track',
			['track' => $id],
		);
		return view('tracks/show', [
			'title' => $track['name'],
			'nav' => 'tracks',
			'track' => $track,
			'layouts' => $layouts,
			'events' => $events,
			'totals' => $totals,
		]);
	}

	public function series(Request $request): string {
		return view('tracks/series', [
			'title' => 'Series',
			'nav' => 'events',
			'series' => scope()->all(
				'SELECT s.*, (SELECT COUNT(*) FROM events e WHERE e.series_id = s.id) AS event_count
				 FROM series s WHERE s.team_id = :team_id ORDER BY s.name'
			),
		]);
	}
}
