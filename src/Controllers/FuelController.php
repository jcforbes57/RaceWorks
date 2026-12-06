<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Units;
use RaceWorks\FuelJugs;

/**
 * Jug weights for a strategy plan: /strategy/{id}/fuel.
 *
 * Replaces the "Pit stop gas jug weights" sheet. Crew weigh each jug before
 * and after a stop; the page works out the litres that went in, and the
 * strategy sheet applies stop 1 to the first pit lap, stop 2 to the second,
 * and so on, so nobody copies the green number across by hand.
 *
 * Anyone with garage.edit can enter weights. They don't need control of the
 * lap log, so the fueler can weigh while the engineer keeps typing laps.
 */
final class FuelController {
	public function index(Request $request, string $planId): string {
		[$plan, $event] = $this->load($planId);
		$density = fuel_density($event);
		// Catch up a sheet whose pit laps came in before this existed.
		FuelJugs::ensureStops(scope(), $planId);
		$stops = FuelJugs::forPlan(scope(), $planId, $density);
		return view('strategy/fuel', [
			'title' => 'Jug weights · ' . $plan['name'],
			'nav' => 'events',
			'plan' => $plan,
			'event' => $event,
			'stops' => array_reverse($stops),
			'jugs' => FuelJugs::jugs(scope()),
			'density' => $density,
			'pitLaps' => $this->pitLaps($planId),
			'wu' => weight_unit(),
			'vu' => Units::jugVolumeUnit(weight_unit()),
		]);
	}

