<?php
declare(strict_types=1);

namespace RaceWorks\Telemetry;

use RaceWorks\Core\Db;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Units;
use RaceWorks\FuelJugs;
use RaceWorks\LapDriver;
use RaceWorks\PlannedNotes;
use RaceWorks\Telemetry;
use RaceWorks\Timing;

/** Writing a run sheet's lap rows: which source owns each value, the pit ticks, and twin rows for one lap. */
final class LapRows {
	/**
	 * Settle where each refuel stop telemetry ticked belongs, whichever came
	 * first: the telemetry lap or the crew's ticks. Runs with the plan row
	 * locked (the transaction's first statement), after every fill and every
	 * lap save.
	 *
	 * When the crew ticked the row just before a telemetry stop (the pit box
	 * is past the timing line, so the fill showed up on the out-lap), the
	 * stop is theirs: the telemetry row is unticked and takes the reading
	 * after the fill, and the crew's row the reading before it (if blank).
	 * If the crew unticks that row again, the telemetry row is ticked again.
	 * A row whose tick the crew set or cleared themselves (telemetry_pit_crew)
	 * is never changed. Dash used is only rewritten while it still holds what
	 * telemetry put there.
	 */
	public static function reconcile(Scope $s, string $planId): void {
		$rows = $s->all(
			'SELECT id, seq, is_pit, telemetry_pit, telemetry_pit_crew, dash_fuel_used_l, telemetry_fuel_before_l, telemetry_fuel_after_l
			 FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL ORDER BY seq',
			['plan' => $planId],
		);
		$same = fn ($a, $b) => $a === null ? $b === null : ($b !== null && abs((float) $a - (float) $b) < Units::SAME_LITRES);
		foreach ($rows as $i => $r) {
			if ((int) $r['telemetry_pit'] !== 1 || (int) $r['telemetry_pit_crew'] === 1) {
				continue;
			}
			$p = $rows[$i - 1] ?? null;
			$crewStop = $p !== null && (int) $p['is_pit'] === 1 && ((int) $p['telemetry_pit'] === 0 || (int) $p['telemetry_pit_crew'] === 1);
			$mine = $r['dash_fuel_used_l'] === null;
			if ($crewStop && (int) $r['is_pit'] === 1) {
				$mine = $mine || $same($r['dash_fuel_used_l'], $r['telemetry_fuel_before_l']);
				self::write($s, 'strategy_laps', $r['id'], self::dashSource(['is_pit' => 0] + ($mine ? ['dash_fuel_used_l' => $r['telemetry_fuel_after_l']] : []), $r, self::DASH_TELEMETRY));
				LapDriver::pitUnticked($s, $r['id']);
				if ($p['dash_fuel_used_l'] === null && $r['telemetry_fuel_before_l'] !== null) {
					self::write($s, 'strategy_laps', $p['id'], self::dashSource(['dash_fuel_used_l' => $r['telemetry_fuel_before_l']], $p, self::DASH_TELEMETRY));
					$rows[$i - 1]['dash_fuel_used_l'] = $r['telemetry_fuel_before_l'];
				}
			} elseif (!$crewStop && (int) $r['is_pit'] === 0) {
				$mine = $mine || $same($r['dash_fuel_used_l'], $r['telemetry_fuel_after_l']);
				self::write($s, 'strategy_laps', $r['id'], self::dashSource(['is_pit' => 1, 'full_tank' => 0] + ($mine ? ['dash_fuel_used_l' => $r['telemetry_fuel_before_l']] : []), $r, self::DASH_TELEMETRY));
				LapDriver::pitTicked($s, $r['id']);
				// The crew unticked the row the stop had moved to: take back the
				// reading put there, unless it has been changed since.
				if ($p !== null && $r['telemetry_fuel_before_l'] !== null && $same($p['dash_fuel_used_l'], $r['telemetry_fuel_before_l'])) {
					self::write($s, 'strategy_laps', $p['id'], self::dashSource(['dash_fuel_used_l' => null], $p, self::DASH_TELEMETRY));
				}
			}
		}
		// A pit lap telemetry added gets its jug-weights stop.
		FuelJugs::ensureStops($s, $planId);
	}

