<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Uuid;
use RaceWorks\Telemetry\Fill;
use RaceWorks\Telemetry\LapRows;

/** A run sheet's lap log: storing the laps a browser sends, merging saves that meet, and reading the laps back. */
final class LapLog {
	private const FLAGS = ['P', 'G', 'Y', 'GY', 'YG', 'R', 'B'];

	/** The lap fields people edit, compared one by one when two saves meet (Concurrency). */
	private const LAP_FIELDS = ['flag', 'driver_person_id', 'lap_ms', 'is_pit', 'full_tank', 'fuel_save', 'excluded',
		'fuel_in_car_l', 'fuel_added_l', 'seconds_plugged', 'dash_fuel_used_l', 'notes', 'deleted'];
	private const LAP_LABELS = ['flag' => 'Flag', 'driver_person_id' => 'Driver', 'lap_ms' => 'Lap time', 'is_pit' => 'Pit stop',
		'full_tank' => 'Filled to full', 'fuel_save' => 'Fuel save', 'excluded' => 'Left out of averages', 'fuel_in_car_l' => 'Fuel in car',
		'fuel_added_l' => 'Fuel added', 'seconds_plugged' => 'Seconds plugged', 'dash_fuel_used_l' => 'Used dash', 'notes' => 'Notes',
		'deleted' => 'Deleted', 'stop_data' => 'Stop'];

