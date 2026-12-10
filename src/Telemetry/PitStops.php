<?php
declare(strict_types=1);

namespace RaceWorks\Telemetry;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Uuid;
use RaceWorks\LapDriver;
use RaceWorks\PlannedNotes;
use RaceWorks\Plans;
use RaceWorks\Telemetry;
use RaceWorks\Timing;

/** Pit stops the bridge reports: stored for the car, then placed on its run sheets' laps, with the refuel each one carries. */
final class PitStops {
	public function __construct(private Scope $s) {
	}

	/**
	 * Store a pit_stop item (the car stopped in the pit box and drove off),
	 * once per car and start. False when the item is unusable or the session
	 * has no car.
	 */
	public function pitStop(array $session, array $item, string $bridge): bool {
		$startMs = Convert::utcMs($item['start_utc'] ?? null);
		$endMs = Convert::utcMs($item['end_utc'] ?? null);
		if ($session['asset_id'] === null || $startMs === null || $endMs === null || $endMs < $startMs || $endMs - $startMs > 86_400_000) {
			return false;
		}
		$num = fn ($k, $max) => is_numeric($item[$k] ?? null) && abs((float) $item[$k]) <= $max ? round((float) $item[$k], 6) : null;
		// A refuel the refuel count already kept for this stop becomes this
		// record (keeping its count and fuel after), to be placed again by
		// the stop's own times; unless the tick it made is gone (the crew
		// unticked it): then it stays as it is, placed.
		$refuel = empty($item['refuel']) ? null : $this->s->one(
			'SELECT id, applied_at, strategy_lap_id FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :asset AND source = \'refuel\'
			 AND start_at BETWEEN :early AND :late ORDER BY start_at LIMIT 1',
			['asset' => $session['asset_id'], 'early' => Telemetry::dt($startMs - self::SAME_STOP_AFTER_S * 1000), 'late' => Telemetry::dt($endMs + self::SAME_STOP_BEFORE_S * 1000)],
		);
		if ($refuel !== null) {
			$ticked = $refuel['strategy_lap_id'] === null ? null
				: $this->s->value('SELECT is_pit FROM strategy_laps WHERE id = :id AND team_id = :team_id', ['id' => $refuel['strategy_lap_id']]);
			$again = $refuel['applied_at'] === null || (int) $ticked === 1;
			$this->s->execute(
				'UPDATE IGNORE telemetry_pit_stops SET source = \'bridge\', session_id = :session, bridge_id = :bridge, start_at = :start, end_at = :end,
				 trusted = :trusted, used_before_l = COALESCE(used_before_l, :used), lat = :lat, lon = :lon, dist_from_line_m = :dist' . ($again ? ', applied_at = NULL' : '') . '
				 WHERE id = :id AND team_id = :team_id',
				['id' => $refuel['id'], 'session' => $session['id'], 'bridge' => $bridge, 'start' => Telemetry::dt($startMs), 'end' => Telemetry::dt($endMs),
					'trusted' => empty($item['trusted']) ? 0 : 1, 'used' => Telemetry::litres($item['used_before_l'] ?? null, 'L'),
					'lat' => $num('lat', 90), 'lon' => $num('lon', 180), 'dist' => $num('dist_from_line_m', 100000)],
			);
			if (($item['dash_reset_utc'] ?? null) !== null) {
				$this->storeDashReset($session['asset_id'], $startMs, $item['dash_reset_utc'], $item['used_at_dash_reset_l'] ?? null);
			}
			return true;
		}
		$this->s->execute(
			'INSERT IGNORE INTO telemetry_pit_stops (id, team_id, session_id, asset_id, bridge_id, source, start_at, end_at, refuel, refuel_count, trusted, used_before_l, lat, lon, dist_from_line_m)
			 VALUES (:id, :team_id, :session, :asset, :bridge, :source, :start, :end, :refuel, :count, :trusted, :used, :lat, :lon, :dist)',
			[
				'id' => Uuid::v7(), 'session' => $session['id'], 'asset' => $session['asset_id'], 'bridge' => $bridge, 'source' => 'bridge',
				'start' => Telemetry::dt($startMs), 'end' => Telemetry::dt($endMs),
				'refuel' => empty($item['refuel']) ? 0 : 1,
				'count' => is_numeric($item['refuel_count'] ?? null) ? (int) $item['refuel_count'] : null,
				'trusted' => empty($item['trusted']) ? 0 : 1,
				'used' => Telemetry::litres($item['used_before_l'] ?? null, 'L'),
				'lat' => $num('lat', 90), 'lon' => $num('lon', 180), 'dist' => $num('dist_from_line_m', 100000),
			],
		);
		if (($item['dash_reset_utc'] ?? null) !== null) {
			$this->storeDashReset($session['asset_id'], $startMs, $item['dash_reset_utc'], $item['used_at_dash_reset_l'] ?? null);
		}
		return true;
	}

