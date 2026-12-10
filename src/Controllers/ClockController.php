<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Token;
use RaceWorks\Core\View;
use RaceWorks\Lookup;

/**
 * Pit clock: a full-screen page for the pit box TV. The time of day in
 * track time, the team logo and countdowns to the next schedule items on
 * the clock: the series schedule on one side, the team's own items (grid
 * closed, tugger transit, lunch) on the other. Within a side, cars on the
 * same schedule share a countdown; cars on different schedules (two
 * classes running at different times) get one each. The schedule item says whether it's on the
 * clock and which car it's for, so the clock follows the event schedule and
 * can be adjusted item by item.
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
		scope()->update('events', $id, ['clock_token' => $enable ? Token::mint() : null]);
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
		if (!Token::valid($token)) {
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
	 * What the screens need: the server's time, the track's time zone and,
	 * per car, its countdowns in time order. The page puts cars whose
	 * upcoming items match in one column, so one car, or several on the
	 * same schedule, get one countdown, and cars in different classes get
	 * one each.
	 */
	public static function payload(Scope $scope, array $event): array {
		$items = $scope->all(
			'SELECT starts_at, ends_at, title, entry_id, is_internal FROM schedule_items
			 WHERE team_id = :team_id AND event_id = :event AND on_clock = 1 ORDER BY starts_at, title',
			['event' => $event['id']],
		);
		$entries = $scope->all(
			'SELECT e.id, e.race_number, a.nickname FROM event_entries e JOIN assets a ON a.id = e.asset_id
			 WHERE e.team_id = :team_id AND e.event_id = :event ORDER BY e.race_number, a.nickname',
			['event' => $event['id']],
		);
		return [
			'now_ms' => (int) round(microtime(true) * 1000),
			'zone' => Lookup::eventZone($event),
			'cars' => self::cars($items, $entries),
		];
	}

	/**
	 * Schedule rows → [{label, items: [{at_ms, label, side}]}], one per car (or a
	 * single unnamed one when the event has no cars entered). A car gets the
	 * items for every car plus its own. Each item counts down to its start,
	 * and to its end when it has one ("R1 start", "R1 end"); one without an
	 * end ("R1 grid closed") keeps its title. In a car's own list its number
	 * is left off ("#979 R1" → "R1"), so cars on the same schedule match.
	 * side: "series" for the series schedule, "team" for the team's own
	 * items (Internal ticked): the clock shows them side by side.
	 */
	public static function cars(array $items, array $entries): array {
		$cars = $entries ?: [['id' => null, 'race_number' => null, 'nickname' => '']];
		$out = [];
		foreach ($cars as $car) {
			$number = $car['race_number'] ? '#' . $car['race_number'] : null;
			$list = [];
			foreach ($items as $it) {
				if ($it['entry_id'] !== null && $car['id'] !== null && $it['entry_id'] !== $car['id']) {
					continue;
				}
				$title = $number && str_starts_with($it['title'], $number . ' ') ? substr($it['title'], strlen($number) + 1) : $it['title'];
				$marks = $it['ends_at'] ? [[$it['starts_at'], $title . ' start'], [$it['ends_at'], $title . ' end']] : [[$it['starts_at'], $title]];
				foreach ($marks as [$at, $label]) {
					$ms = Time::dbMs((string) $at);
					$side = $it['is_internal'] ? 'team' : 'series';
					$list[$side . '|' . $ms . '|' . $label] = ['at_ms' => $ms, 'label' => $label, 'side' => $side];
				}
			}
			$list = array_values($list);
			usort($list, fn ($a, $b) => [$a['at_ms'], $a['label']] <=> [$b['at_ms'], $b['label']]);
			$out[] = ['label' => $number ?? $car['nickname'], 'items' => $list];
		}
		return $out;
	}
}
