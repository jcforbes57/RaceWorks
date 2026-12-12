<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Form;
use RaceWorks\Tracks;
use RaceWorks\TrackSectors;

final class TracksController {
	public function index(Request $request): string {
		// The team's own tracks and the shared ones, less any shared track the team has its own copy of (the copy
		// stands in for it). A shared track's distance from the shop is the team's own (team_tracks).
		$tracks = scope()->all(
			'SELECT t.*, (t.team_id = :team_id) AS own,
				IF(t.is_shared = 1, tt.distance_from_base_km, t.distance_from_base_km) AS distance_from_base_km,
				(SELECT COUNT(*) FROM events e WHERE e.team_id = :team_id AND e.track_id = t.id) AS event_count,
				src.name AS copied_from_name
			 FROM tracks t
			 LEFT JOIN team_tracks tt ON tt.track_id = t.id AND tt.team_id = :team_id
			 LEFT JOIN tracks src ON src.id = t.copied_from AND src.is_shared = 1
			 WHERE ' . Tracks::visible() . '
				AND NOT (t.is_shared = 1 AND t.team_id <> :team_id AND EXISTS (SELECT 1 FROM tracks c WHERE c.team_id = :team_id AND c.copied_from = t.id))
			 ORDER BY t.name'
		);
		$layouts = [];
		foreach (scope()->all('SELECT l.* FROM track_layouts l WHERE ' . Tracks::childVisible('l') . ' ORDER BY l.is_default DESC, l.name') as $l) {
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
		$track = Tracks::findOrFail(scope(), $id);
		$layouts = Tracks::layouts(scope(), $id);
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
			'editable' => Tracks::editable($track),
			// A team's own track: shared tracks it could give way to, best match first (none if nothing looks alike).
			'shared' => !$track['own'] || (int) $track['is_shared'] === 1 ? [] : array_values(array_filter(
				Tracks::sharedMatches(scope(), $track), fn ($t) => $t['match'])),
			'original' => $track['copied_from'] ? Tracks::find(scope(), $track['copied_from']) : null,
		]);
	}

	/** Make the team its own copy of a shared track, to change as it likes. Its events here move to the copy. */
	public function copy(Request $request, string $id): Response {
		$track = Tracks::findOrFail(scope(), $id);
		if ((int) $track['is_shared'] !== 1 || $track['own']) {
			flash('That track is already your team\'s own.', 'warn');
			return redirect('/tracks/' . $id);
		}
		$copy = Tracks::copy(scope(), $track);
		flash('This is your team\'s own copy of ' . $track['name'] . ': change it as you like. Your events there use it now.');
		return redirect('/tracks/' . $copy);
	}

	/** Give up the team's own track for a shared one (the form on the track page). */
	public function switchTo(Request $request, string $id): Response {
		$own = Tracks::findOrFail(scope(), $id);
		$shared = Tracks::findOrFail(scope(), (string) $request->post('shared', ''));
		$said = Tracks::switchTo(scope(), $own, $shared);
		flash('Now using the shared ' . $shared['name'] . '. Your events and sessions moved to it, and your own copy is gone.'
			. ($said ? ' ' . implode('; ', $said) . '.' : ''), $said ? 'warn' : 'ok');
		return redirect('/tracks/' . $shared['id']);
	}

	/** The team's own distance, drive time and notes for a shared track (other teams don't see them). */
	public function team(Request $request, string $id): Response|string {
		$track = Tracks::findOrFail(scope(), $id);
		if ((int) $track['is_shared'] !== 1) {
			return redirect('/tracks/' . $id . '/edit');
		}
		// The same fields as on a team's own track (Resources/tracks.php), saved to team_tracks instead.
		$fields = [
			'distance_from_base_km' => ['label' => 'Distance from shop', 'type' => 'distance'],
			'drive_minutes_from_base' => ['label' => 'Drive time from shop', 'type' => 'int', 'unit' => 'minutes'],
			'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true, 'help' => 'Only your team sees these.'],
		];
		$ctx = form_ctx(null);
		$errors = [];
		if ($request->isPost()) {
			$data = Form::parse($fields, $request->allPost(), $ctx, $errors);
			if (!$errors) {
				Tracks::saveTeamFields(scope(), $id, $data);
				flash('Saved for your team.');
				return redirect('/tracks/' . $id);
			}
		}
		return view('tracks/team', [
			'title' => 'Your team\'s details',
			'nav' => 'tracks',
			'track' => $track,
			'fields' => $fields,
			'ctx' => $ctx,
			'errors' => $errors,
			'values' => $request->isPost() ? $request->allPost() : Form::fromRow($fields, $track, $ctx),
		]);
	}

	/** The sector and corner editor: a large map of the track (public/js/track-sectors-editor.js). */
	public function sectors(Request $request, string $id): string {
		$track = Tracks::findOrFail(scope(), $id);
		return view('tracks/sectors', [
			'title' => $track['name'] . ' · Sectors and corners',
			'nav' => 'tracks',
			'wide' => true,
			'track' => $track,
			'editable' => Tracks::editable($track),
		]);
	}

	/** What the editor loads: every corner, confirmed or not. */
	public function sectorsJson(Request $request, string $id): Response {
		$track = Tracks::findOrFail(scope(), $id);
		return Response::json(TrackSectors::document(scope(), $track, (int) round(microtime(true) * 1000), false) + ['version' => TrackSectors::version(scope(), $track)]);
	}

	public function saveSectors(Request $request, string $id): Response {
		$track = Tracks::findOrFail(scope(), $id);
		Tracks::requireEditable($track);
		$now = (int) round(microtime(true) * 1000);
		$errors = TrackSectors::save(scope(), $track, $request->json() ?? [], $now);
		if ($errors) {
			return Response::error(implode(' ', $errors), $errors === [TrackSectors::CONFLICT] ? 409 : 422, ['errors' => $errors]);
		}
		$track = Tracks::findOrFail(scope(), $id);
		return Response::json(['ok' => true] + TrackSectors::document(scope(), $track, $now, false) + ['version' => TrackSectors::version(scope(), $track)]);
	}

	public function series(Request $request): string {
		return view('tracks/series', [
			'title' => 'Series',
			'nav' => 'tracks',
			'series' => scope()->all(
				'SELECT s.*, (SELECT COUNT(*) FROM events e WHERE e.series_id = s.id) AS event_count
				 FROM series s WHERE s.team_id = :team_id ORDER BY s.name'
			),
		]);
	}
}
