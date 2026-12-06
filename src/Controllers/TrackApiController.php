<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\App;
use RaceWorks\Core\Auth;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Telemetry;
use RaceWorks\TrackSectors;

/**
 * The track's sectors and confirmed corners as JSON, for the podium-tap
 * bridge, the live overlay and anything else that needs them.
 *
 *   GET /api/tracks.json                list of tracks (id, slug, name, boundary and corner counts)
 *   GET /api/tracks.json?event={id}     the track of an event, in full (404 when it has none)
 *   GET /api/tracks.json?plan={id}      the track of a run sheet's event, in full
 *   GET /api/tracks/{id-or-slug}.json   one track in full (TrackSectors::document)
 *
 * Authenticated like /api/telemetry (X-Podium-Tap-Key names the team) or by
 * a signed-in user's session; either way only that team's tracks are served.
 */
final class TrackApiController {
	public function list(Request $request): Response {
		$s = $this->scope($request);
		if ($s instanceof Response) {
			return $s;
		}
		$eventId = (string) $request->query('event', '');
		$planId = (string) $request->query('plan', '');
		if ($eventId !== '' || $planId !== '') {
			if ($eventId === '') {
				$eventId = (string) $s->value('SELECT event_id FROM strategy_plans WHERE team_id = :team_id AND id = :id', ['id' => $planId]);
			}
			$trackId = $eventId === '' ? null : $s->value('SELECT track_id FROM events WHERE team_id = :team_id AND id = :id', ['id' => $eventId]);
			$track = $trackId ? $s->find('tracks', (string) $trackId) : null;
			return $track === null
				? Response::json(['error' => 'No track for that event or run sheet.'], 404)
				: $this->full($s, $track);
		}
		$tracks = [];
		foreach ($s->all(
			'SELECT t.*, (SELECT COUNT(*) FROM track_sector_marks m WHERE m.team_id = t.team_id AND m.track_id = t.id) AS marks,
			        (SELECT COUNT(*) FROM track_corners c WHERE c.team_id = t.team_id AND c.track_id = t.id AND c.confirmed = 1) AS corners
			 FROM tracks t WHERE t.team_id = :team_id ORDER BY t.name'
		) as $t) {
			$tracks[] = ['id' => $t['id'], 'slug' => TrackSectors::slugOf($t), 'name' => $t['name'], 'boundaries' => (int) $t['marks'], 'corners' => (int) $t['corners']];
		}
		return Response::json(['v' => TrackSectors::API_VERSION, 'tracks' => $tracks]);
	}

	public function show(Request $request, string $id): Response {
		$s = $this->scope($request);
		if ($s instanceof Response) {
			return $s;
		}
		$track = TrackSectors::find($s, rawurldecode($id));
		return $track === null ? Response::json(['error' => 'No such track.'], 404) : $this->full($s, $track);
	}

	private function full(Scope $s, array $track): Response {
		return Response::json(TrackSectors::document($s, $track, (int) round(microtime(true) * 1000), true));
	}

	/** The team's scope from the bridge key, else from the signed-in user, else a 401 to return. */
	private function scope(Request $request): Scope|Response {
		if ($request->header('X-Podium-Tap-Key') !== null) {
			$key = Telemetry::keyFor(db(), $request->header('X-Podium-Tap-Key'));
			return $key === null ? Response::json(['error' => 'Unknown or revoked telemetry key.'], 401) : new Scope(db(), $key['team_id'], null);
		}
		if (!Auth::check($request) || Auth::teamId() === null) {
			return Response::json(['error' => 'Send the X-Podium-Tap-Key header or sign in.'], 401);
		}
		// The same gates every signed-in page has: pending migrations, a forced password change, no team.
		$stop = App::sessionGate($request, null);
		return $stop ?? scope();
	}
}
