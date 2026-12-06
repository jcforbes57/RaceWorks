<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Fuel used, measured by weighing jugs before and after a stop.
 *
 *     fuel in the jug before = (before weight − dry weight) ÷ density
 *     fuel used              = (before weight − after weight) ÷ density
 *
 * The dry weight only matters for "how full was the jug"; the fuel that went
 * into the car comes from the weight the jug lost, so a jug with an unknown
 * dry weight still counts. Weights are kg and density kg/L inside here.
 *
 * Rules that replace the spreadsheet's "every jug needs a before AND after":
 *   - no before weight          → jug wasn't staged for this stop, ignored
 *   - before but no after       → flagged and left out of the total until
 *                                 weighed (an unused jug: tap "Unused")
 *   - after heavier than before → flagged as a likely typo, left out
 */
final class FuelJugs {
	/** Weighing noise allowed before "after is heavier" is flagged (about 0.05 lb). */
	private const TOLERANCE_KG = 0.025;

	/**
	 * @param array  $jugs     fuel_jugs rows
	 * @param array  $weights  [jug_id => ['before_kg' => ?, 'after_kg' => ?]]
	 * @param float  $density  kg per litre
	 */
	public static function stop(array $jugs, array $weights, float $density): array {
		$rows = [];
		$usedL = 0.0;
		$beforeKg = 0.0;
		$afterKg = 0.0;
		$fills = [];
		$problems = [];
		$weighed = 0;
		foreach ($jugs as $jug) {
			$w = $weights[$jug['id']] ?? [];
			$before = isset($w['before_kg']) ? (float) $w['before_kg'] : null;
			$after = isset($w['after_kg']) ? (float) $w['after_kg'] : null;
			$empty = $jug['empty_kg'] !== null ? (float) $jug['empty_kg'] : null;
			$row = [
				'jug' => $jug,
				'before_kg' => $before,
				'after_kg' => $after,
				'fuel_before_l' => ($before !== null && $empty !== null) ? max($before - $empty, 0) / $density : null,
				'used_l' => null,
				'state' => 'unweighed',
			];
			if ($before !== null) {
				$weighed++;
				if ($empty !== null && $before < $empty - self::TOLERANCE_KG) {
					$problems[] = "Jug {$jug['label']}: before weight is less than its dry weight.";
				}
				if ($row['fuel_before_l'] !== null) {
					$fills[] = $row['fuel_before_l'];
				}
				if ($after === null) {
					$row['state'] = 'missing_after';
					$problems[] = "Jug {$jug['label']}: weighed before but not after (tap Unused if it wasn't poured).";
				} elseif ($after > $before + self::TOLERANCE_KG) {
					$row['state'] = 'heavier';
					$problems[] = "Jug {$jug['label']}: after is heavier than before. Check the numbers.";
				} else {
					$row['used_l'] = max($before - $after, 0) / $density;
					$row['state'] = $row['used_l'] < 0.05 ? 'unused' : 'ok';
					$usedL += $row['used_l'];
					$beforeKg += $before;
					$afterKg += $after;
				}
			}
			$rows[] = $row;
		}
		return [
			'rows' => $rows,
			'used_l' => $usedL,
			'before_kg' => $beforeKg,
			'after_kg' => $afterKg,
			'weighed' => $weighed,
			// Usable for the strategy sheet once at least one jug is weighed and
			// none are waiting for an after weight.
			'complete' => $weighed > 0 && !array_filter($rows, fn ($r) => in_array($r['state'], ['missing_after', 'heavier'], true)),
			'problems' => $problems,
			'avg_fill_l' => $fills ? array_sum($fills) / count($fills) : null,
		];
	}

	/** Active jugs, in the order they're laid out. */
	public static function jugs(Scope $s): array {
		return $s->all('SELECT * FROM fuel_jugs WHERE team_id = :team_id AND is_active = 1 ORDER BY sort_order, label + 0, label');
	}

	/**
	 * One jug-weights stop per pit lap on the run sheet: when the sheet has
	 * more pit laps than the plan has stops, add the missing ones (empty,
	 * numbered on from the last), so nobody has to tap New stop. Stop N goes
	 * with the Nth pit lap, as everywhere else on the page.
	 *
	 * Only ever adds: a stop weighed ahead of the car coming in (New stop
	 * tapped early) is already there and counts, and a stop whose pit lap is
	 * later un-ticked keeps whatever weights it has. Nothing happens for a
	 * team with no jugs. Returns how many stops were added.
	 */
	public static function ensureStops(Scope $s, string $planId): int {
		if (!$s->value('SELECT 1 FROM fuel_jugs WHERE team_id = :team_id AND is_active = 1 LIMIT 1')) {
			return 0;
		}
		$pits = (int) $s->value('SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL AND is_pit = 1', ['plan' => $planId]);
		$have = (int) $s->value('SELECT COALESCE(MAX(stop_no), 0) FROM fuel_stops WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $planId]);
		$added = 0;
		for ($no = $have + 1; $no <= $pits; $no++) {
			try {
				$s->insert('fuel_stops', ['plan_id' => $planId, 'stop_no' => $no]);
				$added++;
			} catch (\PDOException $e) {
				// Telemetry and a lap save adding the same stop at once: the
				// unique (plan_id, stop_no) key lets one win; the stop exists.
				if ($e->getCode() !== '23000') {
					throw $e;
				}
			}
		}
		return $added;
	}

	/**
	 * Every fuel stop of a plan with its totals, oldest first.
	 * @return array<int, array> stop rows plus 'calc' (see stop())
	 */
	public static function forPlan(Scope $s, string $planId, float $density): array {
		$stops = $s->all('SELECT * FROM fuel_stops WHERE team_id = :team_id AND plan_id = :plan ORDER BY stop_no', ['plan' => $planId]);
		if (!$stops) {
			return [];
		}
		$weights = [];
		foreach ($s->all(
			'SELECT w.* FROM fuel_stop_jugs w JOIN fuel_stops fs ON fs.id = w.stop_id
			 WHERE w.team_id = :team_id AND fs.plan_id = :plan',
			['plan' => $planId],
		) as $w) {
			$weights[$w['stop_id']][$w['jug_id']] = $w;
		}
		// Jugs that were weighed at a stop stay on it even if retired since.
		$jugs = self::jugs($s);
		$known = array_column($jugs, null, 'id');
		foreach ($weights as $byJug) {
			foreach (array_keys($byJug) as $jugId) {
				if (!isset($known[$jugId]) && ($jug = $s->find('fuel_jugs', $jugId)) !== null) {
					$known[$jugId] = $jug;
					$jugs[] = $jug;
				}
			}
		}
		foreach ($stops as &$stop) {
			$stop['calc'] = self::stop($jugs, $weights[$stop['id']] ?? [], $density);
		}
		return $stops;
	}

	/**
	 * What the strategy sheet needs: [{stop_no, litres, complete}] plus the
	 * average fuel per jug measured at the latest weighed stop.
	 */
	public static function forStrategy(Scope $s, string $planId, float $density): array {
		$out = [];
		$avgFill = null;
		foreach (self::forPlan($s, $planId, $density) as $stop) {
			$out[] = [
				'stop_no' => (int) $stop['stop_no'],
				'litres' => $stop['calc']['complete'] ? round($stop['calc']['used_l'], 3) : null,
				'complete' => $stop['calc']['complete'],
			];
			$avgFill = $stop['calc']['avg_fill_l'] ?? $avgFill;
		}
		return ['stops' => $out, 'avg_fill_l' => $avgFill];
	}
}
