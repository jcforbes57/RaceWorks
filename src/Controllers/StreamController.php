<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Crypto;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Stream;

/**
 * A car's stream (docs/stream.md): the stream host's two endpoints (bearer
 * key, no sign-in), the mode buttons, and the Stream page.
 */
final class StreamController {
	private const NEW_KEY_COOKIE = 'rw_new_skey';

	// ── The stream host ─────────────────────────────────────────────────────

	/** GET /api/stream/{id}: the mode people asked for. One read, no writes: the host polls every 3 s. */
	public function desired(Request $request, string $id): Response {
		$record = $this->host($request, $id);
		return $record instanceof Response ? $record : Response::json(Stream::desired(db(), $record));
	}

	/** GET /api/stream/{id}/config: the settings, with the YouTube key and feed paths. Fetched when config_seq changes. */
	public function config(Request $request, string $id): Response {
		$record = $this->host($request, $id);
		return $record instanceof Response ? $record : Response::json(Stream::hostConfig(db(), $record));
	}

	/** POST /api/stream/{id}/status: keep the host's latest status. */
	public function status(Request $request, string $id): Response {
		$record = $this->host($request, $id);
		if ($record instanceof Response) {
			return $record;
		}
		try {
			Stream::storeStatus(db(), $record['id'], $request->body());
		} catch (\InvalidArgumentException $e) {
			return Response::json(['error' => $e->getMessage()], strlen($request->body()) > Stream::MAX_STATUS_BYTES ? 413 : 400);
		}
		return Response::json(['ok' => true]);
	}

	/** The car's stream record, or the 401 / 404 answer. */
	private function host(Request $request, string $id): array|Response {
		$key = Stream::bearer($request->header('Authorization'));
		if ($key === '') {
			return Response::json(['error' => 'A stream key is needed (Authorization: Bearer).'], 401);
		}
		$record = Stream::recordForHost(db(), $id);
		if ($record === null) {
			return Response::json(['error' => 'No stream for this car.'], 404);
		}
		return Stream::keyMatches($record, $key) ? $record : Response::json(['error' => 'Unknown stream key.'], 401);
	}

	// ── People ──────────────────────────────────────────────────────────────

	/**
	 * POST /garage/{id}/stream/mode (strategy.edit): hold, arm (with arm_at, local time), auto, live
	 * (with confirm = 1) or idle. JSON in, JSON out: the Stream page and the run sheet both post it from script.
	 */
	public function mode(Request $request, string $id): Response {
		$car = scope()->findOrFail('assets', $id);
		$input = $request->json() ?: $request->allPost();
		$str = fn (string $k) => is_scalar($input[$k] ?? null) ? trim((string) $input[$k]) : '';
		try {
			$record = Stream::setMode(
				scope(), $car['id'], $str('mode'), $str('arm_at') ?: null, Stream::zoneFor(scope(), $car['id']),
				in_array($str('confirm'), ['1', 'true'], true), Auth::userId(),
			);
		} catch (\InvalidArgumentException $e) {
			return Response::json(['error' => $e->getMessage()], 422);
		}
		return Response::json(['ok' => true, 'stream' => Stream::view(scope(), $record)]);
	}

	/** GET /garage/{id}/stream.json: the stream as the page polls it. */
	public function json(Request $request, string $id): Response {
		$car = scope()->findOrFail('assets', $id);
		$record = Stream::record(scope(), $car['id']);
		return $record === null ? Response::json(['error' => 'No stream for this car.'], 404) : Response::json(['stream' => Stream::view(scope(), $record)]);
	}

	/** POST /garage/{id}/stream/key (strategy.edit): set the car's stream up, or replace its host key. Shown once. */
	public function key(Request $request, string $id): Response {
		$car = scope()->findOrFail('assets', $id);
		if ($car['kind'] !== 'car') {
			flash('Only a car has a stream.', 'error');
			return redirect('/garage/' . $car['id']);
		}
		$record = Stream::record(scope(), $car['id']);
		$block = $record === null ? null : Stream::rotationBlock(Stream::view(scope(), $record));
		if ($block !== null) {
			flash($block, 'error');
			return redirect('/garage/' . $car['id'] . '/stream');
		}
		$raw = Stream::newHostKey(scope(), $car);
		// The raw key rides to the next page once, encrypted, so a refresh can't make another.
		if (!headers_sent() && PHP_SAPI !== 'cli') {
			setcookie(self::NEW_KEY_COOKIE, (string) Crypto::encrypt((string) json_encode(['asset' => $car['id'], 'key' => $raw])), [
				'expires' => time() + 60, 'path' => cookie_path(), 'secure' => is_https(), 'httponly' => true, 'samesite' => 'Strict',
			]);
		}
		return redirect('/garage/' . $car['id'] . '/stream');
	}

