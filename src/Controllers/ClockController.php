<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Core\View;
use RaceWorks\Lookup;

/**
 * Pit clock: a full-screen page for the pit box TV. The time of day in
 * track time, the team logo and two countdowns, each to the next item in
 * its column of the event schedule:
 *
 *   Sessions (left)    each session's start, then its end
 *   Deadlines (right)  grid closed, tugger transit, …
 *
 * Which column an item goes in (or neither) is set on the schedule item, so
 * the clock follows the schedule and can be adjusted item by item.
 *
 *   /events/{id}/clock        signed in
 *   /c/{token}                unlisted link for screens without an account
 *
 * Any number of screens can show it at once. Each one counts on the
 * server's clock (not the TV's own, which may be wrong or in another time
 * zone) and checks for schedule changes every 30 seconds, so an edit shows
 * on every screen without touching them.
 */
final class ClockController {
	public function show(Request $request, string $id): Response {
		$event = scope()->findOrFail('events', $id);
		return $this->page($event, url('/events/' . $id . '/clock/data'), Auth::team());
	}

	public function data(Request $request, string $id): Response {
		$event = scope()->findOrFail('events', $id);
		return Response::json(self::payload(scope(), $event));
	}

	/** Turn the no-account link on (a fresh one) or off. */
	public function share(Request $request, string $id): Response {
		$event = scope()->findOrFail('events', $id);
		$enable = $request->post('enable') === '1';
		scope()->update('events', $id, ['clock_token' => $enable ? bin2hex(random_bytes(16)) : null]);
		flash($enable ? 'Pit clock link made. Any screen with the link can show the clock, without signing in.' : 'Pit clock link turned off. Screens using it stop updating.');
		return redirect('/events/' . $event['id'] . '/logistics');
	}

	/** Public: /c/{token}. */
	public function shared(Request $request, string $token): Response {
		[$event, $team] = self::byToken($token);
		return $this->page($event, url('/c/' . $token . '/data'), $team);
	}

	/** Public: /c/{token}/data. */
	public function sharedData(Request $request, string $token): Response {
		[$event] = self::byToken($token);
		return Response::json(self::payload(new Scope(db(), $event['team_id'], null), $event), 200);
	}

	private function page(array $event, string $dataUrl, ?array $team): Response {
		$html = View::render('clock/show', [
			'title' => 'Pit clock · ' . $event['name'],
			'event' => $event,
			'team' => $team,
			'dataUrl' => $dataUrl,
			'zone' => Lookup::eventZone($event),
		], null);
		return new Response($html, 200, ['X-Robots-Tag' => 'noindex, nofollow', 'Cache-Control' => 'no-store']);
	}

	private static function byToken(string $token): array {
		if (!preg_match('/^[a-f0-9]{32}$/', $token)) {
			throw new HttpException(404);
		}
		$event = db()->one('SELECT * FROM events WHERE clock_token = :token', ['token' => $token]);
		if ($event === null) {
			throw new HttpException(404, 'This clock link has been turned off or never existed.');
		}
		$team = db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $event['team_id']]);
		Auth::useTeamForDisplay($team);
		return [$event, $team];
	}

	/**
	 * What the screens need: the server's time, the track's time zone and
	 * every countdown, oldest first. Items for several cars at the same time
	 * ("#979 R1", "#980 R1") become one countdown ("#979 R1 / #980 R1").
	 */
	public static function payload(Scope $scope, array $event): array {
		$items = $scope->all(
			"SELECT starts_at, ends_at, title, clock_side FROM schedule_items
			 WHERE team_id = :team_id AND event_id = :event AND clock_side <> 'hide' ORDER BY starts_at, title",
			['event' => $event['id']],
		);
		return [
			'now_ms' => (int) round(microtime(true) * 1000),
			'zone' => Lookup::eventZone($event),
			'items' => self::countdowns($items),
		];
	}

	/**
	 * Schedule rows → countdowns: [{side, at_ms, label}], in time order.
	 * Sessions give "P1 start" and, with an end time, "P1 end"; deadlines
	 * give their title. Same column, same moment, same kind: merged.
	 */
	public static function countdowns(array $items): array {
		$groups = [];
		foreach ($items as $it) {
			$side = $it['clock_side'] === 'right' ? 'right' : 'left';
			$marks = $side === 'left'
				? array_filter([[$it['starts_at'], ' start'], $it['ends_at'] ? [$it['ends_at'], ' end'] : null])
				: [[$it['starts_at'], '']];
			foreach ($marks as [$at, $suffix]) {
				$ms = strtotime($at . ' UTC') * 1000;
				$key = $side . '|' . $ms . '|' . $suffix;
				$groups[$key] ??= ['side' => $side, 'at_ms' => $ms, 'titles' => [], 'suffix' => $suffix];
				if (!in_array($it['title'], $groups[$key]['titles'], true)) {
					$groups[$key]['titles'][] = $it['title'];
				}
			}
		}
		$out = array_map(fn ($g) => ['side' => $g['side'], 'at_ms' => $g['at_ms'], 'label' => implode(' / ', $g['titles']) . $g['suffix']], array_values($groups));
		usort($out, fn ($a, $b) => [$a['at_ms'], $a['side']] <=> [$b['at_ms'], $b['side']]);
		return $out;
	}
}