	public function addStop(Request $request, string $planId): Response {
		[$plan] = $this->load($planId);
		$next = (int) scope()->value('SELECT COALESCE(MAX(stop_no), 0) FROM fuel_stops WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $planId]) + 1;
		$id = scope()->insert('fuel_stops', ['plan_id' => $planId, 'stop_no' => $next]);
		return redirect('/strategy/' . $planId . '/fuel#stop-' . $id);
	}

	/** Save one stop's weights: w[jug_id][before|after], in the team's weight unit. */
	public function save(Request $request, string $planId, string $stopId): Response {
		[$plan] = $this->load($planId);
		$moved = null;
		$stop = $this->stopForSave($request, $planId, $stopId, $moved);
		$stopId = $stop['id'];
		$unit = weight_unit();
		$existing = array_column(
			scope()->all('SELECT * FROM fuel_stop_jugs WHERE team_id = :team_id AND stop_id = :stop', ['stop' => $stopId]),
			null,
			'jug_id',
		);
		$bad = [];
		$changed = 0;
		scope()->transaction(function ($s) use ($request, $stopId, $unit, $existing, &$bad, &$changed) {
			foreach ((array) $request->post('w', []) as $jugId => $pair) {
				$jug = $s->find('fuel_jugs', (string) $jugId);
				if ($jug === null || !is_array($pair)) {
					continue;
				}
				$values = [];
				foreach (['before', 'after'] as $k) {
					$raw = str_replace(',', '.', trim((string) ($pair[$k] ?? '')));
					if ($raw === '') {
						$values[$k . '_kg'] = null;
					} elseif (is_numeric($raw) && (float) $raw >= 0 && (float) $raw < 1000) {
						$values[$k . '_kg'] = round((float) Units::toKg((float) $raw, $unit), 5);
					} else {
						$bad[] = $jug['label'];
						continue 2;
					}
				}
				$row = $existing[$jug['id']] ?? null;
				if ($values['before_kg'] === null && $values['after_kg'] === null) {
					if ($row !== null) {
						$s->delete('fuel_stop_jugs', $row['id']);
						$changed++;
					}
					continue;
				}
				if ($row === null) {
					$s->insert('fuel_stop_jugs', $values + ['stop_id' => $stopId, 'jug_id' => $jug['id']], false);
					$changed++;
				} elseif ((string) $row['before_kg'] !== (string) $values['before_kg'] || (string) $row['after_kg'] !== (string) $values['after_kg']) {
					$s->update('fuel_stop_jugs', $row['id'], $values, false);
					$changed++;
				}
			}
			// Tell open strategy sheets to pick up the new fuel numbers.
			$s->execute('UPDATE strategy_plans SET revision = revision + 1 WHERE id = (SELECT plan_id FROM fuel_stops WHERE id = :stop) AND team_id = :team_id', ['stop' => $stopId]);
		});
		if ($changed) {
			scope()->audit('fuel_stops', $stopId, 'update', ['name' => 'jug weights for stop ' . $stop['stop_no']]);
		}
		$where = $moved !== null
			? 'Stop ' . ($moved ?: '') . ' was deleted on another device, so these weights were saved as a new stop ' . $stop['stop_no'] . '. Check it is the right stop. '
			: '';
		flash($where . ($bad ? 'Saved, except jug ' . implode(', ', array_unique($bad)) . ': weights must be numbers.' : 'Weights saved for stop ' . $stop['stop_no'] . '.'), $bad || $moved !== null ? 'warn' : 'ok');
		return redirect('/strategy/' . $planId . '/fuel#stop-' . $stopId);
	}

	/** Delete a stop and close the gap, so stop numbers keep matching pit laps. */
	public function deleteStop(Request $request, string $planId, string $stopId): Response {
		$this->load($planId);
		$stop = $this->stop($planId, $stopId);
		scope()->transaction(function ($s) use ($stop, $planId) {
			$s->delete('fuel_stops', $stop['id']);
			$s->execute(
				'UPDATE fuel_stops SET stop_no = stop_no - 1 WHERE team_id = :team_id AND plan_id = :plan AND stop_no > :no ORDER BY stop_no',
				['plan' => $planId, 'no' => $stop['stop_no']],
			);
			$s->execute('UPDATE strategy_plans SET revision = revision + 1 WHERE id = :plan AND team_id = :team_id', ['plan' => $planId]);
		});
		flash('Stop ' . $stop['stop_no'] . ' deleted. Later stops were renumbered.');
		return redirect('/strategy/' . $planId . '/fuel');
	}

	/**
	 * Race lap numbers of the pit laps in the log, in order: [29, 58]. Pit
	 * stop N's weights apply to the Nth of these.
	 */
	private function pitLaps(string $planId): array {
		$laps = scope()->all(
			'SELECT flag, is_pit FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL ORDER BY seq',
			['plan' => $planId],
		);
		$raceLap = 0;
		$pits = [];
		foreach ($laps as $lap) {
			if ($lap['flag'] !== 'P') {
				$raceLap++;
			}
			if ($lap['is_pit']) {
				$pits[] = $raceLap;
			}
		}
		return $pits;
	}

	/** @return array{0: array, 1: array} the plan and its event */
	private function load(string $planId): array {
		$plan = scope()->findOrFail('strategy_plans', $planId);
		return [$plan, scope()->findOrFail('events', $plan['event_id'])];
	}

	/**
	 * The stop a weights form was for. If it was deleted on another device
	 * after this page loaded (its id is gone), the weights are saved as a new
	 * stop at the end rather than lost to a "not found", and never merged into
	 * whichever stop took over its number (that would overwrite its readings).
	 * $moved says which stop the form named, for the message.
	 */
	private function stopForSave(Request $request, string $planId, string $stopId, ?int &$moved): array {
		$stop = scope()->find('fuel_stops', $stopId);
		if ($stop !== null && $stop['plan_id'] === $planId) {
			return $stop;
		}
		$moved = max(0, (int) $request->post('stop_no', 0));
		for ($try = 0; $try < 3; $try++) {
			$next = (int) scope()->value('SELECT COALESCE(MAX(stop_no), 0) FROM fuel_stops WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $planId]) + 1;
			try {
				return scope()->findOrFail('fuel_stops', scope()->insert('fuel_stops', ['plan_id' => $planId, 'stop_no' => $next]));
			} catch (\PDOException $e) {
				if ($e->getCode() !== '23000') {
					throw $e;
				}
			}
		}
		throw new HttpException(409, 'Another device is adding stops at the same moment. Save again.');
	}

	private function stop(string $planId, string $stopId): array {
		$stop = scope()->findOrFail('fuel_stops', $stopId);
		if ($stop['plan_id'] !== $planId) {
			throw new HttpException(404);
		}
		return $stop;
	}
}
