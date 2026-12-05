<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Uuid;

/**
 * The run sheet's "Refuelled now" and "Undo last refuel" buttons, and what the
 * sheet does when an undo shows up in telemetry (docs/telemetry.md, "Refuel
 * and undo").
 *
 * A press stores a command row for the car. The bridge lists them in GET
 * /api/bridge, applies them to the car's fuel counters, and acks them in its
 * status report (Bridge::report()). The counters then say what happened: a
 * refuel raises calc_fuel_refuels, an undo raises calc_fuel_undone, and the
 * next lap that arrives carries it into the lap log.
 */
final class FuelCommands {
	public const KINDS = ['refuel', 'undo'];
	/** A command the bridge has not acked by now is failed: nobody is going to apply it. */
	public const STALE_S = 3600;
	private const MESSAGE_MAX = 250;

	/**
	 * Store a command for one of the team's cars (one with a Podium device).
	 * A command of the same kind still pending for the car is returned instead
	 * of a second one: a double click or two screens must not refuel twice.
	 *
	 * @throws \InvalidArgumentException for an unknown kind or a car that can't take one
	 */
	public static function create(Scope $s, string $assetId, string $kind, ?string $userId): string {
		if (!in_array($kind, self::KINDS, true)) {
			throw new \InvalidArgumentException('Unknown fuel command.');
		}
		return (string) $s->transaction(function () use ($s, $assetId, $kind, $userId) {
			$car = $s->one('SELECT id, podium_device FROM assets WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $assetId]);
			if ($car === null || (string) $car['podium_device'] === '') {
				throw new \InvalidArgumentException('This car has no Podium device, so no bridge follows it.');
			}
			self::expire($s);
			$pending = $s->value(
				"SELECT id FROM fuel_commands WHERE team_id = :team_id AND asset_id = :asset AND kind = :kind AND status = 'pending' ORDER BY created_at LIMIT 1",
				['asset' => $assetId, 'kind' => $kind],
			);
			return $pending ?? $s->insert('fuel_commands', [
				'asset_id' => $assetId, 'kind' => $kind, 'status' => 'pending', 'created_by' => $userId,
				'created_at' => gmdate('Y-m-d H:i:s') . substr(sprintf('%.3f', microtime(true)), -4),
			], false);
		});
	}

	/** Fail the commands nobody picked up. */
	public static function expire(Scope $s): void {
		$s->execute(
			"UPDATE fuel_commands SET status = 'failed', message = 'The bridge did not pick this up (is it running?).', updated_at = UTC_TIMESTAMP()
			 WHERE team_id = :team_id AND status = 'pending' AND created_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL " . self::STALE_S . ' SECOND)',
		);
	}

	/** The pending commands by car, oldest first, as GET /api/bridge lists them. @return array<string, list<array>> */
	public static function pendingByCar(Scope $s): array {
		self::expire($s);
		$out = [];
		foreach ($s->all("SELECT id, asset_id, kind, created_at FROM fuel_commands WHERE team_id = :team_id AND status = 'pending' ORDER BY created_at, id") as $r) {
			$out[$r['asset_id']][] = ['id' => $r['id'], 'kind' => $r['kind'], 'created_utc' => Telemetry::dtToMs($r['created_at'])];
		}
		return $out;
	}

	/**
	 * Record the bridge's acks ([{id, status: applied|failed, message, applied_utc}]).
	 * Only a pending command of this team changes, once.
	 */
	public static function ack(Scope $s, mixed $acks): void {
		if (!is_array($acks)) {
			return;
		}
		foreach (array_slice($acks, 0, 100) as $a) {
			$id = is_array($a) ? ($a['id'] ?? null) : null;
			$status = is_array($a) ? ($a['status'] ?? null) : null;
			if (!is_string($id) || !Uuid::valid($id) || !in_array($status, ['applied', 'failed'], true)) {
				continue;
			}
			$at = is_numeric($a['applied_utc'] ?? null) && $a['applied_utc'] > 946684800000 && $a['applied_utc'] < (time() + 86400) * 1000 ? (int) $a['applied_utc'] : (int) floor(microtime(true) * 1000);
			$s->execute(
				"UPDATE fuel_commands SET status = :status, message = :message, applied_at = :at, updated_at = UTC_TIMESTAMP()
				 WHERE team_id = :team_id AND id = :id AND status = 'pending'",
				['status' => $status, 'message' => mb_substr(trim((string) ($a['message'] ?? '')), 0, self::MESSAGE_MAX) ?: null, 'at' => Telemetry::dt($at), 'id' => $id],
			);
		}
	}

	/** The car's latest commands (any state), newest first, for the sheet. @return list<array> */
	public static function recent(Scope $s, string $assetId, int $limit = 3): array {
		self::expire($s);
		return $s->all(
			'SELECT fc.kind, fc.status, fc.message, fc.created_at, fc.applied_at, fc.created_by FROM fuel_commands fc
			 WHERE fc.team_id = :team_id AND fc.asset_id = :asset ORDER BY fc.created_at DESC, fc.id DESC LIMIT ' . max(1, $limit),
			['asset' => $assetId],
		);
	}

	/**
	 * An undo reached the lap log: untick the stop the undone refuel ticked, and
	 * refill Dash used from the restored count.
	 *
	 * The undone refuel is the car's latest, so its stop is the telemetry-ticked
	 * row whose lap ended on the refuel count the undo lap started with
	 * ($undo['count']). A refuel with no such row (it came during missed laps,
	 * so nothing was ticked) matches nothing and leaves earlier stops alone. A stop
	 * the crew ticked or unticked (telemetry_pit_crew) is theirs and is left;
	 * where reconcile() had moved telemetry's stop onto the crew's row, the crew's
	 * tick stays and only telemetry's claim on the stop is dropped.
	 *
	 * Dash used on the stop's row and the laps after it (up to, not including,
	 * the undo lap, whose reading is already the restored count) was counted
	 * from the refuel. Where a row still holds exactly what telemetry put there
	 * (its lap's reading at the line) the restored figure is that reading plus
	 * the count before the refuel (the stop's telemetry_fuel_before_l). With no
	 * trusted reading from before the refuel the figure cannot be restored, and
	 * the reading is cleared: the bridge's count is not trusted from the undo
	 * until the next refuel either.
	 *
	 * @param array{refuels_channel: string, count: float, used_channel: string, unit: string} $undo
	 */
	public static function undoStop(Scope $s, string $planId, int $undoSeq, array $undo): void {
		$rows = $s->all(
			'SELECT sl.id, sl.seq, sl.is_pit, sl.telemetry_pit, sl.telemetry_pit_crew, sl.dash_fuel_used_l, sl.telemetry_fuel_before_l, sl.notes, tl.stats_json
			 FROM strategy_laps sl LEFT JOIN telemetry_laps tl ON tl.id = sl.telemetry_lap_id AND tl.team_id = sl.team_id
			 WHERE sl.team_id = :team_id AND sl.plan_id = :plan AND sl.deleted_at IS NULL AND sl.seq <= :seq ORDER BY sl.seq DESC',
			['plan' => $planId, 'seq' => $undoSeq],
		);
		$stop = null;
		foreach ($rows as $r) {
			$last = (json_decode((string) $r['stats_json'], true) ?: [])[$undo['refuels_channel']]['last'] ?? null;
			if ((int) $r['telemetry_pit'] === 1 && (int) $r['telemetry_pit_crew'] === 0 && is_numeric($last) && (float) $last === $undo['count']) {
				$stop = $r;
				break;
			}
		}
		if ($stop === null) {
			return;
		}
		$before = $stop['telemetry_fuel_before_l'] === null ? null : (float) $stop['telemetry_fuel_before_l'];
		Telemetry::write($s, 'strategy_laps', $stop['id'], [
			'telemetry_pit' => 0, 'is_pit' => 0, 'telemetry_fuel_before_l' => null, 'telemetry_fuel_after_l' => null,
		] + ($stop['notes'] === Telemetry::REFUEL_NOTE ? ['notes' => null] : []));
		$same = fn (mixed $a, mixed $b) => $a !== null && $b !== null && abs((float) $a - (float) $b) < 0.005;
		foreach ($rows as $r) {
			if ((int) $r['seq'] < (int) $stop['seq'] || (int) $r['seq'] >= $undoSeq) {
				continue;
			}
			$line = Telemetry::litres((json_decode((string) $r['stats_json'], true) ?: [])[$undo['used_channel']]['last'] ?? null, $undo['unit']);
			// The stop's own row holds the reading before the fill, which the undo leaves right.
			if ($line === null || !$same($r['dash_fuel_used_l'], $line) || ($r['id'] === $stop['id'] && $same($r['dash_fuel_used_l'], $before))) {
				continue;
			}
			Telemetry::write($s, 'strategy_laps', $r['id'], ['dash_fuel_used_l' => $before === null ? null : round($line + $before, 2)]);
		}
	}
}
