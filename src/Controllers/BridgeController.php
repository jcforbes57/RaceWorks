<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Bridge;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;

/**
 * The podium-tap bridge's three endpoints (GET /api/bridge, POST
 * /api/bridge/status, POST /api/timing). Same key and status codes as
 * TelemetryController: no signed-in user, the X-Podium-Tap-Key header names
 * the team, and 4xx means the request can never be accepted.
 */
final class BridgeController {
	private const MAX_STATUS_BYTES = 256_000;

	/** The telemetry key this request authenticated with. */
	private ?string $keyId = null;

	public function follow(Request $request): Response {
		$bridge = $this->bridge($request);
		$id = trim((string) $request->query('bridge_id', ''));
		return $bridge instanceof Response ? $bridge : Response::json($bridge->follow(null, $id === '' ? null : mb_substr($id, 0, 64)));
	}

	public function status(Request $request): Response {
		return $this->withBody($request, function (Bridge $bridge, array $body) use ($request) {
			$bridge->report($body, $request->ip(), $this->keyId);
			return ['ok' => true];
		}, self::MAX_STATUS_BYTES);
	}

	public function timing(Request $request): Response {
		return $this->withBody($request, fn (Bridge $bridge, array $body) => ['ok' => true, 'batch_id' => $body['batch_id'] ?? null] + $bridge->timing($body));
	}

	/** Authenticate, read the (maybe gzip) JSON body, and answer with what $run returns. */
	private function withBody(Request $request, callable $run, int $maxBytes = BridgeRequest::MAX_BODY_BYTES): Response {
		$bridge = $this->bridge($request);
		if ($bridge instanceof Response) {
			return $bridge;
		}
		$data = BridgeRequest::body($request, $maxBytes);
		if ($data instanceof Response) {
			return $data;
		}
		try {
			return Response::json($run($bridge, $data));
		} catch (\InvalidArgumentException $e) {
			return Response::error($e->getMessage(), 400);
		}
	}

	private function bridge(Request $request): Bridge|Response {
		$key = BridgeRequest::key($request);
		if ($key instanceof Response) {
			return $key;
		}
		$this->keyId = $key['id'];
		return new Bridge(new Scope(db(), $key['team_id'], null));
	}
}
