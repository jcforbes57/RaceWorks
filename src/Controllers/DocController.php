<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Core\View;

/**
 * The team doc: the event itinerary that used to be built by hand in a word
 * processor. Everything in it comes from the event's records, so it is never
 * out of date. Three ways to see it:
 *
 *   /events/{id}/doc    preview inside the app, with print and share controls
 *   /events/{id}/print  just the document, for Print → Save as PDF
 *   /d/{token}          the same, by unlisted link, for crew without accounts
 *
 * Only roster contact details (name, phone, email, duty) go into the doc.
 * Nothing from person_private is ever read here.
 */
final class DocController {
	public function preview(Request $request, string $id): string {
		$event = scope()->findOrFail('events', $id);
		$data = self::data(scope(), $event);
		$event = $data['event'];
		return view('events/page', [
			'title' => 'Team doc · ' . $event['name'],
			'nav' => 'events',
			'event' => $event,
			'tab' => 'doc',
			'body' => partial('doc/preview', [
				'event' => $event,
				'doc' => partial('doc/document', $data),
				'shareUrl' => $event['share_token'] ? self::absoluteUrl('/d/' . $event['share_token']) : null,
			]),
		]);
	}

	public function print(Request $request, string $id): string {
		$event = scope()->findOrFail('events', $id);
		return View::render('doc/print', ['doc' => partial('doc/document', self::data(scope(), $event)), 'title' => $event['name']], null);
	}

	public function share(Request $request, string $id): Response {
		$event = scope()->findOrFail('events', $id);
		$enable = $request->post('enable') === '1';
		scope()->update('events', $id, ['share_token' => $enable ? bin2hex(random_bytes(16)) : null]);
		flash($enable ? 'Share link created. Anyone with the link can read the doc.' : 'Share link turned off. The old link no longer works.');
		return redirect('/events/' . $id . '/doc');
	}

	/** Public: /d/{token}. No account needed, read-only. */
	public function shared(Request $request, string $token): Response {
		if (!preg_match('/^[a-f0-9]{32}$/', $token)) {
			throw new HttpException(404);
		}
		$event = db()->one('SELECT * FROM events WHERE share_token = :token', ['token' => $token]);
		if ($event === null) {
			throw new HttpException(404, 'This link has been turned off or never existed.');
		}
		$team = db()->one('SELECT * FROM teams WHERE id = :id', ['id' => $event['team_id']]);
		Auth::useTeamForDisplay($team);
		$scope = new Scope(db(), $event['team_id'], null);
		$html = View::render('doc/print', ['doc' => partial('doc/document', self::data($scope, $event)), 'title' => $event['name'], 'shared' => true], null);
		return new Response($html, 200, ['X-Robots-Tag' => 'noindex, nofollow', 'Cache-Control' => 'no-store']);
	}

