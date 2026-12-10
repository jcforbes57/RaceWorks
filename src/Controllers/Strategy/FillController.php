<?php
declare(strict_types=1);

namespace RaceWorks\Controllers\Strategy;

use RaceWorks\Concurrency;
use RaceWorks\ConflictException;
use RaceWorks\Core\Auth;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\FuelCommands;
use RaceWorks\RunSheetSession;
use RaceWorks\Telemetry\Convert;
use RaceWorks\Telemetry\Status;
use RaceWorks\Timing;
use RaceWorks\TimingWriter;

/** What fills a run sheet from outside: telemetry and live timing switches, official laps, Red Mist, and fuel commands to the bridge. */
final class FillController {
	use PlanAccess;

	/**
	 * Switch filling the lap log from telemetry on or off. Turning it on
	 * starts from now: laps that ended earlier are left out, and the first
	 * telemetry lap goes to the row after the last one in the log.
	 */
	public function telemetry(Request $request, string $id): Response {
		$plan = $this->plan($id);
		if (($settled = $this->fillSettled($request, $plan, 'telemetry_fill', 'Telemetry fill')) !== null) {
			return $settled;
		}
		if (self::fillParam($request)) {
			$base = (int) scope()->value(
				'SELECT COALESCE(MAX(seq), 0) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL',
				['plan' => $id],
			);
			scope()->update('strategy_plans', $id, [
				'telemetry_fill' => 1,
				'telemetry_from_at' => Convert::nowDt(),
				'telemetry_seq_base' => $base,
			]);
			$message = 'Telemetry fill is on: each lap the car completes from now fills the next row of the lap log.';
		} else {
			scope()->update('strategy_plans', $id, ['telemetry_fill' => 0]);
			$message = 'Telemetry fill is off.';
		}
		$this->bumpPlan($id);
		return $this->fillReply($request, $id, $message);
	}