	/**
	 * Store a dash_reset item (the driver reset the dash's fuel count: the MRK
	 * press). It names its stop by pit_start_utc (null for a press with no
	 * stop, such as one before the race). False when unusable.
	 */
	public function dashReset(array $session, array $item): bool {
		if ($session['asset_id'] === null) {
			return false;
		}
		return $this->storeDashReset($session['asset_id'], Convert::utcMs($item['pit_start_utc'] ?? null), $item['utc'] ?? null, $item['used_l'] ?? null);
	}

	/** The litres a press may say were used from the fill to it: slightly negative when pressed just before the fill counted. */
	private const DASH_RESET_MIN_L = -10.0;
	private const DASH_RESET_MAX_L = 200.0;

	/**
	 * Keep a press of the car's dash reset, one per car and time: the same
	 * press sent again (a retried batch, a bridge resending after a crash) is
	 * the same press, and its latest copy wins, stop and litres alike. The
	 * run sheet takes a stop's latest press (StrategyController::laps).
	 */
	private function storeDashReset(string $assetId, ?int $pitMs, mixed $utc, mixed $used): bool {
		$atMs = Convert::utcMs($utc);
		$litres = is_numeric($used) ? (float) $used : null;
		if ($atMs === null || $litres === null || $litres < self::DASH_RESET_MIN_L || $litres > self::DASH_RESET_MAX_L) {
			return false;
		}
		$this->s->execute(
			'INSERT INTO telemetry_dash_resets (team_id, asset_id, at, pit_start_at, used_l) VALUES (:team_id, :asset, :at, :pit, :used)
			 ON DUPLICATE KEY UPDATE pit_start_at = VALUES(pit_start_at), used_l = VALUES(used_l), updated_at = CURRENT_TIMESTAMP',
			['asset' => $assetId, 'at' => Telemetry::dt($atMs), 'pit' => $pitMs === null ? null : Telemetry::dt($pitMs), 'used' => round($litres, 3)],
		);
		return true;
	}

	/**
	 * Which row a stop goes on: the first lap whose crossing is at or after
	 * the stop, so the lap whose (previous crossing, its crossing] holds it.
	 * With the box past the line the car crosses, then stops: the stop is in
	 * the next lap (the long one). With it before the line the car stops,
	 * then crosses: the lap in progress. $crossings are in row order, null
	 * for a row with no known crossing (skipped). Null when the stop is after
	 * the last crossing: its lap hasn't posted yet.
	 *
	 * @param list<?int> $crossings
	 */
	public static function stopRowIndex(array $crossings, int $atMs): ?int {
		foreach ($crossings as $i => $c) {
			if ($c !== null && $c >= $atMs) {
				return $i;
			}
		}
		return null;
	}

