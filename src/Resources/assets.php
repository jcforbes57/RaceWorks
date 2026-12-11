<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Units;
use RaceWorks\Telemetry\Status;

// The assets resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'assets',
	'path' => 'garage',
	'label' => 'vehicle',
	'perm' => 'core.edit',
	'fields' => fn (?array $row) => [
		'kind' => ['label' => 'Type', 'type' => 'select', 'required' => true, 'options' => ['car' => 'Race car', 'truck' => 'Truck', 'trailer' => 'Trailer', 'other' => 'Other']],
		'nickname' => ['label' => 'Nickname', 'required' => true, 'max' => 60, 'help' => 'What the team calls it, e.g. 965'],
		'default_number' => ['label' => 'Usual race number', 'max' => 10],
		'year' => ['label' => 'Year', 'type' => 'int'],
		'make' => ['label' => 'Make', 'max' => 60],
		'model' => ['label' => 'Model', 'max' => 80],
		'color' => ['label' => 'Color', 'max' => 40],
		'vin' => ['label' => 'VIN / chassis #', 'max' => 40],
		'fuel_type' => ['label' => 'Fuel type', 'max' => 40],
		'tank_capacity_l' => ['label' => 'Usable fuel capacity', 'type' => 'fuel', 'decimals' => 1,
			'help' => 'Race cars: what the tank holds that the engine can use. New run sheets for this car start with it; changing it updates the car\'s run sheets still on the old value at events that haven\'t ended.'],
		'owner_person_id' => ['label' => 'Owner', 'type' => 'select', 'blank' => '—', 'options' => Lookup::people()],
		'owner_text' => ['label' => 'Owner (if not in People)', 'max' => 120],
		'preferred_mechanic_id' => ['label' => 'Preferred mechanic', 'type' => 'select', 'blank' => '—', 'options' => Lookup::people()],
		'preferred_engineer_id' => ['label' => 'Preferred engineer', 'type' => 'select', 'blank' => '—', 'options' => Lookup::people()],
		'odometer_unit' => ['label' => 'Odometer reads in', 'type' => 'select', 'blank' => 'Team setting (' . distance_unit() . ')', 'options' => ['km' => 'Kilometres', 'mi' => 'Miles'],
			'help' => 'What the dash reads in now: the default for new readings and how they show. Each reading keeps the unit it was typed in, so changing this after a dash swap leaves older readings right'],
		'base_km' => ['label' => 'Track distance before RaceWorks', 'type' => 'distance',
			// In the car's odometer unit, so a km car's starting distance is typed in km.
			'distance_unit' => $row['odometer_unit'] ?? null,
			'help' => 'Distance already on the car when you started tracking it here, in ' . ($row['odometer_unit'] ?? null ? "the car's odometer unit" : "the team's unit (set the car's odometer unit to change it)") . '. Once the car has odometer readings, they take over.'],
		'photo_url' => ['label' => 'Photo', 'type' => 'upload'],
		'podium_device' => ['label' => 'Podium device', 'max' => 64,
			'help' => 'The streaming key typed into the logger (or Podium\'s device id), not a Podium event link: those change every day. Live telemetry from it is matched to this car.'],
		'podium_fuel_used_channel' => ['label' => 'Telemetry: fuel used channel', 'max' => 40, 'suggest' => Status::channelNames($row['id'] ?? null),
			'help' => 'Optional. A channel counting fuel used since the last fill, e.g. calc_fuel_used_l from the data bridge. Fills "Dash used" on run sheets.'],
		'podium_fuel_used_unit' => ['label' => 'Fuel used channel is in', 'type' => 'select', 'options' => Units::FUEL],
		'podium_fuel_refuels_channel' => ['label' => 'Telemetry: refuel count channel', 'max' => 40, 'placeholder' => 'calc_fuel_refuels', 'suggest' => Status::channelNames($row['id'] ?? null),
			'help' => 'Counts refuels (blank = calc_fuel_refuels): a lap where it goes up is ticked as the stop.'],
		'podium_fuel_trusted_channel' => ['label' => 'Telemetry: fuel count trusted channel', 'max' => 40, 'placeholder' => 'calc_fuel_trusted', 'suggest' => Status::channelNames($row['id'] ?? null),
			'help' => '1 while the fuel used count can be trusted (blank = calc_fuel_trusted). Dash used is filled only for laps it stays 1.'],
		'live_slug' => ['label' => 'Live page name', 'max' => 40, 'placeholder' => '979',
			'help' => 'Public link name: /live/979. Letters, numbers and dashes; unique across every team using this RaceWorks. Works only while the car\'s public link is on (the car\'s page turns it on and off).'],
		'live_look' => ['label' => 'Stream overlay look', 'type' => 'select', 'options' => \RaceWorks\Live::LOOKS, 'blank' => 'Minimal HUD (default)',
			'help' => 'The look of the car\'s OBS overlay page: TV broadcast (B) or minimal HUD (C).'],
		'live_layout' => ['label' => 'Stream overlay layout', 'type' => 'textarea', 'wide' => true, 'placeholder' => '{"hud": {"pos": "bl", "scale": 0.8}}',
			'help' => 'Optional JSON that moves blocks from the look\'s defaults. B blocks: clock, tower, lower, map. C blocks: hud, flagTab. Each takes pos (tl, tr, bl, br, left-middle, right-middle, top-center, bottom-center), x and y (pixels from there), scale (0.3 to 2) and margin. Blank keeps the defaults. The overlay URL also takes ?hud.pos=bl&hud.scale=0.8 to try a change.'],
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
	] + ($row !== null ? ['is_active' => ['label' => 'Active', 'type' => 'checkbox', 'check_label' => 'Show in pick lists']] : []),
	'defaults' => fn () => ['kind' => 'car', 'base_km' => 0],
	'after_save' => function (string $id, array $data, ?array $row): void {
		if ($row !== null && (($data['live_look'] ?? null) !== $row['live_look'] || ($data['live_layout'] ?? null) !== $row['live_layout'])) {
			\RaceWorks\Stream::overlayChanged(scope(), $id);
		}
		if ($row !== null && array_key_exists('tank_capacity_l', $data)) {
			(new \RaceWorks\RunSheetDefaults(scope()))->carTankChanged($id,
				$row['tank_capacity_l'] === null ? null : (float) $row['tank_capacity_l'],
				$data['tank_capacity_l'] === null ? null : (float) $data['tank_capacity_l']);
		}
	},
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		$data['base_km'] ??= 0;
		if (($data['podium_device'] ?? null) !== null && scope()->value(
			'SELECT nickname FROM assets WHERE team_id = :team_id AND podium_device = :d AND id <> :id',
			['d' => $data['podium_device'], 'id' => $row['id'] ?? ''],
		) !== null) {
			$errors['podium_device'] = 'Another vehicle already has this Podium device.';
		}
		if (($data['live_slug'] ?? null) !== null) {
			$slug = \RaceWorks\Live::cleanSlug((string) $data['live_slug']);
			if ($slug === null) {
				$errors['live_slug'] = 'Use letters, numbers and dashes (up to 40), starting with a letter or number.';
			} elseif (\RaceWorks\Live::slugTaken($slug, $row['id'] ?? '')) {
				$errors['live_slug'] = 'Another car already has this live page name.';
			} else {
				$data['live_slug'] = $slug;
			}
		}
		if (($data['live_layout'] ?? null) !== null) {
			[$layout, $err] = \RaceWorks\Live::cleanLayout((string) ($data['live_look'] ?? 'c') ?: 'c', (string) $data['live_layout']);
			if ($err !== null) {
				$errors['live_layout'] = $err;
			}
			$data['live_layout'] = $layout;
		}
		return $data;
	},
	'trail' => fn (?array $row) => array_merge([['Garage', '/garage']], $row ? [[$row['nickname'], '/garage/' . $row['id']]] : []),
	'bulk' => $active('assets'),
	'after_delete' => fn () => '/garage',
];