	/**
	 * "Refuelled now" and "Undo last refuel": store the command for the sheet's
	 * car, for the podium-tap bridge to apply (FuelCommands). Anyone with
	 * strategy.edit may press them, whoever is in control of the lap log: they
	 * change the car's fuel counters, not the log. client_id, the browser's id
	 * for the press, makes a resent press the same command.
	 */
	public function fuelCommand(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$assetId = $plan['entry_id'] ? scope()->value('SELECT asset_id FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		$kind = (string) ($request->json()['kind'] ?? '');
		$clientId = $request->json()['client_id'] ?? null;
		if ($assetId === null) {
			return Response::json(['error' => 'Choose the car for this run sheet first.'], 422);
		}
		// seen: the newest command the page showed (a page that sends none presses as before). The car's row is
		// locked across the check and the press (as FuelCommands::press locks it), so two presses at once serialise
		// and the second sees the first.
		$json = $request->json();
		try {
			$press = scope()->transaction(function () use ($assetId, $kind, $clientId, $json) {
				scope()->one('SELECT id FROM assets WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $assetId]);
				$clash = array_key_exists('seen', $json) ? $this->pressClash($assetId, $kind, is_string($clientId) ? $clientId : null, $json['seen']) : null;
				if ($clash !== null) {
					throw new ConflictException([$clash]);
				}
				return FuelCommands::press(scope(), $assetId, $kind, Auth::userId(), is_string($clientId) ? $clientId : null);
			});
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		} catch (\InvalidArgumentException $e) {
			return Response::json(['error' => $e->getMessage()], 422);
		}
		return Response::json([
			'ok' => true,
			// A resend that found the command its client id already made: the page says when, and what became of it.
			'existing' => $press['existing'],
			'status' => $press['status'],
			'created_ms' => $press['created_at'] === null ? null : Convert::dtToMs($press['created_at']),
			'message' => $kind === 'undo' ? 'Undo sent to the bridge.' : 'Refuelled now sent to the bridge.',
			'telemetry' => (new Status(scope()))->statusForPlan($plan),
		]);
	}

	/** Two people pressing for the same stop: a press of this kind made within this long, that the presser hadn't seen, asks first. */
	private const PRESS_CLASH_S = 120;

	/**
	 * Someone else pressed the same button for the car moments ago, and this page hadn't shown it ($seen: the id
	 * of the newest command it had shown, or null). Pressing again would refuel or undo twice: a conflict, unless
	 * this is a resend of a press already stored (its client id). "Use mine" sends seen = that command.
	 */
	private function pressClash(string $assetId, string $kind, ?string $clientId, mixed $seen): ?array {
		if ($clientId !== null && scope()->value('SELECT 1 FROM fuel_commands WHERE team_id = :team_id AND client_id = :c', ['c' => $clientId])) {
			return null;
		}
		$recent = scope()->one(
			'SELECT id, kind, created_by, created_at FROM fuel_commands WHERE team_id = :team_id AND asset_id = :a AND kind = :k
			 AND created_at >= UTC_TIMESTAMP(3) - INTERVAL ' . self::PRESS_CLASH_S . ' SECOND ORDER BY created_at DESC LIMIT 1',
			['a' => $assetId, 'k' => $kind],
		);
		if ($recent === null || $recent['id'] === $seen) {
			return null;
		}
		$label = $kind === 'undo' ? 'Undo last refuel' : 'Refuelled now';
		return Concurrency::conflict(['type' => 'fuel_command', 'id' => $recent['id'], 'label' => $label], 'edit',
			[['path' => 'press', 'base' => null, 'mine' => 'press', 'theirs' => 'pressed']], ['press' => $label],
			['edited_by' => $recent['created_by'], 'edited_at' => $recent['created_at'], 'edit_rev' => 0], ['id' => $recent['id'], 'kind' => $recent['kind']]);
	}

	/**
	 * A Red Mist access token for this sheet's live timing:
	 * {token, expires_utc}, or {token: null} when none can be had (no
	 * credentials, or Red Mist refused), and the page reads anonymously.
	 * Read-only and not cached by the browser; anyone who can see the sheet.
	 */
	public function redmistToken(Request $request, string $id): Response {
		$this->plan($id);
		return Response::json(\RaceWorks\RedMistToken::get() ?? ['token' => null, 'expires_utc' => null]);
	}

	/**
	 * Our car's pit stops from Red Mist's pit report for the session the sheet was timed in:
	 * {stops: [{lap, endLap, inMs, outMs, durationMs}], live, fetched_at}, or 404 when the sheet has no car
	 * number, no Red Mist lap, or Red Mist has no report. The window reads it for each stop's total time.
	 */
	public function pitStops(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$car = $plan['entry_id'] ? scope()->one('SELECT asset_id, race_number FROM event_entries WHERE team_id = :team_id AND id = :e', ['e' => $plan['entry_id']]) : null;
		// The session the sheet was set to, under the key its laps are kept (an alias maps to it); else the one most of its laps came from.
		$key = (string) ($plan['timing_session'] ?? '');
		if ($key !== '' && $car) {
			$alias = scope()->one('SELECT session_key FROM timing_session_aliases WHERE team_id = :team_id AND asset_id = :a AND alias_key = :k', ['a' => $car['asset_id'], 'k' => $key]);
			$key = $alias ? (string) $alias['session_key'] : $key;
		}
		if (\RaceWorks\RedMistPitStops::idsOf($key) === null) {
			$laps = scope()->one(
				"SELECT tl.session_key FROM strategy_laps sl JOIN timing_laps tl ON tl.id = sl.timing_lap_id
				 WHERE sl.team_id = :team_id AND sl.plan_id = :p AND sl.deleted_at IS NULL AND tl.source = 'redmist'
				 GROUP BY tl.session_key ORDER BY COUNT(*) DESC LIMIT 1",
				['p' => $plan['id']],
			);
			$key = $laps ? (string) $laps['session_key'] : '';
		}
		$ids = \RaceWorks\RedMistPitStops::idsOf($key);
		$number = $car ? trim((string) $car['race_number']) : '';
		$got = $ids !== null && $number !== '' ? \RaceWorks\RedMistPitStops::report($ids[0], $ids[1]) : null;
		if ($got === null) {
			return Response::error('No Red Mist pit report for this sheet.', 404);
		}
		return Response::json([
			'stops' => \RaceWorks\RedMistPitStops::stopsOf($got['report'], $number),
			'live' => ($got['report']['sessionStillLive'] ?? false) === true,
			'fetched_at' => $got['fetched_at'] * 1000,
		]);
	}

	/**
	 * Official laps for this sheet's car, sent by the page's live timing
	 * (field-timing.js, Red Mist or Race Monitor): {session: {key, name}, car, sent_ms, laps:
	 * [{lap, lap_ms, total_ms, crossed_ms}]}. crossed_ms is on the browser's
	 * clock; sent_ms (the browser's clock when sent) puts it on the server's.
	 * Only the elected writer's posts are taken (TimingWriter); client is the
	 * tab's id. A lap is kept once per car.
	 */
	public function timing(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$body = $request->json();
		// One writer posts official laps (TimingWriter): the bridge, or the tab holding the lease.
		if (($writer = TimingWriter::refuse(scope(), $plan, self::clientId($body['client'] ?? null))) !== null) {
			return Response::error('Another screen or the bridge is sending this car\'s official laps.', 409, ['code' => 'not_writer', 'writer' => $writer]);
		}
		$entry = $plan['entry_id'] ? scope()->one('SELECT asset_id, race_number FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		$car = trim((string) ($body['car'] ?? ''));
		if ($entry === null || $entry['asset_id'] === null || $car === '' || (string) $entry['race_number'] !== $car) {
			return Response::json(['error' => 'This run sheet\'s car has another number (or none).'], 422);
		}
		$key = mb_substr(trim((string) ($body['session']['key'] ?? '')), 0, 80);
		$laps = $body['laps'] ?? null;
		if ($key === '' || !is_array($laps)) {
			return Response::json(['error' => 'Send the session and its laps.'], 400);
		}
		// The browser's clock against ours (network delay included: well under the matching window).
		$skew = is_numeric($body['sent_ms'] ?? null) ? self::nowMs() - (int) $body['sent_ms'] : 0;
		$laps = array_map(fn ($l) => is_array($l) && is_numeric($l['crossed_ms'] ?? null) ? ['crossed_ms' => (int) $l['crossed_ms'] + $skew] + $l : null, $laps);
		$name = mb_substr(trim((string) ($body['session']['name'] ?? '')), 0, 120) ?: null;
		$timing = new Timing(scope());
		$result = $timing->record($plan, $entry['asset_id'], $car, $key, $name, $laps);
		$key = $result['session'];
		$timing->classBest($key, $name, $body['class_best'] ?? null);
		Timing::noteSession(scope(), $plan, $key, is_array($body['class_best'] ?? null) ? (string) ($body['class_best']['class'] ?? '') : null);
		return Response::json(['ok' => true] + $result + ['revision' => \RaceWorks\Plans::revision(scope(), $id)]);
	}

	/**
	 * Switch filling the lap log from official timing on or off. Like
	 * telemetry fill it starts from now, after the last row in the log, and
	 * takes laps from the first timing session that fills it.
	 */
	public function timingFill(Request $request, string $id): Response {
		$plan = $this->plan($id);
		if (($settled = $this->fillSettled($request, $plan, 'timing_fill', 'Live timing')) !== null) {
			return $settled;
		}
		if (self::fillParam($request)) {
			scope()->update('strategy_plans', $id, [
				'timing_fill' => 1,
				// A minute back: a lap that crossed just before the click still counts.
				'timing_from_at' => Convert::dt((int) floor(microtime(true) * 1000) - 60000),
				'timing_seq_base' => (int) scope()->value('SELECT COALESCE(MAX(seq), 0) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL', ['plan' => $id]),
				'timing_session' => null,
			]);
			$message = 'Live timing is on: each lap Race Monitor gives the car from now on goes on the lap log. Telemetry fills a lap only when timing has none; typed times only when neither has one.';
		} else {
			scope()->update('strategy_plans', $id, ['timing_fill' => 0]);
			$message = 'Live timing is off: this run sheet stops reading Race Monitor, on every screen.';
		}
		$this->bumpPlan($id);
		return $this->fillReply($request, $id, $message);
	}

	/**
	 * A fill switch already at the setting asked for (someone else switched it first, and this page hadn't
	 * seen it yet): nothing to do, so a fill already running keeps where it started. Null: go ahead.
	 */
	private function fillSettled(Request $request, array $plan, string $column, string $label): ?Response {
		$on = self::fillParam($request) ? 1 : 0;
		if ((int) $plan[$column] === $on) {
			return $this->fillReply($request, $plan['id'], $label . ($on ? ' is already on.' : ' is already off.'));
		}
		scope()->update('strategy_plans', $plan['id'], Concurrency::stamp($plan, [$column]), false);
		return null;
	}

	/** The fill switch's new setting, from a form ("fill" = 1) or the run sheet's lights (JSON). */
	private static function fillParam(Request $request): bool {
		$value = $request->wantsJson() ? ($request->json()['fill'] ?? null) : $request->str('fill');
		return $value === true || $value === 1 || $value === '1';
	}

	/**
	 * After a fill switch: the run sheet's lights get JSON (the plan, so every
	 * light and the lap log redraw at once); a plain form gets a redirect and
	 * the message as a flash.
	 */
	private function fillReply(Request $request, string $id, string $message, bool $refused = false): Response {
		if ($request->wantsJson()) {
			if ($refused) {
				return Response::json(['error' => $message], 409);
			}
			$plan = $this->plan($id);
			return Response::json([
				'ok' => true,
				'message' => $message,
				'revision' => (int) $plan['revision'],
				'plan' => $this->planPayload($plan),
				'telemetry' => (new Status(scope()))->statusForPlan($plan),
			]);
		}
		flash($message, $refused ? 'error' : 'ok');
		return redirect('/strategy/' . $id);
	}

	/**
	 * Sync the run sheet's track session now. Laps keep it in sync on their
	 * own; no page links here, and a POST to it syncs and redirects.
	 */
	public function logSession(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$laps = RunSheetSession::syncTrackSession(scope(), $plan);
		if ($laps === null) {
			flash('Choose the car for this run sheet first (Settings).', 'error');
		} else {
			flash("Session updated: {$laps} laps (pace laps included).");
		}
		return redirect('/strategy/' . $id);
	}
}