	/**
	 * A run sheet's rows in order, each with crossing_ms: when its lap ended
	 * on the car's (telemetry's) clock. Official timing's crossing first
	 * (moved by the car's latest clock offset), else the telemetry lap's end,
	 * else when the row was typed.
	 */
	public function stopRows(string $planId, string $assetId): array {
		$rows = $this->s->all(
			'SELECT sl.*, tl.end_at AS tl_end_at, tm.crossed_at AS tm_crossed_at
			 FROM strategy_laps sl
			 LEFT JOIN telemetry_laps tl ON tl.id = sl.telemetry_lap_id AND tl.team_id = sl.team_id
			 LEFT JOIN timing_laps tm ON tm.id = sl.timing_lap_id AND tm.team_id = sl.team_id
			 WHERE sl.team_id = :team_id AND sl.plan_id = :plan AND sl.deleted_at IS NULL ORDER BY sl.seq',
			['plan' => $planId],
		);
		$offset = null;
		foreach ($rows as &$r) {
			if ($r['tm_crossed_at'] !== null) {
				$offset ??= (new Timing($this->s))->latestClockOffset($assetId);
				$r['crossing_ms'] = Telemetry::dtToMs((string) $r['tm_crossed_at']) + $offset;
			} elseif ($r['tl_end_at'] !== null) {
				$r['crossing_ms'] = Telemetry::dtToMs((string) $r['tl_end_at']);
			} else {
				$r['crossing_ms'] = $r['entered_ms'] !== null ? (int) $r['entered_ms'] : null;
			}
		}
		unset($r);
		return $rows;
	}

	/** Seconds around a stop within which another record of the car is the same stop seen another way. */
	private const SAME_STOP_BEFORE_S = 60;
	private const SAME_STOP_AFTER_S = 60;