	public const DASH_TELEMETRY = 'telemetry';
	public const DASH_TYPED = 'typed';

	/**
	 * Stamp who wrote Used dash (strategy_laps.dash_fuel_source) on values about
	 * to be written over $existing (null or [] for a new row): $by when the value
	 * is set or changed, NULL when it is cleared, and left alone when it is the
	 * value already there (a save carrying it back, telemetry filling around a
	 * typed reading). Every writer of dash_fuel_used_l goes through here.
	 */
	public static function dashSource(array $values, ?array $existing, string $by): array {
		if (!array_key_exists('dash_fuel_used_l', $values)) {
			return $values;
		}
		$new = $values['dash_fuel_used_l'];
		$old = $existing['dash_fuel_used_l'] ?? null;
		if ($new === null) {
			$values['dash_fuel_source'] = null;
		} elseif ($old === null || abs((float) $new - (float) $old) >= Units::SAME_LITRES) {
			$values['dash_fuel_source'] = $by;
		}
		return $values;
	}

	/**
	 * Update one of the team's rows without reading it first. Scope::update()
	 * reads the row again with a plain SELECT, which in a REPEATABLE READ
	 * transaction that has already read something comes from its snapshot
	 * and can miss a row committed since.
	 */
	public static function write(Scope $s, string $table, string $id, array $data): void {
		Db::assertIdentifier($table);
		$set = [];
		$params = ['id' => $id, 'updated_at' => gmdate('Y-m-d H:i:s')];
		foreach ($data as $column => $value) {
			Db::assertIdentifier((string) $column);
			$set[] = "`{$column}` = :v_{$column}";
			$params["v_{$column}"] = $value;
		}
		$s->execute("UPDATE `{$table}` SET " . implode(', ', $set) . ', updated_at = :updated_at WHERE id = :id AND team_id = :team_id', $params);
	}

	/**
	 * Lap time and its source when telemetry fills a row: official timing's
	 * time stays; otherwise telemetry's replaces a typed one (see lapTime()).
	 */
	public static function lapTimeValues(?array $row, mixed $telemetryMs): array {
		if (($row['lap_source'] ?? null) === Timing::OFFICIAL && $row['lap_ms'] !== null) {
			return ['lap_ms' => $row['lap_ms']];
		}
		$typed = $row['lap_ms'] ?? null;
		$ms = self::lapTime($typed, $telemetryMs);
		if ($ms === null) {
			return ['lap_ms' => null, 'lap_source' => null];
		}
		$usedTelemetry = $telemetryMs !== null && ($typed === null || !Telemetry::TYPED_LAP_TIME_WINS);
		return ['lap_ms' => $ms, 'lap_source' => $usedTelemetry ? Timing::TELEMETRY : ($row['lap_source'] ?? Timing::MANUAL)];
	}

	/** The lap time a row ends up with when telemetry fills it. */
	public static function lapTime(mixed $typed, mixed $telemetry): mixed {
		if (Telemetry::TYPED_LAP_TIME_WINS) {
			return $typed ?? $telemetry;
		}
		return $telemetry ?? $typed;
	}

	/** A reading in L or gal → litres, or null if unusable. */
	public static function litres(mixed $value, ?string $unit): ?float {
		if (!is_numeric($value)) {
			return null;
		}
		$litres = $unit === 'gal' ? Units::toLitres((float) $value, 'gal') : (float) $value;
		return $litres >= 0 && $litres <= 500 ? round($litres, 2) : null;
	}