	/**
	 * Store one saveLaps batch inside the plan's transaction: lock the plan,
	 * write each lap, then settle drivers (LapDriver) and reconcile.
	 *
	 * A lap sent with base (the row as that browser last had it; {} for a
	 * lap it created) is merged field by field with the stored row, and a
	 * clash leaves the lap unwritten with a conflict in $conflicts. A new lap on a lap number another
	 * person's row already has is the same lap: merged into that row against
	 * an empty base ($mergedInto: mine => theirs).
	 *
	 * @param array<string, int> $people
	 */
	public function storeLaps(Scope $s, array $plan, array $incoming, array $people, array &$saved, array &$rejected, array &$absorbed, array &$conflicts = [], array &$mergedInto = []): void {
		$created = [];
		$driverSet = [];
		// Lock the plan row first: telemetry filling this sheet takes the
		// same lock, so a lap save and a fill never interleave.
		$s->one('SELECT id FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['id']]);
		foreach ($incoming as $lap) {
			$row = is_array($lap) ? $this->cleanLap($lap, $people) : null;
			if ($row === null) {
				$rejected[] = is_array($lap) ? ($lap['id'] ?? null) : null;
				continue;
			}
			$existing = $s->find('strategy_laps', $row['id']);
			if ($existing !== null && $existing['plan_id'] !== $plan['id']) {
				$rejected[] = $row['id'];
				continue;
			}
			if ($existing !== null) {
				// A lap sent with the copy it started from is always merged: with nothing changed since, the merge
				// is "apply what I changed", and a field this person left alone never overwrites a newer one. A lap
				// with no base (a page from before this protocol) is written whole.
				$base = Concurrency::base($lap);
				if ($base !== null) {
					$merged = $this->mergeLap($row, $existing, $this->lapView($base, true), $plan, $conflicts);
					if ($merged === null) {
						$conflicts[array_key_last($conflicts)]['sent_id'] = $row['id'];
						continue;
					}
					$row = $merged;
				}
				$this->updateLap($s, $plan, $row, $existing, $lap, $driverSet);
			} else {
				$row = LapRows::absorbTwin($s, $plan['id'], $row, $absorbed);
				$twin = $row['deleted_at'] === null ? $s->one(
					'SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND seq = :seq AND deleted_at IS NULL AND id <> :id ORDER BY created_at LIMIT 1',
					['plan' => $plan['id'], 'seq' => $row['seq'], 'id' => $row['id']],
				) : null;
				if ($twin !== null) {
					// Someone else's row for this lap: the same lap, typed twice.
					$merged = $this->mergeLap(['id' => $twin['id'], 'seq' => (int) $twin['seq']] + $row, $twin, $this->lapView(null), $plan, $conflicts, 'insert');
					if ($merged === null) {
						// The lap this browser sent, so it knows which of its laps waits for an answer.
						$conflicts[array_key_last($conflicts)]['sent_id'] = $row['id'];
						continue;
					}
					$this->updateLap($s, $plan, $merged, $twin, [], $driverSet);
					$mergedInto[$row['id']] = $twin['id'];
					$saved[] = $twin['id'];
					continue;
				}
				if (!array_key_exists('dash_fuel_source', $row)) {
					$row = LapRows::dashSource($row, null, LapRows::DASH_TYPED);
				}
				if (!array_key_exists('lap_source', $row)) {
					$row['lap_source'] = $row['lap_ms'] === null ? null : Timing::MANUAL;
				}
				if ((int) $row['is_pit'] === 1 && (int) $row['driver_carried'] === 1) {
					$row['driver_person_id'] = null;
					$row['driver_carried'] = 0;
				}
				PlannedNotes::insertLap($s, $row + ['plan_id' => $plan['id'], 'created_by' => Auth::userId()]
					+ Concurrency::stamp([], Concurrency::changedPaths($this->lapView(null), $this->lapView($row))));
				$created[$row['id']] = $row;
				if ($row['driver_person_id'] !== null) {
					$driverSet[$row['id']] = null;
				}
			}
			$saved[] = $row['id'];
		}
		// New rows sent with no driver take the previous row's (in seq order, so a
		// batch carries it down); then each driver the crew set fills the blanks after it.
		uasort($created, fn ($x, $y) => $x['seq'] <=> $y['seq']);
		foreach ($created as $c) {
			if ($c['driver_person_id'] === null) {
				$d = LapDriver::forNewRow($s, $plan['id'], (int) $c['seq'], !empty($c['is_pit']));
				if ($d !== null) {
					$s->update('strategy_laps', $c['id'], ['driver_person_id' => $d, 'driver_carried' => 1], false);
				}
			}
		}
		foreach ($driverSet as $rid => $was) {
			LapDriver::cascade($s, $plan['id'], $rid, $was);
		}
		LapRows::reconcile($s, $plan['id']);
		\RaceWorks\Plans::touch($s, $plan['id']);
	}

	/** Write a person's save over a stored lap: telemetry's values kept where it owns them (keepFilled), the pit tick's driver rules. */
	private function updateLap(Scope $s, array $plan, array $row, array $existing, array $lap, array &$driverSet): void {
		if ($row['driver_person_id'] !== null && $row['driver_person_id'] !== $existing['driver_person_id']) {
			$driverSet[$row['id']] = $existing['driver_person_id'];
		}
		if ($row['driver_person_id'] === $existing['driver_person_id']) {
			unset($row['driver_carried']);
		}
		$kept = LapRows::dashSource(LapRows::keepFilled($row, $existing, Auth::userId(),
			isset($lap['is_pit_seen']) && $lap['is_pit_seen'] !== null ? (int) (bool) $lap['is_pit_seen'] : null,
			isset($lap['flag_seen']) && in_array($lap['flag_seen'], self::FLAGS, true) ? $lap['flag_seen'] : null,
			isset($lap['dash_seen']) && is_numeric($lap['dash_seen']) ? (float) $lap['dash_seen'] : null), $existing, LapRows::DASH_TYPED);
		if (!empty($kept['_dash_restored'])) {
			$kept['dash_fuel_source'] = LapRows::DASH_TELEMETRY;   // a cleared typed reading: telemetry's is back
		}
		unset($kept['_dash_restored']);
		$changed = Concurrency::changedPaths($this->lapView($existing), $this->lapView(array_merge($existing, $kept)));
		$s->update('strategy_laps', $row['id'], array_diff_key($kept, ['id' => 1]) + Concurrency::stamp($existing, $changed), false);
		if ((int) $existing['is_pit'] === 0 && (int) ($s->find('strategy_laps', $row['id'])['is_pit'] ?? 0) === 1) {
			LapDriver::pitTicked($s, $row['id']);
		} elseif ((int) $existing['is_pit'] === 1 && empty($row['is_pit'])) {
			LapDriver::pitUnticked($s, $row['id']);
		}
	}

	/**
	 * A lap as the merge compares it: the editable fields, a driver only when typed (a carried copy counts as
	 * none), deleted as 0/1, and the stop's data leaf by leaf (stop_data.readings.FL.kpa). $raw: a browser's
	 * copy, whose stop data is cleaned first so it rounds like the stored one. Null: a lap nobody has typed.
	 */
	private function lapView(?array $r, bool $raw = false): array {
		$v = ['flag' => null, 'driver_person_id' => null, 'lap_ms' => null, 'is_pit' => 0, 'full_tank' => 0, 'fuel_save' => 0, 'excluded' => 0,
			'fuel_in_car_l' => null, 'fuel_added_l' => null, 'seconds_plugged' => null, 'dash_fuel_used_l' => null, 'notes' => null, 'deleted' => 0];
		if ($r === null) {
			return $v;
		}
		foreach (self::LAP_FIELDS as $f) {
			if (array_key_exists($f, $r) && $f !== 'deleted' && $f !== 'driver_person_id') {
				$v[$f] = in_array($f, ['is_pit', 'full_tank', 'fuel_save', 'excluded'], true) ? (int) (bool) $r[$f] : $r[$f];
			}
		}
		$v['driver_person_id'] = !empty($r['driver_carried']) || !empty($r['driver_prefilled']) ? null : ($r['driver_person_id'] ?? null);
		$v['deleted'] = !empty($r['deleted']) || !empty($r['deleted_at']) ? 1 : 0;
		$stop = $r['stop_data'] ?? null;
		if ($raw) {
			$stop = $this->cleanStop($stop);
		}
		$stop = is_string($stop) ? json_decode($stop, true) : $stop;
		return $v + Concurrency::flatten(is_array($stop) ? $stop : [], 'stop_data');
	}

	/**
	 * Merge a person's lap ($row, cleaned) with the stored one against their base. Returns the row to write
	 * (their unchanged fields replaced by what is stored now), or null after adding a conflict.
	 */
	private function mergeLap(array $row, array $existing, array $base, array $plan, array &$conflicts, string $kind = 'edit'): ?array {
		$current = $this->lapView($existing);
		$mine = $this->lapView($row);
		// Notes telemetry changed since the copy (a refuel, a stop waiting) are not someone's change: mine is
		// merged over them, keeping them.
		$notes = PlannedNotes::overAuto($base['notes'] ?? null, $current['notes'], $mine['notes'], [Fill::class, 'isAutoNote']);
		if ($notes !== null) {
			[$base['notes'], $mine['notes']] = $notes;
			$row['notes'] = $notes[1];
		}
		$keys = array_values(array_unique(array_merge(array_keys($base), array_keys($current), array_keys($mine))));
		// A stop reading missing from the base was blank there.
		$base += array_fill_keys($keys, null);
		// Fields telemetry or timing filled are settled by keepFilled, as for one person.
		$skip = [];
		if (!in_array($existing['lap_source'] ?? null, [null, Timing::MANUAL], true)) {
			$skip[] = 'lap_ms';
		}
		if ((int) ($existing['telemetry_flag'] ?? 0) === 1) {
			$skip[] = 'flag';
		}
		if ((int) ($existing['telemetry_pit'] ?? 0) === 1 && (int) ($existing['telemetry_pit_crew'] ?? 0) === 0) {
			array_push($skip, 'is_pit', 'full_tank');
		}
		if (($existing['dash_fuel_source'] ?? null) === LapRows::DASH_TELEMETRY) {
			$skip[] = 'dash_fuel_used_l';
		}
		$compare = array_values(array_diff($keys, $skip, ['deleted']));
		$fields = [];
		$conflictKind = $kind;
		if ($mine['deleted'] === 1 && $base['deleted'] === 0) {
			$fields = $current['deleted'] === 1 ? [] : Concurrency::theirChanges($current, $base, $compare);
			$conflictKind = 'delete_mine';
		} elseif ($current['deleted'] === 1 && $base['deleted'] === 0) {
			$fields = [['path' => 'deleted', 'base' => 0, 'mine' => 0, 'theirs' => 1]];
			$conflictKind = 'deleted_theirs';
		}
		$m = Concurrency::merge($current, $base, $mine, $compare, $skip);
		if (!$fields && $m['conflicts']) {
			$fields = $m['conflicts'];
			$conflictKind = $kind;
		}
		if ($fields) {
			$now = array_values(array_filter($this->laps($plan['id'], true), fn ($l) => $l['id'] === $existing['id']));
			$conflicts[] = Concurrency::conflict(['type' => 'lap', 'id' => $existing['id'], 'label' => $this->lapLabel($existing)],
				$conflictKind, $fields, self::LAP_LABELS, $existing, $now[0] ?? null);
			return null;
		}
		foreach (self::LAP_FIELDS as $f) {
			if ($f === 'deleted' || in_array($f, $m['changed'], true)) {
				continue;
			}
			$row[$f] = $existing[$f];
			if ($f === 'driver_person_id') {
				$row['driver_carried'] = (int) $existing['driver_carried'];
			}
		}
		if (!in_array('deleted', $m['changed'], true) && $mine['deleted'] === $base['deleted']) {
			$row['deleted_at'] = $existing['deleted_at'];
		}
		$stopPaths = array_filter($m['changed'], fn ($k) => str_starts_with($k, 'stop_data.'));
		if (!$stopPaths) {
			$row['stop_data'] = $existing['stop_data'];
		} else {
			$flat = array_filter($current, fn ($k) => str_starts_with($k, 'stop_data.'), ARRAY_FILTER_USE_KEY);
			foreach ($stopPaths as $k) {
				$flat[$k] = $m['merged'][$k];
			}
			$doc = Concurrency::unflatten($flat)['stop_data'] ?? [];
			$row['stop_data'] = $doc ? json_encode($doc, JSON_UNESCAPED_UNICODE) : null;
		}
		return $row;
	}

	/** "Lap 12", "P2" for a pace row, as the sheet numbers them (pace rows don't count as laps). */
	private function lapLabel(array $lap): string {
		$plan = $lap['plan_id'];
		$pace = $lap['flag'] === 'P';
		$n = (int) scope()->value(
			"SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL AND seq <= :seq AND (flag = 'P') = :pace",
			['p' => $plan, 'seq' => (int) $lap['seq'], 'pace' => $pace ? 1 : 0],
		);
		return ($pace ? 'P' : 'Lap ') . max(1, $n);
	}

	/** The sheet's laps as the browser takes them; $withDeleted: deleted rows too (marked deleted: 1), for a conflict's current row. */
	public function laps(string $planId, bool $withDeleted = false): array {
		$rows = scope()->all(
			'SELECT id, seq, edit_rev, deleted_at IS NOT NULL AS deleted, flag, driver_person_id, lap_ms, is_pit, full_tank, fuel_save, excluded, fuel_in_car_l, fuel_added_l, seconds_plugged, dash_fuel_used_l, dash_fuel_source, stop_data, notes, entered_ms,
				telemetry_fuel_used_l, telemetry_fuel_before_l, telemetry_fuel_after_l, telemetry_fuel_done, telemetry_lap_id, telemetry_placeholder, telemetry_flag, timing_lap_id, lap_source, stop_offset_ms, stop_ms, driver_carried,
				(created_by IS NULL AND (telemetry_lap_id IS NOT NULL OR timing_lap_id IS NOT NULL OR telemetry_placeholder = 1)) AS telemetry_unclaimed,
				(SELECT dr.used_l FROM telemetry_pit_stops ps JOIN telemetry_dash_resets dr ON dr.team_id = ps.team_id AND dr.asset_id = ps.asset_id AND dr.pit_start_at = ps.start_at
				 WHERE ps.team_id = strategy_laps.team_id AND ps.strategy_lap_id = strategy_laps.id ORDER BY dr.at DESC LIMIT 1) AS telemetry_dash_reset_l
			 FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan' . ($withDeleted ? '' : ' AND deleted_at IS NULL') . ' ORDER BY seq',
			['plan' => $planId],
		);
		foreach ($rows as &$row) {
			$row['edit_rev'] = (int) $row['edit_rev'];
			$row['deleted'] = (int) $row['deleted'];
			$row['stop_data'] = $row['stop_data'] ? json_decode($row['stop_data'], true) : null;
			$row['entered_ms'] = $row['entered_ms'] === null ? null : (int) $row['entered_ms'];
			$row['stop_offset_ms'] = $row['stop_offset_ms'] === null ? null : (int) $row['stop_offset_ms'];
			$row['stop_ms'] = $row['stop_ms'] === null ? null : (int) $row['stop_ms'];
			$row['telemetry_unclaimed'] = (int) $row['telemetry_unclaimed'];
			$row['telemetry_placeholder'] = (int) $row['telemetry_placeholder'];
			$row['telemetry_flag'] = (int) $row['telemetry_flag'];
			$row['driver_carried'] = (int) $row['driver_carried'];
		}
		return $rows;
	}

	/** Validate one lap from the browser; null if it can't be trusted. */
	private function cleanLap(array $lap, array $people): ?array {
		if (!Uuid::valid($lap['id'] ?? null)) {
			return null;
		}
		$seq = filter_var($lap['seq'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 100000]]);
		$flag = (string) ($lap['flag'] ?? 'G');
		if ($seq === false || !in_array($flag, self::FLAGS, true)) {
			return null;
		}
		$driver = $lap['driver_person_id'] ?? null;
		if ($driver !== null && $driver !== '' && !isset($people[$driver])) {
			return null;
		}
		$number = function (string $key, float $max) use ($lap): ?float {
			$v = $lap[$key] ?? null;
			if ($v === null || $v === '') {
				return null;
			}
			return is_numeric($v) && (float) $v >= 0 && (float) $v <= $max ? round((float) $v, 2) : null;
		};
		$lapMs = $lap['lap_ms'] ?? null;
		$lapMs = ($lapMs === null || $lapMs === '') ? null : filter_var($lapMs, FILTER_VALIDATE_INT, ['options' => ['min_range' => 0, 'max_range' => 86_400_000]]);
		return [
			'id' => $lap['id'],
			'seq' => $seq,
			'flag' => $flag,
			'driver_person_id' => ($driver === '' ? null : $driver),
			// The form filled the driver in itself (copied from the row before): a carried copy.
			'driver_carried' => $driver !== null && $driver !== '' && !empty($lap['driver_prefilled']) ? 1 : 0,
			'lap_ms' => $lapMs === false ? null : $lapMs,
			'is_pit' => empty($lap['is_pit']) ? 0 : 1,
			'full_tank' => empty($lap['is_pit']) || empty($lap['full_tank']) ? 0 : 1,
			'fuel_save' => empty($lap['fuel_save']) ? 0 : 1,
			'excluded' => empty($lap['excluded']) ? 0 : 1,
			// Browser time the lap was typed (already on the server's clock, see strategy.js).
			'entered_ms' => is_numeric($lap['entered_ms'] ?? null) && (int) $lap['entered_ms'] > 1_500_000_000_000 ? (int) $lap['entered_ms'] : null,
			'fuel_in_car_l' => $number('fuel_in_car_l', 500),
			'fuel_added_l' => $number('fuel_added_l', 500),
			'seconds_plugged' => $number('seconds_plugged', 3600),
			'dash_fuel_used_l' => $number('dash_fuel_used_l', 500),
			'stop_data' => empty($lap['is_pit']) ? null : $this->cleanStop($lap['stop_data'] ?? null),
			'notes' => mb_substr(trim((string) ($lap['notes'] ?? '')), 0, PlannedNotes::MAX) ?: null,
			'deleted_at' => empty($lap['deleted']) ? null : Time::nowUtc(),
		];
	}

