<?php
declare(strict_types=1);

namespace RaceWorks;

// The sessions resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'track_sessions',
	'label' => 'session',
	'perm' => 'garage.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'zone' => $eventZone,
	'fields' => fn (?array $row, ?array $parent) => [
		'asset_id' => ['label' => 'Car', 'type' => 'select', 'required' => true, 'options' => Lookup::eventAssets($parent['id']),
			'help' => 'Cars entered in this event'],
		'kind' => ['label' => 'Type', 'type' => 'select', 'options' => ['test' => 'Test', 'practice' => 'Practice', 'qualifying' => 'Qualifying', 'race' => 'Race', 'warmup' => 'Warm-up', 'other' => 'Other']],
		'name' => ['label' => 'Name', 'max' => 80, 'placeholder' => 'Race 1'],
		'starts_at' => ['label' => 'Started', 'type' => 'datetime', 'required' => true, 'help' => 'Track local time'],
		'layout_id' => ['label' => 'Layout', 'type' => 'select', 'required' => true, 'options' => Lookup::layouts($parent['track_id'] ?? null)],
		'setup_id' => ['label' => 'Setup used', 'type' => 'select', 'blank' => '—', 'options' => Lookup::eventSetups($parent['id']),
			'help' => 'Links this session to a setup version'],
		'laps' => ['label' => 'Laps', 'type' => 'int', 'required' => true],
		'distance_km_override' => ['label' => 'Distance override', 'type' => 'distance',
			'distance_unit' => self::sessionUnit($row, $parent),
			'help' => 'Leave blank to use laps × layout length. In the car\'s odometer unit' . (self::sessionUnit($row, $parent) ? '' : ' (cars here differ, so the team\'s unit)') . '.'],
	] + self::sessionOdometerFields($row, $parent) + [
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
	],
	// Odometer start / end become readings for the car (in its odometer unit).
	'after_save' => function (string $id, array $data, ?array $row, ?array $parent, array $extra): void {
		$session = scope()->find('track_sessions', $id);
		$asset = $session ? scope()->find('assets', $session['asset_id']) : null;
		if (!$asset) {
			return;
		}
		$unit = \RaceWorks\Odometer::unit($asset);
		$t = strtotime($session['starts_at'] . ' UTC');
		// A run sheet's session shares the run sheet's readings (one pair, editable in
		// either place), at the same times the fuel plan uses: just before the start,
		// and at the planned finish (start + session length).
		$plan = scope()->one('SELECT id, race_length_ms FROM strategy_plans WHERE team_id = :team_id AND session_id = :id LIMIT 1', ['id' => $id]);
		$planId = $plan['id'] ?? null;
		$endOffset = $plan ? max(1, intdiv((int) $plan['race_length_ms'], 1000)) : 1;
		foreach (['start' => -1, 'end' => $endOffset] as $which => $offset) {
			$v = $extra['odo_' . $which] ?? null;
			$km = is_numeric($v) ? (float) \RaceWorks\Core\Units::toKm((float) $v, $unit) : null;
			$key = $planId ? ['plan_id' => $planId, 'which' => $which] : ['session_id' => $id, 'which' => $which];
			$warn = \RaceWorks\Odometer::save(scope(), $asset['id'], gmdate('Y-m-d H:i:s', $t + $offset), $km, $key, $planId ? 'run_sheet' : 'session',
				null, $km === null ? null : [(float) $v, $unit]);
			if ($warn) {
				flash($warn, 'warn');
			}
		}
	},
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		if (!empty($data['setup_id'])) {
			$setupAsset = scope()->value('SELECT asset_id FROM setups WHERE id = :id AND team_id = :team_id', ['id' => $data['setup_id']]);
			if ($setupAsset !== ($data['asset_id'] ?? null)) {
				$errors['setup_id'] = 'That setup belongs to a different car.';
			}
		}
		return $data;
	},
	'defaults' => function (?array $parent, $request) {
		$assets = Lookup::eventAssets($parent['id']);
		return [
			'asset_id' => $request->query('asset_id') ?? array_key_first($assets),
			'layout_id' => $parent['layout_id'],
			'kind' => 'practice',
			'starts_at' => gmdate('Y-m-d H:i:s'),
			'laps' => 0,
		];
	},
	'trail' => $eventTrail('sessions', 'Sessions'),
];