	/** Everything the document template needs, gathered in one place. */
	public static function data(Scope $s, array $event): array {
		$p = ['event' => $event['id']];
		$event['track'] = $event['track_id'] ? $s->find('tracks', $event['track_id']) : null;
		$event['layout'] = $event['layout_id'] ? $s->find('track_layouts', $event['layout_id']) : null;
		$event['series'] = $event['series_id'] ? $s->find('series', $event['series_id']) : null;
		$event['zone'] = $event['track']['timezone'] ?? tz();
		// Forecast for each day of the event (Open-Meteo, up to 16 days ahead).
		$forecastDays = [];
		$fc = $event['track'] ? \RaceWorks\Weather::forTrack($s, $event['track']) : null;
		if ($fc && $event['start_date'] && $event['end_date']) {
			$dates = [];
			for ($d = strtotime($event['start_date']); $d <= strtotime($event['end_date']); $d += 86400) {
				$dates[] = date('Y-m-d', $d);
			}
			$forecastDays = \RaceWorks\Weather::days($fc, $dates, $event['zone']);
		}

		$guests = $s->all(
			'SELECT g.lodging_id, g.room, p.first_name, p.last_name, p.nickname FROM lodging_guests g
			 JOIN people p ON p.id = g.person_id JOIN lodgings l ON l.id = g.lodging_id
			 WHERE g.team_id = :team_id AND l.event_id = :event ORDER BY g.room, p.first_name',
			$p,
		);
		$guestsBy = [];
		foreach ($guests as $g) {
			$guestsBy[$g['lodging_id']][] = $g;
		}
		$schedule = $s->all('SELECT * FROM schedule_items WHERE team_id = :team_id AND event_id = :event ORDER BY starts_at', $p);
		$scheduleByDate = [];
		foreach ($schedule as $item) {
			$scheduleByDate[fmt_dt($item['starts_at'], $event['zone'], 'Y-m-d')][] = $item;
		}
		$mealGrid = [];
		foreach ($s->all('SELECT * FROM meals WHERE team_id = :team_id AND event_id = :event', $p) as $m) {
			$mealGrid[$m['day_date']][$m['slot']] = $m;
		}

		return [
			'forecastDays' => $forecastDays,
			'event' => $event,
			'team' => team(),
			'entries' => $s->all(
				'SELECT en.*, a.nickname, a.year, a.make, a.model, a.photo_url, a.color FROM event_entries en
				 JOIN assets a ON a.id = en.asset_id WHERE en.team_id = :team_id AND en.event_id = :event ORDER BY a.nickname',
				$p,
			),
			'roster' => $s->all(
				'SELECT ea.position, ea.pit_duty, ea.is_driver, p.first_name, p.last_name, p.nickname, p.phone, p.email
				 FROM event_assignments ea JOIN people p ON p.id = ea.person_id
				 WHERE ea.team_id = :team_id AND ea.event_id = :event ORDER BY ea.sort_order, p.first_name',
				$p,
			),
			'links' => $s->all('SELECT * FROM event_links WHERE team_id = :team_id AND event_id = :event ORDER BY sort_order, label', $p),
			'blocks' => self::blocks($event, $s),
			'travel' => $s->all('SELECT * FROM travel_legs WHERE team_id = :team_id AND event_id = :event ORDER BY depart_at IS NULL, depart_at, title', $p),
			'lodgings' => $s->all('SELECT * FROM lodgings WHERE team_id = :team_id AND event_id = :event ORDER BY check_in_at, name', $p),
			'guestsBy' => $guestsBy,
			'days' => array_column($s->all('SELECT * FROM event_days WHERE team_id = :team_id AND event_id = :event ORDER BY day_date', $p), null, 'day_date'),
			'scheduleByDate' => $scheduleByDate,
			'mealGrid' => $mealGrid,
			'dates' => \RaceWorks\Lookup::eventDates($event),
		];
	}

	/**
	 * The text block to use for each section: the event's own if it has one,
	 * else its series', else the team default. @return array<string, array>
	 */
	public static function blocks(array $event, ?Scope $s = null): array {
		$s ??= scope();
		$rows = $s->all(
			'SELECT * FROM text_blocks WHERE team_id = :team_id
			 AND (event_id = :event OR (event_id IS NULL AND (series_id IS NULL OR series_id = :series)))
			 ORDER BY sort_order, title',
			['event' => $event['id'], 'series' => $event['series_id'] ?? ''],
		);
		$rank = fn (array $b) => $b['event_id'] ? 3 : ($b['series_id'] ? 2 : 1);
		$chosen = [];
		foreach ($rows as $b) {
			$key = $b['block_key'];
			if (!isset($chosen[$key]) || $rank($b) > $rank($chosen[$key])) {
				$chosen[$key] = $b;
			}
		}
		return $chosen;
	}

	public static function absoluteUrl(string $path): string {
		$host = (string) ($_SERVER['HTTP_HOST'] ?? 'localhost');
		return (is_https() ? 'https' : 'http') . '://' . $host . url($path);
	}
}