	// ── Settings: YouTube, pull feeds, overlay (form posts back to the Stream page) ──

	/** The car (a car of this team) and its stream record, or null when it has none. */
	private function carAndRecord(string $id): array {
		$car = scope()->findOrFail('assets', $id);
		if ($car['kind'] !== 'car') {
			throw new \RaceWorks\Core\HttpException(404);
		}
		return [$car, Stream::record(scope(), $car['id'])];
	}

	private function back(array $car, string $anchor): Response {
		return redirect('/garage/' . $car['id'] . '/stream#' . $anchor);
	}

	/**
	 * POST /garage/{id}/stream/youtube (strategy.edit): `key` sets or replaces
	 * the stream key (`confirm` 1 while on air), `watch_url` the watch link.
	 * Either may come alone. The key is never echoed back.
	 */
	public function youtube(Request $request, string $id): Response {
		[$car, $record] = $this->carAndRecord($id);
		$key = $request->str('key');
		try {
			if ($key !== '') {
				if ($record === null) {
					throw new \InvalidArgumentException('Set the stream up first: the key goes to its host.');
				}
				Stream::setYoutubeKey(scope(), $record, $key, Auth::userId(), Stream::onAir(Stream::view(scope(), $record)), $request->str('confirm') === '1');
				flash($record['youtube_key_enc'] === null ? 'YouTube stream key set. The host picks it up within a few seconds.' : 'YouTube stream key replaced. The host picks it up within a few seconds.');
			}
			if ($request->post('watch_url') !== null) {
				Stream::setWatchUrl(scope(), $car['id'], $request->str('watch_url'));
				if ($key === '') {
					flash('Watch link saved.');
				}
			}
		} catch (\InvalidArgumentException $e) {
			flash($e->getMessage(), 'error');
		}
		return $this->back($car, 'youtube');
	}

	/** POST /garage/{id}/stream/feeds (strategy.edit): a new pull feed, `name` and `for_whom`. */
	public function createFeed(Request $request, string $id): Response {
		[$car, $record] = $this->carAndRecord($id);
		try {
			if ($record === null) {
				throw new \InvalidArgumentException('Set the stream up first.');
			}
			Stream::createFeed(scope(), $record, $request->str('name'), $request->str('for_whom'), Auth::userId());
			flash('Pull feed made. Its link works once the host has applied it, within a few seconds; Copy link gives it to you.');
		} catch (\InvalidArgumentException $e) {
			flash($e->getMessage(), 'error');
		}
		return $this->back($car, 'feeds');
	}

	/** POST /garage/{id}/stream/feeds/{feed}/replace (strategy.edit): a new link; the old one dies. */
	public function replaceFeed(Request $request, string $id, string $feed): Response {
		return $this->feedAction($id, fn (array $record) => Stream::replaceFeedLink(scope(), $record, $feed), 'New link made. The old one stops working within a few seconds; copy the new one for whoever reads the feed.');
	}

	/** POST /garage/{id}/stream/feeds/{feed}/revoke (strategy.edit): for good. */
	public function revokeFeed(Request $request, string $id, string $feed): Response {
		return $this->feedAction($id, fn (array $record) => Stream::revokeFeed(scope(), $record, $feed, Auth::userId()), 'Pull feed revoked. Its readers are cut off within a few seconds.');
	}

	private function feedAction(string $id, callable $act, string $done): Response {
		[$car, $record] = $this->carAndRecord($id);
		try {
			if ($record === null) {
				throw new \InvalidArgumentException('No stream for this car.');
			}
			$act($record);
			flash($done);
		} catch (\InvalidArgumentException $e) {
			flash($e->getMessage(), 'error');
		}
		return $this->back($car, 'feeds');
	}

