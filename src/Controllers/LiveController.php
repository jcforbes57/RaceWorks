<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\View;
use RaceWorks\Live;

/**
 * A car's public pages (docs/live.md), none of which needs a sign-in:
 *
 *   /live/{key}           the live page: the stream and the timing data
 *   /live/{token}/overlay the transparent page for OBS's browser source
 *   /api/live/{key}.json  the data both read, rebuilt at most once a second
 *
 * {key} is the car's public token or its friendly name (/live/979). The overlay
 * takes the token only, so a friendly name never opens it. All three stop the
 * moment the car's public link is turned off.
 */
final class LiveController {
	public function page(Request $request, string $key): Response {
		$car = $this->car($key);
		return $this->html('live/show', ['title' => $car['team_name'] . ' #' . ($car['default_number'] ?: $car['nickname']) . ' live', 'car' => $car, 'key' => $key]);
	}

	public function overlay(Request $request, string $key): Response {
		$car = $this->car($key, true);
		$boot = ['dataUrl' => url('/api/live/' . $key . '.json'), 'everyMs' => 1000, 'layout' => (object) Live::layout($car)];
		return $this->html('live/overlay_' . Live::look($car), ['title' => 'Overlay · ' . $car['nickname'], 'boot' => $boot]);
	}

	public function json(Request $request, string $key): Response {
		$car = Live::resolve(db(), $key);
		if ($car === null) {
			return Response::json(['error' => 'No live page for this link.'], 404);
		}
		return new Response(Live::json($car), 200, [
			'Content-Type' => 'application/json; charset=utf-8',
			'Cache-Control' => 'public, max-age=' . Live::CACHE_S,
			'Access-Control-Allow-Origin' => '*',
			'X-Robots-Tag' => 'noindex, nofollow',
		]);
	}

	/** The car's page: turn the public link on, off, or replace the overlay token. */
	public function manage(Request $request, string $id): Response {
		$car = scope()->findOrFail('assets', $id);
		switch ($request->str('action')) {
			case 'enable':
				Live::enable(scope(), $id);
				flash('Public link made. Anyone with it can see the live page without signing in.');
				break;
			case 'rotate':
				Live::rotate(scope(), $id);
				flash('New overlay link made. The old one has stopped working: put the new one into OBS.');
				break;
			case 'revoke':
				Live::revoke(scope(), $id);
				flash('Public link turned off. The live page, the overlay and the data stopped at once.');
				break;
		}
		return redirect('/garage/' . $car['id'] . '#live');
	}

	private function car(string $key, bool $tokenOnly = false): array {
		$car = Live::resolve(db(), $key, $tokenOnly);
		if ($car === null) {
			throw new HttpException(404, 'This live link is off or never existed.');
		}
		return $car;
	}

	private function html(string $template, array $data): Response {
		return new Response(View::render($template, $data, null), 200, ['X-Robots-Tag' => 'noindex, nofollow', 'Cache-Control' => 'no-store']);
	}
}
