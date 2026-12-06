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
	 * POST /assets/{id}/stream/mode (strategy.edit): hold, arm (with arm_at, local time), auto, live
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

	/** GET /assets/{id}/stream.json: the stream as the page polls it. */
	public function json(Request $request, string $id): Response {
		$car = scope()->findOrFail('assets', $id);
		$record = Stream::record(scope(), $car['id']);
		return $record === null ? Response::json(['error' => 'No stream for this car.'], 404) : Response::json(['stream' => Stream::view(scope(), $record)]);
	}

	/** POST /assets/{id}/stream/key (strategy.edit): set the car's stream up, or replace its host key. Shown once. */
	public function key(Request $request, string $id): Response {
		$car = scope()->findOrFail('assets', $id);
		if ($car['kind'] !== 'car') {
			flash('Only a car has a stream.', 'error');
			return redirect('/assets/' . $car['id']);
		}
		$record = Stream::record(scope(), $car['id']);
		$block = $record === null ? null : Stream::rotationBlock(Stream::view(scope(), $record));
		if ($block !== null) {
			flash($block, 'error');
			return redirect('/assets/' . $car['id'] . '/stream');
		}
		$raw = Stream::newHostKey(scope(), $car);
		// The raw key rides to the next page once, encrypted, so a refresh can't make another.
		if (!headers_sent() && PHP_SAPI !== 'cli') {
			setcookie(self::NEW_KEY_COOKIE, (string) Crypto::encrypt((string) json_encode(['asset' => $car['id'], 'key' => $raw])), [
				'expires' => time() + 60, 'path' => cookie_path(), 'secure' => is_https(), 'httponly' => true, 'samesite' => 'Strict',
			]);
		}
		return redirect('/assets/' . $car['id'] . '/stream');
	}

	/** GET /assets/{id}/stream: status, the mode controls, the action log and the host key. */
	public function show(Request $request, string $id): string {
		$car = scope()->findOrFail('assets', $id);
		if ($car['kind'] !== 'car') {
			throw new \RaceWorks\Core\HttpException(404);
		}
		$record = Stream::record(scope(), $car['id']);
		$view = $record === null ? null : Stream::view(scope(), $record);
		return view('stream/show', [
			'title' => $car['nickname'] . ' · Stream',
			'nav' => 'fleet',
			'asset' => $car,
			'stream' => $view,
			'log' => $record === null ? [] : Stream::auditEntries(scope(), $record['id']),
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