	/**
	 * What was done at a stop, as sent by the sheet: tires fitted, tire
	 * readings, setup changes. Anything unknown or out of range is dropped.
	 * Readings arrive already converted to kPa and °C.
	 */
	private function cleanStop(mixed $stop): ?string {
		if (!is_array($stop)) {
			return null;
		}
		$out = [];
		$tires = RunSheetTires::clean(scope(), $stop['tire_set_id'] ?? null, $stop['tires'] ?? null);
		if ($tires) {
			$out['tire_set_id'] = $tires['set_id'];
			$out['tires'] = $tires['tires'];
		}
		$positions = RunSheetTires::positions(scope());
		$ranges = ['kpa' => [0, 1000], 'in_c' => [-50, 300], 'mid_c' => [-50, 300], 'out_c' => [-50, 300]];
		foreach ((array) ($stop['readings'] ?? []) as $pos => $reading) {
			$pos = strtoupper((string) $pos);
			if (!in_array($pos, $positions, true) || !is_array($reading)) {
				continue;
			}
			foreach ($ranges as $key => [$min, $max]) {
				$v = $reading[$key] ?? null;
				if (is_numeric($v) && (float) $v >= $min && (float) $v <= $max) {
					$out['readings'][$pos][$key] = round((float) $v, 2);
				}
			}
		}
		$setup = trim(mb_substr((string) ($stop['setup'] ?? ''), 0, 2000));
		if ($setup !== '') {
			$out['setup'] = $setup;
		}
		return $out ? json_encode($out, JSON_UNESCAPED_UNICODE) : null;
	}
}