	/**
	 * An editor save of an existing row. Telemetry fills lap time, dash used,
	 * when the lap ended and a refuel note: a save that sends those blank
	 * (the browser's copy predates the fill) keeps them, and a different
	 * value typed over them still wins; so does the lap's flag when it came
	 * from race control's flags. Saving a row telemetry added claims it
	 * (created_by), so it's no longer offered to "Add lap".
	 */
	public static function keepFilled(array $row, array $existing, ?string $userId = null, ?int $pitSeen = null, ?string $flagSeen = null, ?float $dashSeen = null): array {
		$row['created_by'] = $existing['created_by'] ?? $userId;
		$row['telemetry_placeholder'] = 0;
		// A flag set from race control's flags: a save carrying the flag that
		// browser last saw (it predates telemetry setting it) keeps telemetry's;
		// any other flag is the crew's choice and stays.
		if ((int) ($existing['telemetry_flag'] ?? 0) === 1 && array_key_exists('flag', $row) && $row['flag'] !== $existing['flag']) {
			if ($flagSeen !== null && $row['flag'] === $flagSeen) {
				$row['flag'] = $existing['flag'];
			} else {
				$row['telemetry_flag'] = 0;
			}
		}
		// On a stop telemetry ticked, the crew changing the tick is final. A
		// save whose tick is just what that browser last saw (it hadn't seen
		// telemetry's change yet) leaves the stored tick alone.
		if ((int) ($existing['telemetry_pit'] ?? 0) === 1 && array_key_exists('is_pit', $row) && (int) $row['is_pit'] !== (int) $existing['is_pit']) {
			if ($pitSeen !== null && (int) $row['is_pit'] === $pitSeen) {
				$row['is_pit'] = (int) $existing['is_pit'];
				$row['full_tank'] = (int) $existing['full_tank'];
			} else {
				$row['telemetry_pit_crew'] = 1;
			}
		}
		// Used dash blanked by someone who saw the value there (dash_seen): a
		// deliberate clear, not a copy that predates telemetry's reading. It
		// goes back to what telemetry read for the lap (its counter, or before
		// the fill on a pit lap), or blank when telemetry has nothing. The
		// caller stamps it as telemetry's (_dash_restored).
		if ($existing['telemetry_lap_id'] !== null && array_key_exists('dash_fuel_used_l', $row) && $row['dash_fuel_used_l'] === null
			&& $dashSeen !== null && $existing['dash_fuel_used_l'] !== null && abs((float) $existing['dash_fuel_used_l'] - $dashSeen) < Units::SAME_LITRES) {
			$pit = (int) ($row['is_pit'] ?? $existing['is_pit']) === 1;
			$tele = $pit ? ($existing['telemetry_fuel_before_l'] ?? $existing['telemetry_fuel_used_l'] ?? null) : ($existing['telemetry_fuel_used_l'] ?? null);
			$row['dash_fuel_used_l'] = $tele;
			$row['_dash_restored'] = $tele !== null;
			$dashCleared = true;
		}
		if ($existing['telemetry_lap_id'] !== null || ($existing['timing_lap_id'] ?? null) !== null) {
			foreach ($existing['telemetry_lap_id'] !== null ? ['lap_ms', 'dash_fuel_used_l', 'entered_ms', 'notes'] : ['lap_ms', 'entered_ms'] as $col) {
				if ($col === 'dash_fuel_used_l' && !empty($dashCleared)) {
					continue;
				}
				if (($row[$col] ?? null) === null && $existing[$col] !== null) {
					$row[$col] = $existing[$col];
				}
			}
		}
		// The same time as stored keeps its source; a different one is the crew's.
		$row['lap_source'] = Timing::sourceAfterSave($row['lap_ms'] ?? null, $existing);
		return $row;
	}