	/** POST /garage/{id}/stream/feeds/{feed}/link (strategy.edit): the feed's link, for Copy. Audited. */
	public function feedLink(Request $request, string $id, string $feed): Response {
		[, $record] = $this->carAndRecord($id);
		if ($record === null) {
			return Response::json(['error' => 'No stream for this car.'], 404);
		}
		try {
			return Response::json(['link' => Stream::feedLink(scope(), $record, $feed)]);
		} catch (\InvalidArgumentException $e) {
			return Response::json(['error' => $e->getMessage()], 409);
		}
	}

	/**
	 * POST /garage/{id}/sentinel/check and /sentinel/apply (strategy.edit; JSON,
	 * apply with confirm_stream_risk): queue the command for the car's bridge.
	 * Answers the car's stream (with its Sentinel) as stream.json does.
	 */
	public function sentinel(Request $request, string $id, string $kind): Response {
		[$car, $record] = $this->carAndRecord($id);
		$input = $request->json() ?: $request->allPost();
		try {
			\RaceWorks\Sentinel::command(scope(), $car['id'], 'sentinel_' . $kind, in_array($input['confirm_stream_risk'] ?? null, [true, 1, '1', 'true'], true), Auth::userId());
		} catch (\InvalidArgumentException $e) {
			return Response::json(['error' => $e->getMessage()], 422);
		}
		return Response::json(['ok' => true, 'stream' => $record === null ? null : Stream::view(scope(), Stream::record(scope(), $car['id']))]);
	}

	public function sentinelCheck(Request $request, string $id): Response {
		return $this->sentinel($request, $id, 'check');
	}

	public function sentinelApply(Request $request, string $id): Response {
		return $this->sentinel($request, $id, 'apply');
	}

	/** POST /garage/{id}/stream/overlay (strategy.edit): `look` and `pos` (the HUD's place on look C). */
	public function overlay(Request $request, string $id): Response {
		[$car] = $this->carAndRecord($id);
		try {
			flash(Stream::setOverlay(scope(), $car, $request->str('look'), $request->str('pos')) ? 'Overlay saved. The host reloads its overlay page within a few seconds.' : 'Nothing changed.');
		} catch (\InvalidArgumentException $e) {
			flash($e->getMessage(), 'error');
		}
		return $this->back($car, 'overlay');
	}

	/** GET /garage/{id}/stream: status, the mode controls, the action log and the host key. */
	public function show(Request $request, string $id): string {
		$car = scope()->findOrFail('assets', $id);
		if ($car['kind'] !== 'car') {
			throw new \RaceWorks\Core\HttpException(404);
		}
		$record = Stream::record(scope(), $car['id']);
		$view = $record === null ? null : Stream::view(scope(), $record);
		return view('stream/show', [
			'title' => $car['nickname'] . ' · Stream',
			'nav' => 'garage',
			'asset' => $car,
			'stream' => $view,
			'log' => $record === null ? [] : Stream::auditEntries(scope(), $record['id']),
			'feeds' => $record === null ? [] : Stream::feeds(scope(), $record['id']),
			'ytKey' => $record === null ? null : [
				'set' => $record['youtube_key_enc'] !== null,
				'readable' => Stream::youtubeKeyReadable($record),
				'by' => $record['youtube_key_set_by'] === null ? null : db()->value('SELECT name FROM users WHERE id = :id', ['id' => $record['youtube_key_set_by']]),
				'at' => $record['youtube_key_set_at'],
			],
			'zone' => $view['zone'] ?? tz(),
			'newKey' => $this->takeNewKey($car['id']),
			'baseUrl' => rtrim(DocController::absoluteUrl('/'), '/'),
		]);
	}

	/** The key made by the POST just before, once, for this car; null on any later view. */
	private function takeNewKey(string $assetId): ?string {
		$raw = $_COOKIE[self::NEW_KEY_COOKIE] ?? null;
		if (!is_string($raw)) {
			return null;
		}
		if (!headers_sent() && PHP_SAPI !== 'cli') {
			setcookie(self::NEW_KEY_COOKIE, '', ['expires' => time() - 3600, 'path' => cookie_path()]);
		}
		$data = json_decode((string) Crypto::decrypt($raw), true);
		return is_array($data) && ($data['asset'] ?? null) === $assetId && is_string($data['key'] ?? null) ? $data['key'] : null;
	}
}