	/**
	 * Put the car's stored stops that aren't on a run sheet yet (the bridge's
	 * pit_stop items and the refuels the refuel count found) on the row of the
	 * lap holding the stop's start (stopRowIndex). A stop after the last
	 * crossing waits for the next lap to post (from telemetry or official
	 * timing), up to two days behind the car's newest lap.
	 */
	public function applyPitStops(string $assetId): void {
		$stops = $this->s->all(
			'SELECT * FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :asset AND applied_at IS NULL
			 AND end_at > (SELECT COALESCE(MAX(end_at), :none) FROM telemetry_laps WHERE team_id = :team_id AND asset_id = :asset) - INTERVAL 2 DAY ORDER BY start_at',
			['asset' => $assetId, 'none' => '9999-12-31'],
		);
		foreach ($stops as $stop) {
			$planId = (new Telemetry($this->s))->fillPlanId($assetId, $stop['end_at']);
			if ($planId === null) {
				continue;
			}
			Telemetry::ingestTransaction($this->s, function () use ($stop, $planId, $assetId) {
				$plan = $this->s->one('SELECT * FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $planId]);
				if ($plan === null || (int) $plan['telemetry_fill'] !== 1 || $plan['telemetry_from_at'] === null || $plan['telemetry_from_at'] > $stop['end_at']) {
					return;
				}
				$rows = $this->stopRows($planId, $assetId);
				$startMs = Telemetry::dtToMs($stop['start_at']);
				$endMs = Telemetry::dtToMs($stop['end_at']);
				$index = self::stopRowIndex(array_column($rows, 'crossing_ms'), $startMs);
				// Not posted yet, or behind a row with no crossing (a lap telemetry missed): can't be placed yet.
				if ($index === null) {
					return;
				}
				if ($index > 0 && $rows[$index - 1]['crossing_ms'] === null) {
					// Say so on that row once the stop has waited a while: nothing will give it a crossing.
					$gap = $rows[$index - 1];
					if ($gap['notes'] === null && (int) $this->s->value('SELECT created_at < UTC_TIMESTAMP() - INTERVAL ' . self::STOP_WAIT_NOTE_S . ' SECOND FROM telemetry_pit_stops WHERE id = :id AND team_id = :team_id', ['id' => $stop['id']]) === 1) {
						Telemetry::write($this->s, 'strategy_laps', $gap['id'], ['notes' => sprintf(self::STOP_WAITING_NOTE, gmdate('H:i:s', intdiv($startMs, 1000)))]);
						Plans::touch($this->s, $planId);
					}
					return;
				}
				$target = $rows[$index];
				// The stop is already on the sheet when the target, a lap the stop
				// runs into, or the lap before has a tick (a crew tick on the in-lap
				// when the box is past the line), or the same stop was already put on
				// the sheet from the other source; and a row whose tick the crew changed is theirs.
				$near = [$index => $target, $index - 1 => $rows[$index - 1] ?? null];
				foreach ($rows as $i => $r) {
					if ($i > $index && $r['crossing_ms'] !== null && ($rows[$i - 1]['crossing_ms'] ?? PHP_INT_MAX) < $endMs) {
						$near[$i] = $r;
					}
				}
				$settled = (int) $this->s->value(
					'SELECT COUNT(*) FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :asset AND id <> :id AND applied_at IS NOT NULL
					 AND start_at BETWEEN DATE_SUB(:start, INTERVAL ' . self::SAME_STOP_BEFORE_S . ' SECOND) AND DATE_ADD(:end, INTERVAL ' . self::SAME_STOP_AFTER_S . ' SECOND)',
					['asset' => $assetId, 'id' => $stop['id'], 'start' => $stop['start_at'], 'end' => $stop['end_at']],
				) > 0;
				foreach (array_filter($near) as $r) {
					$settled = $settled || (int) $r['is_pit'] === 1 || (int) $r['telemetry_pit_crew'] === 1;
				}
				// A stop on a pace row (the car sitting on the grid off the racing line) is not a race stop: applied, not ticked.
				if (!$settled && $target['flag'] !== 'P') {
					$values = ['is_pit' => 1, 'full_tank' => 0, 'telemetry_pit' => 1];
					if ((int) $stop['refuel'] === 1) {
						$values['notes'] = $target['notes'] ?? Telemetry::REFUEL_NOTE;
						if ($stop['used_before_l'] !== null) {
							// Dash used on a stop row is the reading before the fill; the lap's own
							// (after the fill) is telemetry's until somebody saves the row.
							$values['dash_fuel_used_l'] = $target['created_by'] === null ? $stop['used_before_l'] : ($target['dash_fuel_used_l'] ?? $stop['used_before_l']);
							$values['telemetry_fuel_before_l'] = $stop['used_before_l'];
						}
						if ($stop['used_after_l'] !== null) {
							$values['telemetry_fuel_after_l'] = $stop['used_after_l'];
						}
					}
					Telemetry::write($this->s, 'strategy_laps', $target['id'], Telemetry::dashSource($values, $target, Telemetry::DASH_TELEMETRY));
					LapDriver::pitTicked($this->s, $target['id']);
					$target['is_pit'] = 1;
					Telemetry::reconcile($this->s, $planId);
					Plans::touch($this->s, $planId);
				}
				// The row holding the stop's tick: the target, else the near row whose tick settled it.
				$holder = $target;
				foreach (array_filter($near) as $r) {
					$holder = (int) $holder['is_pit'] === 1 || (int) $r['is_pit'] !== 1 ? $holder : $r;
				}
				$this->stampStop($planId, $stop, $holder, $rows, $index);
				// The note a row got while the stop waited behind it is done with.
				$waiting = sprintf(self::STOP_WAITING_NOTE, gmdate('H:i:s', intdiv($startMs, 1000)));
				foreach ($rows as $r) {
					if (PlannedNotes::without($r['notes'], $waiting) !== $r['notes']) {
						Telemetry::write($this->s, 'strategy_laps', $r['id'], ['notes' => PlannedNotes::without($r['notes'], $waiting)]);
						Plans::touch($this->s, $planId);
					}
				}
				$this->s->execute('UPDATE telemetry_pit_stops SET applied_at = UTC_TIMESTAMP() WHERE id = :id AND team_id = :team_id', ['id' => $stop['id']]);
			});
		}
	}

	/** How long a stop waits behind a row with no crossing before the sheet says so. */
	private const STOP_WAIT_NOTE_S = 300;
	public const STOP_WAITING_NOTE = 'pit stop at %s UTC waits: this lap has no crossing time';

	/**
	 * Note on a stop record the row holding its tick ($holder: the lap the
	 * stop is in, or the crew's tick that settled it), and on that row, when
	 * it is the ticked lap the stop is in ($rows[$index]), the stop's time in
	 * its lap: stop_offset_ms from the line before to the car stopping,
	 * stop_ms stood still. The bridge's stop, which saw the car stop and go,
	 * replaces a time from the refuel count (when the level rose).
	 */
	private function stampStop(string $planId, array $stop, array $holder, array $rows, int $index): void {
		$this->s->execute('UPDATE telemetry_pit_stops SET strategy_lap_id = :row WHERE id = :id AND team_id = :team_id', ['row' => $holder['id'], 'id' => $stop['id']]);
		$target = $rows[$index];
		if ($holder['id'] !== $target['id'] || (int) $holder['is_pit'] !== 1 || ($target['stop_offset_ms'] !== null && $stop['source'] !== 'bridge')) {
			return;
		}
		$prev = null;
		for ($i = $index - 1; $i >= 0 && $prev === null; $i--) {
			$prev = $rows[$i]['crossing_ms'];
		}
		if ($prev === null) {
			return;
		}
		$startMs = Telemetry::dtToMs($stop['start_at']);
		Telemetry::write($this->s, 'strategy_laps', $target['id'], ['stop_offset_ms' => $startMs - $prev, 'stop_ms' => Telemetry::dtToMs($stop['end_at']) - $startMs]);
		Plans::touch($this->s, $planId);
	}

	/**
	 * Keep a refuel the refuel count found as a stop of the car, at the time
	 * the count went up. One inside the bridge's pit_stop for it is that stop:
	 * the bridge's record takes the count and the fuel after the fill. On the
	 * row the lap filled ($rowId) it is applied there already; otherwise
	 * applyPitStops() puts it on its lap.
	 */
	public function recordRefuel(array $lap, array $fuel, array $plan, ?string $rowId): void {
		$bridge = $this->bridgeStop($lap['asset_id'], $fuel['at_ms']);
		if ($bridge !== null) {
			$this->s->execute(
				'UPDATE telemetry_pit_stops SET used_after_l = :after, refuel_count = COALESCE(:count, refuel_count) WHERE id = :id AND team_id = :team_id',
				['after' => $fuel['after'], 'count' => $fuel['count'], 'id' => $bridge['id']],
			);
			$id = $bridge['id'];
		} else {
			$id = Uuid::v7();
			$this->s->execute(
				'INSERT IGNORE INTO telemetry_pit_stops (id, team_id, session_id, asset_id, bridge_id, source, start_at, end_at, refuel, refuel_count, trusted, used_before_l, used_after_l)
				 VALUES (:id, :team_id, :session, :asset, :bridge, \'refuel\', :at, :at2, 1, :count, :trusted, :before, :after)',
				['id' => $id, 'session' => $lap['session_id'], 'asset' => $lap['asset_id'], 'bridge' => $lap['bridge_id'] ?? null,
					'at' => Telemetry::dt($fuel['at_ms']), 'at2' => Telemetry::dt($fuel['at_ms']), 'count' => $fuel['count'], 'trusted' => $fuel['before'] !== null ? 1 : 0,
					'before' => $fuel['before'], 'after' => $fuel['after']],
			);
		}
		if ($rowId === null) {
			return;
		}
		$this->s->execute('UPDATE telemetry_pit_stops SET applied_at = COALESCE(applied_at, UTC_TIMESTAMP()) WHERE id = :id AND team_id = :team_id', ['id' => $id]);
		$stop = $this->s->find('telemetry_pit_stops', $id);
		$rows = $this->stopRows($plan['id'], $lap['asset_id']);
		foreach ($rows as $i => $r) {
			if ($r['id'] === $rowId && $stop !== null) {
				$this->stampStop($plan['id'], $stop, $r, $rows, $i);
			}
		}
	}

	/** The bridge's pit_stop with a refuel that a refuel at $atMs falls in (a minute either side), or null. */
	public function bridgeStop(string $assetId, int $atMs): ?array {
		return $this->s->one(
			'SELECT * FROM telemetry_pit_stops WHERE team_id = :team_id AND asset_id = :asset AND source = \'bridge\' AND refuel = 1
			 AND start_at <= :late AND end_at >= :early ORDER BY start_at DESC LIMIT 1',
			['asset' => $assetId, 'late' => Telemetry::dt($atMs + self::SAME_STOP_BEFORE_S * 1000), 'early' => Telemetry::dt($atMs - self::SAME_STOP_AFTER_S * 1000)],
		);
	}
}