	/**
	 * A new lap from the editor when telemetry already has a row waiting for
	 * it: a blank row for a missed lap, or a row a telemetry lap added that
	 * nobody has saved yet (the editor typed the lap before their sheet saw
	 * it, or pressed "Add lap" with rows waiting). The two are the same lap,
	 * so the editor's row takes the waiting row's place in the log (its seq),
	 * its telemetry link, its pit tick and any value the editor left blank,
	 * and the waiting row goes. The row with the same seq is taken if there is
	 * one; otherwise, while the sheet fills from telemetry, the earliest
	 * waiting row.
	 */
	public static function absorbTwin(Scope $s, string $planId, array $row, array &$absorbed): array {
		if ($row['deleted_at'] !== null) {
			return $row;
		}
		$waiting = 'team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL AND created_by IS NULL
			AND (telemetry_lap_id IS NOT NULL OR timing_lap_id IS NOT NULL OR telemetry_placeholder = 1)';
		$twin = $s->one("SELECT * FROM strategy_laps WHERE {$waiting} AND seq = :seq LIMIT 1", ['plan' => $planId, 'seq' => $row['seq']]);
		if ($twin === null && (int) $s->value('SELECT telemetry_fill OR timing_fill FROM strategy_plans WHERE id = :plan AND team_id = :team_id', ['plan' => $planId]) === 1) {
			// Not a pace row: a lap the crew adds is a race lap.
			$twin = $s->one("SELECT * FROM strategy_laps WHERE {$waiting} AND flag <> 'P' ORDER BY seq LIMIT 1", ['plan' => $planId]);
		}
		if ($twin === null) {
			return $row;
		}
		self::write($s, 'strategy_laps', $twin['id'], ['telemetry_lap_id' => null, 'timing_lap_id' => null, 'telemetry_placeholder' => 0, 'deleted_at' => gmdate('Y-m-d H:i:s')]);
		$row['seq'] = (int) $twin['seq'];
		$row['telemetry_lap_id'] = $twin['telemetry_lap_id'];
		$row['timing_lap_id'] = $twin['timing_lap_id'];
		// The waiting row's time when it came from a better source than typing.
		$typed = $row['lap_ms'] ?? null;
		if ($twin['lap_source'] === Timing::OFFICIAL && $twin['lap_ms'] !== null) {
			[$row['lap_ms'], $row['lap_source']] = [(int) $twin['lap_ms'], Timing::OFFICIAL];
		} elseif ($twin['telemetry_lap_id'] !== null) {
			$row['lap_ms'] = self::lapTime($typed, $twin['lap_ms']);
			$row['lap_source'] = $row['lap_ms'] === null ? null : ($typed === null || ($twin['lap_ms'] !== null && !Telemetry::TYPED_LAP_TIME_WINS) ? Timing::TELEMETRY : Timing::MANUAL);
		} else {
			$row['lap_source'] = $typed === null ? null : Timing::MANUAL;
		}
		foreach (['dash_fuel_used_l', 'entered_ms'] as $col) {
			$row[$col] ??= $twin[$col];
		}
		// Used dash taken from the waiting row keeps its source; a different one was typed.
		$row = self::dashSource($row, $twin, self::DASH_TYPED) + ['dash_fuel_source' => $twin['dash_fuel_source'] ?? null];
		// Notes typed in the form go after the waiting row's (a planned note folded into it, say), not over them.
		$typedNote = trim((string) ($row['notes'] ?? ''));
		$twinNote = trim((string) ($twin['notes'] ?? ''));
		$row['notes'] = $typedNote === '' || $typedNote === $twinNote ? ($twin['notes'] ?? $row['notes'] ?? null)
			: ($twinNote === '' ? $row['notes'] : PlannedNotes::appendTyped($twinNote, $typedNote));
		if ((int) $twin['is_pit'] === 1 && empty($row['is_pit'])) {
			$row['is_pit'] = 1;
			$row['full_tank'] = (int) $twin['full_tank'];
		}
		foreach (['telemetry_pit', 'telemetry_pit_crew', 'telemetry_fuel_before_l', 'telemetry_fuel_after_l', 'telemetry_fuel_used_l', 'telemetry_fuel_done'] as $col) {
			$row[$col] = $twin[$col];
		}
		// The flag race control showed over the lap, not the one the editor's flag buttons were on.
		if ((int) $twin['telemetry_flag'] === 1 && ($row['flag'] ?? null) !== 'P') {
			$row['flag'] = $twin['flag'];
			$row['telemetry_flag'] = 1;
		}
		$absorbed[] = $twin['id'];
		return $row;
	}
}
