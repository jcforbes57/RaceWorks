<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Perm;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;

/**
 * Every add/edit form in the app, defined in one place.
 *
 * ResourceController reads these definitions to build the "Add ..." and
 * "Edit ..." pages, validate them, save them through scope() and redirect.
 * To add a field to a form: add the column in a new migration, then add a
 * line to that resource's 'fields' here. No other file has to change.
 *
 * Keys in each definition:
 *   table       database table
 *   label       singular name for headings and messages
 *   perm        permission needed to add/edit/delete (see Core/Perm.php)
 *   parent      ['key' => column, 'table' => parent table] for child records
 *               (a layout belongs to a track); the parent id arrives as
 *               ?track_id=... and is checked to belong to the team
 *   fields      fn(?array $row, ?array $parent): field definitions (Core/Form.php)
 *   defaults    fn(?array $parent, Request): starting values for a new record
 *   zone        fn(?array $parent, ?array $row): time zone for datetime fields
 *   prepare     fn(array $data, ?array $row, ?array $parent, array &$errors): array
 *               last chance to adjust or reject data before saving
 *   after_save  fn(string $id, array $data, ?array $row, ?array $parent, array $extra)
 *   bulk        [action => [label, done, run, columns?, touches?, confirm?, kind?]]:
 *               what a list of these can do to several rows at once (POST
 *               /{name}/bulk, ResourceController::bulk). label: the button;
 *               done: the flash ("3 jobs marked done"); run: fn(Scope, array
 *               $row) or 'delete' (the same delete as the form's); columns:
 *               what run may change, which makes it undoable (BulkUndo keeps
 *               their values before and after); touches: fn(Scope, ids) for
 *               the rows run may change besides the chosen ones; group: the
 *               column that makes rows one family for Undo (a job's
 *               parent_id); after_undo: fn(Scope, ids) run after an Undo
 *               put rows back; confirm: ask first;
 *               kind: 'danger' for what can't be undone (a delete), which
 *               rw.css styles as such ([data-kind]).
 *   plural      the label for several, when adding "s" is wrong (people)
 *   trail       fn(?array $row, ?array $parent): [[label, path], ...] from the
 *               section down to the page the form belongs to: the form's
 *               up-link, and its last path is where Save and Cancel go (back())
 *   after_delete fn(array $row): where to go after deleting
 *   delete_check fn(array $row): ?string  reason the record can't be deleted
 *
 * Fields marked 'virtual' => true aren't columns; their values are passed to
 * after_save in $extra (e.g. a new track's first layout length).
 */
final class Resources {
	/** The URL segment a resource is served at: its 'path', else its name (the cars resource "assets" is at /garage). */
	public static function path(string $name): string {
		return self::get($name)['path'] ?? $name;
	}

	public static function names(): array {
		return array_keys(self::all());
	}

	/**
	 * The distance unit for a session form: its car's odometer unit, or for a
	 * new session the unit every car in the event shares (null if they differ).
	 */
	private static function sessionUnit(?array $row, ?array $parent): ?string {
		if ($row) {
			return \RaceWorks\Odometer::unit(scope()->find('assets', $row['asset_id']));
		}
		$units = array_unique(array_map(
			fn ($a) => \RaceWorks\Odometer::unit($a),
			$parent ? scope()->all('SELECT a.odometer_unit FROM event_entries e JOIN assets a ON a.id = e.asset_id WHERE e.team_id = :team_id AND e.event_id = :event', ['event' => $parent['id']]) : [],
		));
		return count($units) === 1 ? $units[0] : null;
	}

	/** A Red Mist event id from a pasted link (redmist.racing/event/540) or a bare number; null if neither. Matches RedMist.eventIdFrom(). */
	public static function redmistEventId(string $text): ?int {
		$text = trim($text);
		if (preg_match('#/event/(\d+)#i', $text, $m) || preg_match('/^(\d+)$/', $text, $m) || preg_match('/eventId=(\d+)/i', $text, $m)) {
			$id = (int) $m[1];
			return $id > 0 && $id <= 4294967295 ? $id : null;
		}
		return null;
	}

	/**
	 * One "race control tab" choice per event day, when the event's series
	 * has a race control sheet: blank = automatic (shows which tab that is).
	 */
	private static function raceControlTabFields(?array $row): array {
		if (!$row || !$row['series_id'] || !$row['start_date'] || !$row['end_date']) {
			return [];
		}
		$sheet = \RaceWorks\RaceControl::sheetId(scope()->value('SELECT race_control_sheet FROM series WHERE team_id = :team_id AND id = :id', ['id' => $row['series_id']]));
		if (!$sheet) {
			return [];
		}
		$tabs = \RaceWorks\RaceControl::tabs($sheet);
		$track = $row['track_id'] ? scope()->find('tracks', $row['track_id']) : null;
		$chosen = json_decode((string) ($row['race_control_tabs'] ?? ''), true) ?: [];
		// Newest year first (the sheet's own order mixes years); undated tabs after.
		$year = fn ($name) => preg_match('/\b(20\d\d)\b/', $name, $m) ? (int) $m[1] : (preg_match('/\b(\d\d)\b/', $name, $m2) ? 2000 + (int) $m2[1] : 0);
		$ordered = array_keys($tabs);
		usort($ordered, fn ($a, $b) => [$year($tabs[$b]['name']), $a] <=> [$year($tabs[$a]['name']), $b]);
		$options = [];
		foreach ($ordered as $i) {
			$options[$tabs[$i]['gid']] = trim($tabs[$i]['name']);
		}
		$fields = [];
		for ($d = strtotime($row['start_date']); $d <= strtotime($row['end_date']); $d += 86400) {
			$date = date('Y-m-d', $d);
			$auto = \RaceWorks\RaceControl::pickTab($tabs, $date, \RaceWorks\RaceControl::trackWords($track));
			$fields['rc_tab_' . date('Ymd', $d)] = ['label' => 'Race control tab, ' . date('D M j', $d), 'type' => 'select', 'virtual' => true,
				'blank' => 'Automatic: ' . ($auto ? trim($auto['name']) : 'none found'), 'options' => $options, 'value' => $chosen[$date] ?? null,
				'help' => $tabs ? null : 'Couldn\'t read the sheet\'s tabs. Check it\'s shared as "anyone with the link can view".'];
		}
		return $fields;
	}

	/** Odometer start / end on a session form, in its car's odometer unit. */
	private static function sessionOdometerFields(?array $row, ?array $parent = null): array {
		$asset = $row ? scope()->find('assets', $row['asset_id']) : null;
		$unit = $asset ? \RaceWorks\Odometer::unit($asset) : self::sessionUnit(null, $parent);
		$current = [];
		if ($row) {
			foreach (scope()->all(
				'SELECT which, odometer_km FROM odometer_readings WHERE team_id = :team_id
				 AND (session_id = :id OR plan_id IN (SELECT id FROM strategy_plans WHERE team_id = :team_id AND session_id = :id))',
				['id' => $row['id']],
			) as $r) {
				$current[$r['which']] = round((float) \RaceWorks\Core\Units::kmTo((float) $r['odometer_km'], $unit), 1);
			}
		}
		$label = $unit ? ' (' . $unit . ')' : '';
		$help = $unit ? null : "In the car's odometer unit (set on the car).";
		return [
			'odo_start' => ['label' => 'Odometer start' . $label, 'type' => 'decimal', 'virtual' => true, 'value' => $current['start'] ?? null, 'help' => $help],
			'odo_end' => ['label' => 'Odometer end' . $label, 'type' => 'decimal', 'virtual' => true, 'value' => $current['end'] ?? null,
				'help' => 'Readings are the truth for distance: off-track driving counts too.'],
		];
	}

	/** Where a form goes after Save or Cancel: the last page of its trail. */
	public static function back(array $def, ?array $row, ?array $parent): string {
		$trail = ($def['trail'])($row, $parent);
		return (string) end($trail)[1];
	}

	public static function get(string $name): array {
		$all = self::all();
		if (!isset($all[$name])) {
			throw new \RaceWorks\Core\HttpException(404);
		}
		return $all[$name] + ['name' => $name];
	}

	private static function all(): array {
		static $defs = null;
		return $defs ??= self::define();
	}

	private static function define(): array {
		$eventZone = fn (?array $parent, ?array $row = null) => Lookup::eventZone($parent);
		// Bulk actions shared by several resources: retire / put back, inactive / active.
		$today = fn () => Time::local(Time::nowUtc(), tz(), 'Y-m-d');
		$retire = fn (string $table) => [
			'retire' => ['label' => 'Retire', 'done' => 'retired', 'columns' => ['retired_on'],
				'run' => fn (Scope $s, array $row) => $s->update($table, $row['id'], ['retired_on' => $today()])],
			'unretire' => ['label' => 'Put back in use', 'done' => 'put back in use', 'columns' => ['retired_on'],
				'run' => fn (Scope $s, array $row) => $s->update($table, $row['id'], ['retired_on' => null])],
		];
		$active = fn (string $table) => [
			'inactive' => ['label' => 'Set inactive', 'done' => 'set inactive', 'columns' => ['is_active'],
				'run' => fn (Scope $s, array $row) => $s->update($table, $row['id'], ['is_active' => 0])],
			'active' => ['label' => 'Set active', 'done' => 'set active', 'columns' => ['is_active'],
				'run' => fn (Scope $s, array $row) => $s->update($table, $row['id'], ['is_active' => 1])],
		];
		// Ticking a job moves its sub-jobs and its heading too: all of them are
		// recorded, so Undo puts back exactly what changed.
		// After an Undo: each restored job's heading is done exactly when its
		// sub-jobs are, whatever a teammate ticked in between.
		$jobsResync = function (Scope $s, array $ids): void {
			foreach (array_unique(array_filter(array_column(BulkUndo::read($s, 'jobs', ['parent_id'], $ids), 'parent_id'))) as $parentId) {
				\RaceWorks\Jobs::syncParent($s, $parentId);
			}
		};
		$jobFamily = function (Scope $s, array $ids): array {
			$in = [];
			$params = [];
			foreach (array_values($ids) as $i => $id) {
				$in[] = ':j' . $i;
				$params['j' . $i] = $id;
			}
			$in = implode(',', $in);
			$parents = array_filter(array_column($s->all("SELECT parent_id FROM jobs WHERE team_id = :team_id AND id IN ($in)", $params), 'parent_id'));
			$family = array_column($s->all("SELECT id FROM jobs WHERE team_id = :team_id AND (id IN ($in) OR parent_id IN ($in))", $params), 'id');
			return array_values(array_unique(array_merge($family, $parents)));
		};

		// Events / {event} [/ {tab}]: the trail for anything that belongs to an event.
		$eventTrail = fn (string $tab, string $label) => function (?array $row, ?array $parent) use ($tab, $label): array {
			$id = (string) ($parent['id'] ?? $row['event_id'] ?? '');
			$trail = [['Events', '/events'], [$parent['name'] ?? 'Event', '/events/' . $id]];
			return $tab === '' ? $trail : array_merge($trail, [[$label, '/events/' . $id . '/' . $tab]]);
		};

		return [
			// ── Core ───────────────────────────────────────────────────────────
			'tracks' => [
				'table' => 'tracks',
				'label' => 'track',
				'perm' => 'core.edit',
				'fields' => fn (?array $row) => [
					'name' => ['label' => 'Track name', 'required' => true, 'max' => 120],
					'short_name' => ['label' => 'Short name', 'max' => 20, 'help' => 'Used where space is tight, e.g. CMP or VIR'],
					'city' => ['label' => 'City', 'max' => 80],
					'state' => ['label' => 'State / region', 'max' => 40],
					'address' => ['label' => 'Street address', 'max' => 255],
					'postal_code' => ['label' => 'ZIP / postal code', 'max' => 20],
					'timezone' => ['label' => 'Time zone', 'type' => 'select', 'options' => Time::zoneOptions(), 'required' => true,
						'help' => 'Session and schedule times at this track are shown in this zone'],
					'latitude' => ['label' => 'Latitude', 'type' => 'decimal', 'decimals' => 6, 'placeholder' => '30.1328',
						'help' => 'For the weather forecast. Leave blank to look it up from the city (right-click the track in a map to copy exact numbers).'],
					'longitude' => ['label' => 'Longitude', 'type' => 'decimal', 'decimals' => 6, 'placeholder' => '-97.6411'],
					'distance_from_base_km' => ['label' => 'Distance from shop', 'type' => 'distance'],
					'drive_minutes_from_base' => ['label' => 'Drive time from shop', 'type' => 'int', 'unit' => 'minutes'],
					'website_url' => ['label' => 'Website', 'type' => 'url', 'max' => 255],
					'logo_url' => ['label' => 'Logo', 'type' => 'upload'],
					'map_url' => ['label' => 'Track map', 'type' => 'upload'],
					'paddock_map_url' => ['label' => 'Paddock map', 'type' => 'upload'],
				] + ($row === null ? [
					'first_layout_length' => ['label' => 'Track length', 'type' => 'distance', 'virtual' => true,
						'help' => 'Creates the "Full course" layout. Add more layouts on the track page.'],
				] : []) + [
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
				],
				'defaults' => fn () => ['timezone' => tz()],
				// A new city with the old coordinates left as they were: forget them, so
				// the forecast looks the new place up instead of using the old position.
				'prepare' => function (array $data, ?array $row): array {
					if ($row && ($data['city'] ?? null) !== $row['city']
						&& (float) ($data['latitude'] ?? 0) === (float) $row['latitude'] && (float) ($data['longitude'] ?? 0) === (float) $row['longitude']) {
						$data['latitude'] = $data['longitude'] = null;
					}
					return $data;
				},
				'after_save' => function (string $id, array $data, ?array $row, ?array $parent, array $extra): void {
					if ($row === null && !empty($extra['first_layout_length'])) {
						scope()->insert('track_layouts', [
							'track_id' => $id,
							'name' => 'Full course',
							'length_km' => $extra['first_layout_length'],
							'is_default' => 1,
						]);
					}
				},
				'trail' => fn (?array $row) => array_merge([['Tracks', '/tracks']], $row ? [[$row['name'], '/tracks/' . $row['id']]] : []),
				'after_delete' => fn () => '/tracks',
				'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM events WHERE team_id = :team_id AND track_id = :id', ['id' => $row['id']]) > 0
					? 'Events use this track. Change or delete those events first.' : null,
			],

			'layouts' => [
				'table' => 'track_layouts',
				'label' => 'layout',
				'perm' => 'core.edit',
				'parent' => ['key' => 'track_id', 'table' => 'tracks'],
				'fields' => fn () => [
					'name' => ['label' => 'Layout name', 'required' => true, 'max' => 80, 'placeholder' => 'Full course'],
					'length_km' => ['label' => 'Length', 'type' => 'distance', 'required' => true, 'decimals' => 3],
					'turns' => ['label' => 'Turns', 'type' => 'int'],
					'direction' => ['label' => 'Direction', 'type' => 'select', 'blank' => '—', 'options' => ['cw' => 'Clockwise', 'ccw' => 'Counter-clockwise']],
					'is_default' => ['label' => 'Default layout', 'type' => 'checkbox', 'check_label' => 'Use for new events at this track'],
					'map_url' => ['label' => 'Layout map', 'type' => 'upload', 'help' => 'Shown instead of the track map for events on this layout.'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
				],
				'defaults' => fn () => ['name' => 'Full course'],
				'after_save' => function (string $id, array $data, ?array $row, ?array $parent): void {
					if (!empty($data['is_default'])) {
						scope()->execute(
							'UPDATE track_layouts SET is_default = 0 WHERE team_id = :team_id AND track_id = :track AND id <> :id',
							['track' => $parent['id'], 'id' => $id],
						);
					}
				},
				'trail' => fn (?array $row, ?array $parent) => [['Tracks', '/tracks'], [$parent['name'] ?? 'Track', '/tracks/' . ($parent['id'] ?? '')]],
			],

			'series' => [
				'table' => 'series',
				'label' => 'series',
				'perm' => 'core.edit',
				'fields' => fn () => [
					'name' => ['label' => 'Series name', 'required' => true, 'max' => 120, 'placeholder' => 'World Racing League'],
					'short_name' => ['label' => 'Short name', 'max' => 20, 'placeholder' => 'WRL'],
					'website_url' => ['label' => 'Website', 'type' => 'url', 'max' => 255],
					'rulebook_url' => ['label' => 'Rule book', 'type' => 'upload', 'accept' => 'image,pdf', 'help' => 'Upload the PDF so the doc link never breaks.'],
					'race_control_sheet' => ['label' => 'Race control sheet', 'type' => 'url', 'max' => 255, 'wide' => true,
						'help' => 'Link to the series\' public Google Sheet of race-control messages (one tab per race day). Run sheets show its messages; each event day uses the tab named for that day, or the one picked on the event.'],
					'logo_url' => ['label' => 'Logo', 'type' => 'upload'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
					// Rules: run sheets and setups are checked against these.
					'min_weight_kg' => ['label' => 'Rules: minimum car weight', 'type' => 'weight', 'help' => 'Without driver'],
					'min_weight_driver_kg' => ['label' => 'Rules: minimum weight with driver', 'type' => 'weight'],
					'camber_front_min' => ['label' => 'Rules: front camber limit (°)', 'type' => 'decimal', 'placeholder' => '-4.5', 'help' => 'Most negative allowed'],
					'camber_rear_min' => ['label' => 'Rules: rear camber limit (°)', 'type' => 'decimal', 'placeholder' => '-3.5'],
					'rh_front_min_mm' => ['label' => 'Rules: front ride height minimum (mm)', 'type' => 'decimal'],
					'rh_rear_min_mm' => ['label' => 'Rules: rear ride height minimum (mm)', 'type' => 'decimal'],
					'cold_min_front_kpa' => ['label' => 'Rules: tire cold minimum, front', 'type' => 'pressure'],
					'cold_min_rear_kpa' => ['label' => 'Rules: tire cold minimum, rear', 'type' => 'pressure'],
					'hot_min_kpa' => ['label' => 'Rules: tire hot minimum', 'type' => 'pressure', 'help' => 'Track exceptions (e.g. 29 psi at Road America) go in the tire rules below or the run sheet'],
					'tire_rules' => ['label' => 'Rules: tire allocation and notes', 'type' => 'textarea', 'wide' => true, 'rows' => 5,
						'placeholder' => "Dry practice: 12 registered sets + joker\nDry Q+R: 3 sets + joker; R1 tire must be the Q tire"],
				],
				// Run sheets show the series' tire minimums.
				'after_save' => function (string $id): void {
					\RaceWorks\Plans::touchSeries(scope(), $id);
				},
				'trail' => fn () => [['Events', '/events'], ['Series', '/series']],
			],

			'people' => [
				'table' => 'people',
				'label' => 'person',
				'perm' => 'core.edit',
				'fields' => function (?array $row) {
					$others = Lookup::people();
					if ($row !== null) {
						unset($others[$row['id']]);
					}
					return [
						'first_name' => ['label' => 'First name', 'required' => true, 'max' => 80],
						'last_name' => ['label' => 'Last name', 'max' => 80],
						'nickname' => ['label' => 'Goes by', 'max' => 60, 'help' => 'Shown on the lap log and roster when set'],
						'email' => ['label' => 'Email', 'type' => 'email', 'max' => 190],
						'phone' => ['label' => 'Phone', 'type' => 'tel', 'max' => 40],
						'primary_role' => ['label' => 'Primary role', 'max' => 80, 'placeholder' => 'Mechanic'],
						'secondary_role' => ['label' => 'Secondary role', 'max' => 80],
						'is_crew' => ['label' => 'Crew', 'type' => 'checkbox', 'check_label' => 'Works events as crew'],
						'is_driver' => ['label' => 'Driver', 'type' => 'checkbox', 'check_label' => 'Drives'],
						'is_client' => ['label' => 'Client', 'type' => 'checkbox', 'check_label' => 'Owns or rents a car'],
						'shirt_size' => ['label' => 'Shirt size', 'max' => 10],
						'fav_snacks' => ['label' => 'Favorite snacks', 'max' => 255],
						'fav_drinks' => ['label' => 'Favorite drinks', 'max' => 255],
						'coffee' => ['label' => 'Coffee drinker', 'type' => 'select', 'blank' => '—', 'options' => ['yes' => 'Yes', 'no' => 'No']],
						'fav_driver_id' => ['label' => 'Favorite driver', 'type' => 'select', 'blank' => '—', 'options' => Lookup::drivers()],
						'roommate_id' => ['label' => 'Hotel roommate preference', 'type' => 'select', 'blank' => '—', 'options' => $others],
						'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
					] + ($row !== null ? ['is_active' => ['label' => 'Active', 'type' => 'checkbox', 'check_label' => 'Show in pick lists']] : []);
				},
				'defaults' => fn () => ['is_crew' => 1],
				'trail' => fn (?array $row) => array_merge([['People', '/people']], $row ? [[person_name($row), '/people/' . $row['id']]] : []),
				'plural' => 'people',
				'bulk' => $active('people'),
				'after_delete' => fn () => '/people',
			],

			'assets' => [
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
						'help' => 'For typing and showing odometer readings on this car'],
					'base_km' => ['label' => 'Track distance before RaceWorks', 'type' => 'distance',
						// In the car's odometer unit, so a km car's starting distance is typed in km.
						'distance_unit' => $row['odometer_unit'] ?? null,
						'help' => 'Distance already on the car when you started tracking it here, in ' . ($row['odometer_unit'] ?? null ? "the car's odometer unit" : "the team's unit (set the car's odometer unit to change it)") . '. Once the car has odometer readings, they take over.'],
					'photo_url' => ['label' => 'Photo', 'type' => 'upload'],
					'podium_device' => ['label' => 'Podium device', 'max' => 64,
						'help' => 'The streaming key typed into the logger (or Podium\'s device id), not a Podium event link: those change every day. Live telemetry from it is matched to this car.'],
					'podium_fuel_used_channel' => ['label' => 'Telemetry: fuel used channel', 'max' => 40, 'suggest' => Telemetry::channelNames($row['id'] ?? null),
						'help' => 'Optional. A channel counting fuel used since the last fill, e.g. calc_fuel_used_l from the data bridge. Fills "Dash used" on run sheets.'],
					'podium_fuel_used_unit' => ['label' => 'Fuel used channel is in', 'type' => 'select', 'options' => Units::FUEL],
					'podium_fuel_refuels_channel' => ['label' => 'Telemetry: refuel count channel', 'max' => 40, 'placeholder' => 'calc_fuel_refuels', 'suggest' => Telemetry::channelNames($row['id'] ?? null),
						'help' => 'Counts refuels (blank = calc_fuel_refuels): a lap where it goes up is ticked as the stop.'],
					'podium_fuel_trusted_channel' => ['label' => 'Telemetry: fuel count trusted channel', 'max' => 40, 'placeholder' => 'calc_fuel_trusted', 'suggest' => Telemetry::channelNames($row['id'] ?? null),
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
			],

			'events' => [
				'table' => 'events',
				'label' => 'event',
				'perm' => 'core.edit',
				'fields' => fn (?array $row) => [
					'name' => ['label' => 'Event name', 'required' => true, 'max' => 160, 'placeholder' => 'WRL @ COTA 2026'],
					'series_id' => ['label' => 'Series', 'type' => 'select', 'blank' => '—', 'options' => Lookup::series()],
					'track_id' => ['label' => 'Track', 'type' => 'select', 'blank' => '—', 'options' => Lookup::tracks()],
					'layout_id' => ['label' => 'Layout', 'type' => 'select', 'blank' => 'Track default', 'options' => Lookup::layouts()],
					'target_lap_ms' => ['label' => 'Target lap time', 'type' => 'duration', 'placeholder' => '1:55.000',
						'help' => 'The lap we aim for here. New run sheets start with it; changing it updates this event\'s run sheets still on the old time.'],
					'start_date' => ['label' => 'First day', 'type' => 'date', 'required' => true, 'help' => 'Include travel days'],
					'end_date' => ['label' => 'Last day', 'type' => 'date', 'required' => true],
					'status' => ['label' => 'Status', 'type' => 'select', 'options' => ['planned' => 'Planned', 'confirmed' => 'Confirmed', 'completed' => 'Completed', 'cancelled' => 'Cancelled']],
					'fueling' => ['label' => 'Fueling', 'type' => 'select', 'options' => ['rig' => 'Fuel rig', 'jugs' => 'Fuel jugs'],
						'help' => 'Jugs adds jugs-to-full on the run sheet and jug weighing per stop'],
					'fuel_density_kg_l' => ['label' => 'Fuel density', 'type' => 'density', 'decimals' => 3,
						'help' => 'Blank = team default. Used to turn jug weights into fuel.'],
					'highlights' => ['label' => 'Highlights', 'type' => 'textarea', 'wide' => true, 'help' => 'Opening paragraph of the event doc'],
					'notes' => ['label' => 'Internal notes', 'type' => 'textarea', 'wide' => true],
					'race_monitor_race' => ['label' => 'Race Monitor race', 'max' => 255, 'placeholder' => 'https://www.race-monitor.com/Live/Race/162619',
						'help' => 'Paste the event\'s Race Monitor live timing link (or its number). Run sheets show the field: running order, gaps around our car and where a stop would put us.',
						'after' => '<div class="rm-finder"><button type="button" class="btn" id="rm-find" data-url="' . e(url('/race-monitor/find')) . '">Find</button> <span id="rm-find-msg" class="small muted"></span><div id="rm-find-list"></div></div>'
							. '<script src="' . e(asset('js/rm-finder.js')) . '" defer></script>'],
					'redmist_event' => ['label' => 'Red Mist event', 'max' => 255, 'placeholder' => 'https://redmist.racing/event/540',
						'help' => 'Paste the event\'s Red Mist link (or its number), or pick it with Suggest or Browse (any series on Red Mist). When set, run sheets read live timing from Red Mist first and fall back to Race Monitor.',
						'after' => '<div class="rm-finder"><button type="button" class="btn" id="redmist-find">Suggest</button> <button type="button" class="btn" id="redmist-browse">Browse</button> <select id="redmist-org" aria-label="Red Mist organization"><option value="">Any series</option></select> <span id="redmist-find-msg" class="small muted"></span><div id="redmist-find-list"></div><div id="redmist-find-note" class="small muted"></div></div>'
							. '<script src="' . e(asset('js/rmonitor.js')) . '" defer></script><script src="' . e(asset('js/msgpack.js')) . '" defer></script>'
							. '<script src="' . e(asset('js/redmist.js')) . '" defer></script>'
							. '<script src="' . e(asset('js/redmist-finder.js')) . '" defer></script>'],
				] + self::raceControlTabFields($row),
				'defaults' => fn () => ['status' => 'planned', 'fueling' => 'rig'],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					// Race Monitor: keep the race number from a pasted link.
					if (!empty($data['race_monitor_race'])) {
						if (preg_match('#/Race/(\d+)#i', $data['race_monitor_race'], $m) || preg_match('/^\s*(\d+)\s*$/', $data['race_monitor_race'], $m) || preg_match('/raceid=(\d+)/i', $data['race_monitor_race'], $m)) {
							$data['race_monitor_race'] = $m[1];
						} else {
							$errors['race_monitor_race'] = 'Paste a Race Monitor link like race-monitor.com/Live/Race/162619, or just its number.';
						}
					}
					// Red Mist: keep the event number from a pasted link.
					if (isset($data['redmist_event']) && trim((string) $data['redmist_event']) !== '') {
						$id = self::redmistEventId((string) $data['redmist_event']);
						if ($id === null) {
							$errors['redmist_event'] = 'Paste a Red Mist link like redmist.racing/event/540, or just its number.';
						} else {
							$data['redmist_event'] = $id;
						}
					} elseif (array_key_exists('redmist_event', $data)) {
						$data['redmist_event'] = null;
					}
					if (!empty($data['start_date']) && !empty($data['end_date']) && $data['end_date'] < $data['start_date']) {
						$errors['end_date'] = 'The last day is before the first day.';
					}
					if (!empty($data['layout_id'])) {
						$layoutTrack = scope()->value('SELECT track_id FROM track_layouts WHERE id = :id AND team_id = :team_id', ['id' => $data['layout_id']]);
						if (empty($data['track_id'])) {
							$data['track_id'] = $layoutTrack;
						} elseif ($layoutTrack !== $data['track_id']) {
							$errors['layout_id'] = 'That layout belongs to a different track.';
						}
					} elseif (!empty($data['track_id'])) {
						$data['layout_id'] = scope()->value(
							'SELECT id FROM track_layouts WHERE team_id = :team_id AND track_id = :track ORDER BY is_default DESC, created_at LIMIT 1',
							['track' => $data['track_id']],
						);
					}
					return $data;
				},
				'after_save' => function (string $id, array $data, ?array $row, ?array $parent, array $extra): void {
					\RaceWorks\Controllers\EventsController::ensureDays($id);
					// Run sheets read the event's fueling, fuel density and target lap.
					\RaceWorks\Plans::touchEvent(scope(), $id);
					if ($row !== null && array_key_exists('target_lap_ms', $data)) {
						(new \RaceWorks\RunSheetDefaults(scope()))->eventLapChanged($id,
							$row['target_lap_ms'] === null ? null : (int) $row['target_lap_ms'],
							$data['target_lap_ms'] === null ? null : (int) $data['target_lap_ms']);
					}
					// Race-control tab picked per day (blank = automatic).
					$tabs = [];
					foreach ($extra as $key => $gid) {
						if (str_starts_with($key, 'rc_tab_') && is_string($gid) && preg_match('/^\d+$/', $gid)) {
							$tabs[substr($key, 7, 4) . '-' . substr($key, 11, 2) . '-' . substr($key, 13, 2)] = $gid;
						}
					}
					if (array_filter(array_keys($extra), fn ($k) => str_starts_with($k, 'rc_tab_'))) {
						scope()->update('events', $id, ['race_control_tabs' => $tabs ? json_encode($tabs) : null], false);
					}
				},
				'trail' => fn (?array $row) => array_merge([['Events', '/events']], $row ? [[$row['name'], '/events/' . $row['id']]] : []),
				'after_delete' => fn () => '/events',
			],

			'entries' => [
				'table' => 'event_entries',
				'label' => 'car entry',
				'perm' => 'core.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'fields' => fn () => [
					'asset_id' => ['label' => 'Car', 'type' => 'select', 'required' => true, 'blank' => 'Choose a car', 'options' => Lookup::assets(['car'])],
					'class_name' => ['label' => 'Class', 'max' => 40, 'placeholder' => 'GTO'],
					'race_number' => ['label' => 'Race number', 'max' => 10, 'placeholder' => '979'],
					'garage' => ['label' => 'Garage / paddock spot', 'max' => 40],
					'engineer_person_id' => ['label' => 'Engineer', 'type' => 'select', 'blank' => '—', 'options' => Lookup::people()],
					'data_engineer_person_id' => ['label' => 'Data engineer', 'type' => 'select', 'blank' => '—', 'options' => Lookup::people()],
					'mechanic_person_id' => ['label' => '#1 mechanic', 'type' => 'select', 'blank' => '—', 'options' => Lookup::people()],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
				],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$exists = scope()->value(
						'SELECT id FROM event_entries WHERE team_id = :team_id AND event_id = :event AND asset_id = :asset',
						['event' => $parent['id'], 'asset' => $data['asset_id'] ?? ''],
					);
					if ($exists && $exists !== ($row['id'] ?? null)) {
						$errors['asset_id'] = 'That car is already entered in this event.';
					}
					if (empty($data['race_number']) && !empty($data['asset_id'])) {
						$data['race_number'] = scope()->value('SELECT default_number FROM assets WHERE id = :id AND team_id = :team_id', ['id' => $data['asset_id']]);
					}
					return $data;
				},
				'trail' => $eventTrail('', ''),
			],

			'assignments' => [
				'table' => 'event_assignments',
				'label' => 'roster spot',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'fields' => fn (?array $row, ?array $parent) => [
					'person_id' => ['label' => 'Person', 'type' => 'select', 'required' => true, 'blank' => 'Choose a person', 'options' => Lookup::people()],
					'entry_id' => ['label' => 'Car', 'type' => 'select', 'blank' => 'Whole team', 'options' => Lookup::entries($parent['id'])],
					'position' => ['label' => 'Position', 'max' => 80, 'placeholder' => '#1 Mechanic & Crew Chief'],
					'pit_duty' => ['label' => 'Pit duty', 'max' => 80, 'placeholder' => 'Fire bottle'],
					'is_driver' => ['label' => 'Driver', 'type' => 'checkbox', 'check_label' => 'Driving at this event'],
					'sort_order' => ['label' => 'Order on roster', 'type' => 'int', 'help' => 'Lower numbers list first'],
					'notes' => ['label' => 'Notes', 'max' => 255, 'wide' => true],
				],
				'defaults' => fn () => ['sort_order' => 10],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$exists = scope()->value(
						'SELECT id FROM event_assignments WHERE team_id = :team_id AND event_id = :event AND person_id = :person',
						['event' => $parent['id'], 'person' => $data['person_id'] ?? ''],
					);
					if ($exists && $exists !== ($row['id'] ?? null)) {
						$errors['person_id'] = 'That person is already on this roster.';
					}
					$person = scope()->find('people', $data['person_id'] ?? null);
					if ($row === null && $person !== null) {
						$data['position'] ??= $person['primary_role'];
						if (empty($data['is_driver']) && $person['is_driver']) {
							$data['is_driver'] = 1;
						}
					}
					$data['sort_order'] ??= 10;
					return $data;
				},
				// Run sheets read the event's drivers and their fuel rates.
				'after_save' => function (string $id, array $data, ?array $row, ?array $parent): void {
					\RaceWorks\Plans::touchEvent(scope(), (string) $parent['id']);
				},
				'trail' => $eventTrail('roster', 'Roster'),
			],

			'sessions' => [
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
						$warn = \RaceWorks\Odometer::save(scope(), $asset['id'], gmdate('Y-m-d H:i:s', $t + $offset), $km, $key, $planId ? 'run_sheet' : 'session');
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
			],

			// ── Garage ─────────────────────────────────────────────────────────
			'part-types' => [
				'table' => 'part_types',
				'label' => 'part type',
				'perm' => 'garage.edit',
				'fields' => fn () => [
					'name' => ['label' => 'Name', 'required' => true, 'max' => 60, 'placeholder' => 'Tire'],
					'category' => ['label' => 'Kind', 'type' => 'select', 'options' => ['tire' => 'Tire (inside / center / outside tread)', 'wheel' => 'Wheel (tires mount on it)', 'brake_disc' => 'Brake disc (thickness)', 'brake_pad' => 'Brake pad (thickness)', 'other' => 'Other']],
					'positions' => ['label' => 'Positions', 'required' => true, 'max' => 120, 'help' => 'Comma-separated, e.g. FL,FR,RL,RR'],
					'life_km' => ['label' => 'Expected life', 'type' => 'distance', 'help' => 'Parts past this distance are flagged'],
					'min_wear_mm' => ['label' => 'Minimum tread / thickness', 'type' => 'tread', 'help' => 'Readings below this are flagged'],
					'sort_order' => ['label' => 'Order', 'type' => 'int'],
				],
				'defaults' => fn () => ['positions' => 'FL,FR,RL,RR', 'category' => 'tire', 'sort_order' => 10],
				'prepare' => function (array $data): array {
					$positions = array_filter(array_map(fn ($p) => strtoupper(trim($p)), explode(',', (string) ($data['positions'] ?? ''))));
					$data['positions'] = implode(',', array_unique($positions));
					$data['sort_order'] ??= 10;
					return $data;
				},
				'trail' => fn () => [['Parts', '/parts'], ['Part types', '/parts/types']],
				'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM parts WHERE team_id = :team_id AND part_type_id = :id', ['id' => $row['id']]) > 0
					? 'Parts of this type exist. Retire or delete them first.' : null,
			],

			'parts' => [
				'table' => 'parts',
				'label' => 'part',
				'perm' => 'garage.edit',
				'fields' => fn () => [
					'part_type_id' => ['label' => 'Type', 'type' => 'select', 'required' => true, 'options' => Lookup::partTypes()],
					'serial' => ['label' => 'Serial number', 'required' => true, 'max' => 60],
					'brand' => ['label' => 'Brand', 'max' => 60],
					'model' => ['label' => 'Model / compound', 'max' => 80],
					'size' => ['label' => 'Size', 'max' => 60],
					'purchased_on' => ['label' => 'Purchased', 'type' => 'date'],
					'cost' => ['label' => 'Cost', 'type' => 'decimal', 'unit' => '$'],
					'vendor' => ['label' => 'Vendor', 'max' => 80],
					'initial_km' => ['label' => 'Distance already on it', 'type' => 'distance', 'help' => 'For used parts entered part-way through their life'],
					'life_km' => ['label' => 'Expected life', 'type' => 'distance', 'help' => 'Leave blank to use the part type\'s value'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
					'retired_on' => ['label' => 'Retired on', 'type' => 'date', 'help' => 'Set when the part is scrapped or sold'],
					'retired_reason' => ['label' => 'Retired because', 'max' => 255],
				],
				// The serial starts as the next in the type's series (PartNaming): 979-T24FL → 979-T25FL.
				'defaults' => fn ($parent, $request) => ['part_type_id' => $request->query('type'), 'initial_km' => 0]
					+ ($request->query('type') ? ['serial' => \RaceWorks\PartNaming::nextSerial(scope(), (string) $request->query('type'))] : []),
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$dupe = scope()->value(
						'SELECT id FROM parts WHERE team_id = :team_id AND part_type_id = :type AND serial = :serial',
						['type' => $data['part_type_id'] ?? '', 'serial' => $data['serial'] ?? ''],
					);
					if ($dupe && $dupe !== ($row['id'] ?? null)) {
						$errors['serial'] = 'A part of this type already has that serial number.';
					}
					$data['initial_km'] ??= 0;
					return $data;
				},
				'trail' => fn (?array $row) => array_merge([['Parts', '/parts']], $row ? [[$row['serial'], '/parts/' . $row['id']]] : []),
				'bulk' => $retire('parts'),
				'after_delete' => fn () => '/parts',
			],

			'sets' => [
				'table' => 'part_sets',
				'label' => 'set',
				'perm' => 'garage.edit',
				'fields' => fn () => [
					'part_type_id' => ['label' => 'Part type', 'type' => 'select', 'required' => true, 'options' => Lookup::partTypes()],
					'axle' => ['label' => 'Axle', 'type' => 'select', 'blank' => 'All four corners', 'options' => ['front' => 'Front axle (FL, FR)', 'rear' => 'Rear axle (RL, RR)'],
						'help' => 'Brake pads and discs: one set per axle. Tires and wheels: all four corners.'],
					'name' => ['label' => 'Set name', 'required' => true, 'max' => 60, 'placeholder' => 'Set 12'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
					'retired_on' => ['label' => 'Retired on', 'type' => 'date'],
				],
				// Pads and discs need an axle; other sets cover every corner.
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$category = scope()->value('SELECT category FROM part_types WHERE team_id = :team_id AND id = :id', ['id' => $data['part_type_id'] ?? '']);
					$axleType = in_array($category, \RaceWorks\Garage::AXLE_CATEGORIES, true);
					if ($axleType && empty($data['axle'])) {
						$errors['axle'] = 'Brake pads and discs come in axle sets: choose front or rear.';
					}
					if (!$axleType) {
						$data['axle'] = null;
					}
					return $data;
				},
				'trail' => fn (?array $row) => array_merge([['Parts', '/parts'], ['Sets', '/parts/sets']], $row ? [[$row['name'], '/sets/' . $row['id']]] : []),
				'bulk' => $retire('part_sets'),
				'after_delete' => fn () => '/parts/sets',
			],

			'fuel-jugs' => [
				'table' => 'fuel_jugs',
				'label' => 'fuel jug',
				'perm' => 'garage.edit',
				'fields' => fn (?array $row) => [
					'label' => ['label' => 'Jug number', 'required' => true, 'max' => 20, 'placeholder' => '1', 'help' => 'The number painted on the jug'],
					'serial' => ['label' => 'Serial number', 'max' => 60],
					'capacity_l' => ['label' => 'Size', 'type' => 'volume', 'required' => true, 'placeholder' => '8'],
					'empty_kg' => ['label' => 'Dry weight', 'type' => 'weight', 'help' => 'Weight of the empty jug. Needed to show how full it was; fuel used works without it.'],
					'sort_order' => ['label' => 'Order', 'type' => 'int', 'help' => 'Order on the weighing sheet'],
					'notes' => ['label' => 'Notes', 'max' => 255, 'wide' => true],
				] + ($row !== null ? ['is_active' => ['label' => 'In use', 'type' => 'checkbox', 'check_label' => 'Show on weighing sheets']] : []),
				'defaults' => fn () => ['sort_order' => ((int) scope()->value('SELECT COALESCE(MAX(sort_order), 0) FROM fuel_jugs WHERE team_id = :team_id')) + 10],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$dupe = scope()->value('SELECT id FROM fuel_jugs WHERE team_id = :team_id AND label = :label', ['label' => $data['label'] ?? '']);
					if ($dupe && $dupe !== ($row['id'] ?? null)) {
						$errors['label'] = 'Another jug already has that number.';
					}
					$data['sort_order'] ??= 0;
					return $data;
				},
				// Every run sheet in jug mode reads the jugs.
				'after_save' => function (): void {
					\RaceWorks\Plans::touchTeam(scope());
				},
				'trail' => fn () => [['Parts', '/parts'], ['Fuel jugs', '/parts/jugs']],
				'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM fuel_stop_jugs WHERE team_id = :team_id AND jug_id = :id', ['id' => $row['id']]) > 0
					? 'This jug has been weighed at a stop, so it is kept for that record. Untick "In use" to hide it.' : null,
			],

			// ── Jobs ───────────────────────────────────────────────────────────
			'job-lists' => [
				'table' => 'job_lists',
				'label' => 'job list',
				'perm' => 'jobs.edit',
				'fields' => fn () => [
					'title' => ['label' => 'Title', 'required' => true, 'max' => 160, 'placeholder' => 'Pre-event prep'],
					'event_id' => ['label' => 'Event', 'type' => 'select', 'blank' => '—', 'options' => Lookup::upcomingEvents()],
					'asset_id' => ['label' => 'Car', 'type' => 'select', 'blank' => '—', 'options' => Lookup::assets()],
					'is_template' => ['label' => 'Template', 'type' => 'checkbox', 'check_label' => 'Reusable template (copied, never checked off)'],
					'used_when' => self::usedWhenField(),
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
				],
				'defaults' => fn ($parent, $request) => [
					'event_id' => $request->query('event_id'),
					'asset_id' => $request->query('asset_id'),
					'is_template' => $request->query('template') ? 1 : 0,
				],
				'trail' => fn (?array $row) => array_merge([['Jobs', '/jobs']], $row ? [[$row['title'], '/job-lists/' . $row['id']]] : []),
				'bulk' => [
					'archive' => ['label' => 'Archive', 'done' => 'archived', 'columns' => ['archived_at'],
						'run' => fn (Scope $s, array $row) => $s->update('job_lists', $row['id'], ['archived_at' => Time::nowUtc()])],
					'restore' => ['label' => 'Restore', 'done' => 'restored', 'columns' => ['archived_at'],
						'run' => fn (Scope $s, array $row) => $s->update('job_lists', $row['id'], ['archived_at' => null])],
				],
				'after_delete' => fn () => '/jobs',
			],

			'jobs' => [
				'table' => 'jobs',
				'label' => 'job',
				'perm' => 'jobs.edit',
				'parent' => ['key' => 'list_id', 'table' => 'job_lists'],
				'fields' => function (?array $row, ?array $parent) {
					$listId = $row['list_id'] ?? $parent['id'] ?? null;
					$hasSubs = $row && scope()->value('SELECT 1 FROM jobs WHERE team_id = :team_id AND parent_id = :id LIMIT 1', ['id' => $row['id']]);
					// Headings it could go under: top-level jobs of the same list (one level only).
					$headings = $listId && !$hasSubs ? options(scope()->all(
						'SELECT id, title FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id IS NULL AND id <> :me ORDER BY sort_order',
						['list' => $listId, 'me' => $row['id'] ?? ''],
					), 'title') : [];
					return [
						'title' => ['label' => 'Job', 'required' => true, 'max' => 200, 'wide' => true],
						'details' => ['label' => 'Details', 'type' => 'textarea', 'wide' => true],
					] + ($headings ? ['parent_id' => ['label' => 'Under', 'type' => 'select', 'blank' => '— Top level', 'options' => $headings,
						'help' => 'Make this a sub-job of another job']] : []) + [
						'assignee_person_id' => ['label' => 'Assigned to', 'type' => 'select', 'blank' => 'Anyone', 'options' => Lookup::people()],
						'status' => ['label' => 'Status', 'type' => 'select', 'options' => ['todo' => 'To do', 'doing' => 'In progress', 'done' => 'Done'],
							'help' => $hasSubs ? 'Done ticks all its sub-jobs; it ticks itself when they are all done.' : null],
						'due_date' => ['label' => 'Due', 'type' => 'date'],
					];
				},
				'defaults' => fn () => ['status' => 'todo'],
				// Sub-jobs, below the form when editing (add them the same way as on the list).
				'below' => fn (array $row) => partial('jobs/_subjobs', ['job' => $row]),
				'after_save' => function (string $id, array $data, ?array $row): void {
					$job = scope()->find('jobs', $id);
					// A heading's status carries to its sub-jobs; a sub-job's moves its heading.
					if ($row && ($row['status'] === 'done') !== ($job['status'] === 'done')) {
						\RaceWorks\Jobs::setDone(scope(), $job, $job['status'] === 'done');
					}
					foreach (array_unique(array_filter([$row['parent_id'] ?? null, $job['parent_id']])) as $parentId) {
						\RaceWorks\Jobs::syncParent(scope(), $parentId);
					}
				},
				'after_delete' => function (array $row) {
					if ($row['parent_id']) {
						\RaceWorks\Jobs::syncParent(scope(), $row['parent_id']);
					}
					return '/job-lists/' . $row['list_id'];
				},
				'prepare' => function (array $data, ?array $row): array {
					if ($row === null) {
						// New jobs go at the end of their level.
						$data['sort_order'] = 10 + (int) scope()->value(
							'SELECT COALESCE(MAX(sort_order), 0) FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id <=> :parent',
							['list' => $data['list_id'] ?? '', 'parent' => $data['parent_id'] ?? null],
						);
					} elseif (($data['parent_id'] ?? null) !== $row['parent_id']) {
						// Moved under another heading (or back to the top): to the end there.
						$data['sort_order'] = 10 + (int) scope()->value(
							'SELECT COALESCE(MAX(sort_order), 0) FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id <=> :parent',
							['list' => $row['list_id'], 'parent' => $data['parent_id'] ?? null],
						);
					}
					// Keep "who finished it and when" in step with the status.
					if (($data['status'] ?? '') === 'done' && ($row === null || $row['status'] !== 'done')) {
						$data['done_at'] = gmdate('Y-m-d H:i:s');
						$data['done_by'] = \RaceWorks\Core\Auth::userId();
					} elseif (($data['status'] ?? '') !== 'done') {
						$data['done_at'] = null;
						$data['done_by'] = null;
					}
					return $data;
				},
				'trail' => fn (?array $row, ?array $parent) => [['Jobs', '/jobs'], [$parent['title'] ?? 'Job list', '/job-lists/' . ($parent['id'] ?? $row['list_id'] ?? '')]],
				'bulk' => [
					'done' => ['label' => 'Done', 'done' => 'marked done', 'columns' => ['status', 'done_at', 'done_by'], 'touches' => $jobFamily, 'group' => 'parent_id', 'after_undo' => $jobsResync,
						'run' => fn (Scope $s, array $row) => \RaceWorks\Jobs::setDone($s, $row, true)],
					'undone' => ['label' => 'Not done', 'done' => 'marked not done', 'columns' => ['status', 'done_at', 'done_by'], 'touches' => $jobFamily, 'group' => 'parent_id', 'after_undo' => $jobsResync,
						'run' => fn (Scope $s, array $row) => \RaceWorks\Jobs::setDone($s, $row, false)],
					'delete' => ['label' => 'Delete', 'done' => 'deleted', 'run' => 'delete', 'confirm' => true, 'kind' => 'danger'],
				],
			],

			// ── Checklist templates ────────────────────────────────────────────
			'checklist-templates' => [
				'table' => 'checklists',
				'label' => 'checklist template',
				'perm' => 'jobs.edit',
				'fields' => fn () => [
					'title' => ['label' => 'Name', 'required' => true, 'max' => 160, 'placeholder' => 'Between sessions — 718 Cayman'],
					'used_when' => self::usedWhenField(),
					'definition' => ['label' => 'Items', 'type' => 'textarea', 'required' => true, 'wide' => true, 'rows' => 30,
						'help' => '"## Section" starts a section; then one item per line. Add options after a bar: | note: 140 Nm   | input: mm   | input: mm | fields: FA 1, FA 2   | text   | choice: Save, Discard   | link: pumpout / fuel_next / tires_next / pressures_next / pitlane (these fill in the run sheets).'],
				],
				'defaults' => fn () => ['definition' => \RaceWorks\Checklist::WORK_LIST_718],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					if (!empty($data['definition']) && \RaceWorks\Checklist::parse($data['definition']) === []) {
						$errors['definition'] = 'No items found. Put one item per line.';
					}
					$data['is_template'] = 1;
					return $data;
				},
				'trail' => fn () => [['Jobs', '/jobs'], ['Checklists', '/checklists']],
			],

			// ── Setups ─────────────────────────────────────────────────────────
			'setup-templates' => [
				'table' => 'setup_templates',
				'label' => 'setup sheet template',
				'perm' => 'setups.edit',
				'fields' => fn () => [
					'name' => ['label' => 'Name', 'required' => true, 'max' => 120, 'placeholder' => 'GT4 Clubsport sheet'],
					'conditions' => ['label' => 'Measured with', 'max' => 255, 'wide' => true, 'placeholder' => 'No fuel (tank and pot drained), ARBs disconnected, driver weight in',
						'help' => 'Shown on every setup from this sheet, and the default for new ones.'],
					'definition' => ['label' => 'Fields', 'type' => 'textarea', 'required' => true, 'wide' => true, 'rows' => 26,
						'help' => '"## Section" starts a section. Then one field per line:  Label | unit | corners  (or axle, or leave blank for one value). Renaming a field starts a new history for it.'],
				],
				'defaults' => fn () => ['name' => 'Standard sheet', 'definition' => \RaceWorks\SetupSheet::DEFAULT_TEMPLATE],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					if (!empty($data['definition']) && \RaceWorks\SetupSheet::parse($data['definition']) === []) {
						$errors['definition'] = 'No fields found. Put one field per line, like "Camber | deg | corners".';
					}
					return $data;
				},
				'trail' => fn () => [['Setups', '/setups'], ['Templates', '/setups/templates']],
				'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM setups WHERE team_id = :team_id AND template_id = :id', ['id' => $row['id']]) > 0
					? 'Setups were recorded with this template, so it is kept for their history.' : null,
			],

			// ── Logistics ──────────────────────────────────────────────────────
			'links' => [
				'table' => 'event_links',
				'label' => 'link',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'fields' => fn () => [
					'label' => ['label' => 'Label', 'required' => true, 'max' => 120, 'placeholder' => 'Series Rule Book'],
					'link_text' => ['label' => 'Link text', 'max' => 160, 'placeholder' => '2026 WRL Rule Book'],
					'url' => ['label' => 'URL', 'type' => 'url', 'required' => true, 'max' => 500],
					'sort_order' => ['label' => 'Order', 'type' => 'int'],
				],
				'defaults' => fn () => ['sort_order' => 10],
				'prepare' => function (array $data): array {
					$data['sort_order'] ??= 10;
					return $data;
				},
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'blocks' => [
				'table' => 'text_blocks',
				'label' => 'text block',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events', 'optional' => true],
				'fields' => fn () => [
					'block_key' => ['label' => 'Section', 'type' => 'select', 'required' => true, 'options' => self::blockKeys()],
					'title' => ['label' => 'Heading', 'required' => true, 'max' => 120],
					'body' => ['label' => 'Text', 'type' => 'textarea', 'required' => true, 'wide' => true, 'rows' => 10,
						'help' => 'Blank line = new paragraph. Lines starting with "- " become bullets. **bold**'],
					'sort_order' => ['label' => 'Order', 'type' => 'int'],
				],
				'defaults' => fn ($parent, $request) => [
					'block_key' => $request->query('key') ?? 'attire',
					'title' => self::blockKeys()[$request->query('key') ?? 'attire'] ?? '',
					'sort_order' => 10,
				],
				'prepare' => function (array $data): array {
					$data['sort_order'] ??= 10;
					return $data;
				},
				'trail' => fn (?array $row, ?array $parent) => $parent ? $eventTrail('logistics', 'Logistics')($row, $parent) : [['Settings', '/settings'], ['Doc text', '/settings/blocks']],
			],

			'travel' => [
				'table' => 'travel_legs',
				'label' => 'travel leg',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'zone' => $eventZone,
				'fields' => fn () => [
					'mode' => ['label' => 'How', 'type' => 'select', 'options' => ['tow' => 'Truck & trailer', 'drive' => 'Drive', 'fly' => 'Flight', 'rental' => 'Rental car', 'shuttle' => 'Shuttle', 'other' => 'Other']],
					'title' => ['label' => 'Title', 'required' => true, 'max' => 160, 'placeholder' => 'Stacker truck & trailer to COTA'],
					'asset_id' => ['label' => 'Vehicle', 'type' => 'select', 'blank' => '—', 'options' => Lookup::assets(['truck', 'trailer', 'other'])],
					'people_text' => ['label' => 'Who', 'max' => 255, 'placeholder' => 'Randy, Samuel'],
					'from_place' => ['label' => 'From', 'max' => 160],
					'to_place' => ['label' => 'To', 'max' => 160],
					'depart_at' => ['label' => 'Departs', 'type' => 'datetime', 'help' => 'Track local time'],
					'arrive_at' => ['label' => 'Arrives', 'type' => 'datetime'],
					'carrier' => ['label' => 'Airline / company', 'max' => 80],
					'reference' => ['label' => 'Flight / confirmation #', 'max' => 80],
					'distance_km' => ['label' => 'Distance', 'type' => 'distance'],
					'is_tbd' => ['label' => 'Status', 'type' => 'checkbox', 'check_label' => 'Still to be decided (TBD)'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
				],
				'defaults' => fn () => ['mode' => 'tow'],
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'lodging' => [
				'table' => 'lodgings',
				'label' => 'lodging',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'zone' => $eventZone,
				'fields' => fn () => [
					'kind' => ['label' => 'Type', 'type' => 'select', 'options' => ['hotel' => 'Hotel', 'rental' => 'Rental house (Airbnb, VRBO)', 'camping' => 'Camping / RV', 'other' => 'Other']],
					'name' => ['label' => 'Name', 'required' => true, 'max' => 160],
					'address' => ['label' => 'Address', 'max' => 255, 'wide' => true],
					'check_in_at' => ['label' => 'Check-in', 'type' => 'datetime'],
					'check_out_at' => ['label' => 'Check-out', 'type' => 'datetime'],
					'drive_minutes_to_track' => ['label' => 'Drive to track', 'type' => 'int', 'unit' => 'minutes'],
					'confirmation' => ['label' => 'Confirmation #', 'max' => 80],
					'url' => ['label' => 'Listing / booking URL', 'type' => 'url', 'max' => 500],
					'photo_url' => ['label' => 'Photo', 'type' => 'upload'],
					'is_tbd' => ['label' => 'Status', 'type' => 'checkbox', 'check_label' => 'Still to be decided (TBD)'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true, 'help' => 'Shown in the event doc, e.g. "Everyone has their own bedroom"'],
				],
				'defaults' => fn () => ['kind' => 'hotel'],
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'guests' => [
				'table' => 'lodging_guests',
				'label' => 'room assignment',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'lodging_id', 'table' => 'lodgings'],
				'fields' => fn (?array $row, ?array $parent) => [
					'person_id' => ['label' => 'Person', 'type' => 'select', 'required' => true, 'blank' => 'Choose a person',
						'options' => Lookup::eventPeople($parent['event_id']) ?: Lookup::people()],
					'room' => ['label' => 'Room', 'max' => 60, 'placeholder' => 'Bedroom 2'],
				],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$exists = scope()->value(
						'SELECT id FROM lodging_guests WHERE team_id = :team_id AND lodging_id = :lodging AND person_id = :person',
						['lodging' => $parent['id'], 'person' => $data['person_id'] ?? ''],
					);
					if ($exists && $exists !== ($row['id'] ?? null)) {
						$errors['person_id'] = 'That person already has a room here.';
					}
					return $data;
				},
				'trail' => fn (?array $row, ?array $parent) => $eventTrail('logistics', 'Logistics')(null, scope()->find('events', (string) ($parent['event_id'] ?? ''))),
			],

			'days' => [
				'table' => 'event_days',
				'label' => 'day',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'fields' => fn (?array $row, ?array $parent) => [
					'day_date' => ['label' => 'Date', 'type' => 'select', 'required' => true, 'options' => Lookup::eventDates($parent)],
					'title' => ['label' => 'Title', 'required' => true, 'max' => 160, 'placeholder' => 'Max Track Time, Load-in, Tech & Registration'],
				],
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'schedule' => [
				'table' => 'schedule_items',
				'label' => 'schedule item',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'zone' => $eventZone,
				'fields' => fn (?array $row, ?array $parent) => [
					'starts_at' => ['label' => 'Starts', 'type' => 'datetime', 'required' => true, 'help' => 'Track local time'],
					'ends_at' => ['label' => 'Ends', 'type' => 'datetime'],
					'title' => ['label' => 'What', 'required' => true, 'max' => 200, 'placeholder' => 'Mandatory drivers & managers meeting'],
					'location' => ['label' => 'Where', 'max' => 120, 'placeholder' => 'Suite 205'],
					'is_internal' => ['label' => 'Internal', 'type' => 'checkbox', 'check_label' => 'Team-internal (not the series schedule)'],
					'is_highlight' => ['label' => 'Highlight', 'type' => 'checkbox', 'check_label' => 'Bold in the event doc'],
					'entry_id' => ['label' => 'Car', 'type' => 'select', 'blank' => 'All cars', 'options' => $parent ? Lookup::entries($parent['id']) : [],
						'help' => "For a car's own sessions when cars run in different classes or times"],
					'on_clock' => ['label' => 'Pit clock', 'type' => 'checkbox', 'check_label' => 'Count down to this on the pit clock (and to its end, if it has one)'],
					'notes' => ['label' => 'Notes', 'max' => 255, 'wide' => true],
				],
				'defaults' => fn (?array $parent) => ['on_clock' => 0, 'is_internal' => 1, 'starts_at' => Time::toUtc(($parent['start_date'] ?? date('Y-m-d')) . 'T08:00', Lookup::eventZone($parent))],
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'meals' => [
				'table' => 'meals',
				'label' => 'meal',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'fields' => fn (?array $row, ?array $parent) => [
					'day_date' => ['label' => 'Day', 'type' => 'select', 'required' => true, 'options' => Lookup::eventDates($parent)],
					'slot' => ['label' => 'Meal', 'type' => 'select', 'required' => true, 'options' => ['breakfast' => 'Breakfast', 'lunch' => 'Lunch', 'dinner' => 'Dinner', 'snacks' => 'Snacks']],
					'time_text' => ['label' => 'Time', 'max' => 40, 'placeholder' => '12:00 PM – 1:00 PM'],
					'description' => ['label' => 'What / where', 'max' => 255, 'placeholder' => 'Catered lunch'],
					'location' => ['label' => 'Location', 'max' => 120, 'placeholder' => 'Suite 205'],
					'is_tbd' => ['label' => 'Status', 'type' => 'checkbox', 'check_label' => 'Still to be decided (TBD)'],
				],
				'defaults' => fn (?array $parent, $request) => ['day_date' => $request->query('day'), 'slot' => $request->query('slot') ?? 'lunch'],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$exists = scope()->value(
						'SELECT id FROM meals WHERE team_id = :team_id AND event_id = :event AND day_date = :day AND slot = :slot',
						['event' => $parent['id'], 'day' => $data['day_date'] ?? '', 'slot' => $data['slot'] ?? ''],
					);
					if ($exists && $exists !== ($row['id'] ?? null)) {
						$errors['slot'] = 'That meal already exists for this day — edit it instead.';
					}
					return $data;
				},
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			// ── Strategy ───────────────────────────────────────────────────────
			'plans' => [
				'table' => 'strategy_plans',
				'label' => 'run sheet',
				'perm' => 'strategy.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'zone' => $eventZone,
				'fields' => fn (?array $row, ?array $parent) => [
					'mode' => ['label' => 'Mode', 'type' => 'select', 'required' => true,
						'options' => ['practice' => 'Practice / testing', 'qualifying' => 'Qualifying', 'race' => 'Race'],
						'help' => 'Practice: laps and fuel burn, stops record setup changes and tire readings. Qualifying: fuel left, time left and best lap up front. Race: stints, stop windows and the forecast.'],
					'name' => ['label' => 'Name', 'required' => true, 'max' => 80, 'placeholder' => 'Race 1'],
					'entry_id' => ['label' => 'Car', 'type' => 'select', 'blank' => '—', 'options' => Lookup::entries($parent['id'])],
					'race_start_at' => ['label' => 'Start (green flag)', 'type' => 'datetime', 'help' => 'Track local time'],
					'race_length_ms' => ['label' => 'Session length', 'type' => 'duration', 'required' => true, 'hours' => true, 'placeholder' => '8:00:00'],
					'track_length_km' => ['label' => 'Track length', 'type' => 'distance', 'decimals' => 3],
					'target_lap_ms' => ['label' => 'Target lap time', 'type' => 'duration', 'placeholder' => '1:35.500',
						'help' => 'Blank = the event\'s target lap time (Edit event).'],
					'tank_capacity_l' => ['label' => 'Usable fuel capacity', 'type' => 'fuel',
						'help' => 'Blank = the car\'s (Garage → the car → Edit).'],
					'reserve_l' => ['label' => 'Reserve', 'type' => 'fuel', 'help' => 'Fuel you never plan to use'],
					'start_fuel_l' => ['label' => 'Fuel in car at start', 'type' => 'fuel', 'help' => 'Blank = full tank'],
					'transit_fuel_l' => ['label' => 'Transit + warm-up fuel', 'type' => 'fuel', 'help' => 'Out lap, grid and formation: added to the fuel plan before the laps. Practice / qualifying / sprint.'],
					'intended_laps' => ['label' => 'Intended laps', 'type' => 'int', 'help' => 'Laps you plan to run; the fuel plan works out the fuel for them. Leave blank for the most the session allows (length ÷ regular lap, rounded up).'],
					'fuel_per_lap_l' => ['label' => 'Fuel per green lap', 'type' => 'fuel', 'required' => true, 'decimals' => 3, 'help' => "At a new event this starts from the car's last fuel per distance × this track's length."],
					'fuel_per_lap_caution_l' => ['label' => 'Fuel per yellow lap', 'type' => 'fuel', 'decimals' => 3, 'help' => 'Blank = same as green'],
					'fuel_per_lap_pace_l' => ['label' => 'Fuel per pace lap', 'type' => 'fuel', 'decimals' => 3, 'help' => 'Blank = same as yellow'],
					'fuel_per_lap_save_l' => ['label' => 'Fuel per fuel-save lap', 'type' => 'fuel', 'decimals' => 3, 'help' => 'Blank = same as green. Drivers can have their own rates (strategy page).'],
					'full_fill_seconds' => ['label' => 'Fuel rig: time to fill an empty tank', 'type' => 'decimal', 'unit' => 'seconds', 'help' => 'The BOP fuel time. Sets the rig\'s refuel rate and the time a stop costs' . (($parent['fueling'] ?? 'rig') === 'jugs' ? '; with jugs it still sets the stop cost.' : '.')],
				] + (($parent['fueling'] ?? 'rig') === 'jugs' ? [
					'jug_fill_l' => ['label' => 'Fuel per jug', 'type' => 'fuel', 'decimals' => 2,
						'help' => 'What a prepared jug holds, for jugs-to-full. Blank = average measured at the latest weighed stop (22 L until then).'],
				] : []) + [
					'required_stops' => ['label' => 'Required pit stops', 'type' => 'int'],
					'min_stop_ms' => ['label' => 'Minimum stop time', 'type' => 'duration', 'placeholder' => '2:30'],
					'pit_lane_ms' => ['label' => 'Pit lane time loss', 'type' => 'duration', 'placeholder' => '0:35'],
					'min_drive_ms' => ['label' => 'Minimum drive time per stint', 'type' => 'duration', 'hours' => true, 'placeholder' => '0:40:00'],
					'max_stint_ms' => ['label' => 'Maximum stint length', 'type' => 'duration', 'hours' => true, 'placeholder' => '1:00:00'],
					'stint_rule_text' => ['label' => 'Stint rule (note)', 'max' => 80, 'placeholder' => '40–60 min'],
					'max_drive_ms' => ['label' => 'Maximum drive time per driver', 'type' => 'duration', 'hours' => true, 'placeholder' => '3:00:00',
						'help' => 'Longest one driver may stay in the car, fuel stops included (WRL: 3:00:00). Blank = no limit.'],
					'drive_warn_ms' => ['label' => 'Drive time: amber from', 'type' => 'duration', 'hours' => true, 'placeholder' => '0:30:00',
						'help' => 'Driver time turns amber this long before the maximum. Blank = 30 min'],
					'fuel_warn_l' => ['label' => 'Fuel left: yellow below', 'type' => 'fuel', 'placeholder' => '20', 'help' => 'Green above this. Blank = 20 L'],
					'fuel_danger_l' => ['label' => 'Fuel left: red from', 'type' => 'fuel', 'placeholder' => '10', 'help' => 'Shades from yellow to red between this and 0. Blank = 10 L'],
					'laps_warn' => ['label' => 'Laps to reserve: yellow below', 'type' => 'decimal', 'placeholder' => '10', 'help' => 'Blank = 10 laps'],
					'laps_danger' => ['label' => 'Laps to reserve: red from', 'type' => 'decimal', 'placeholder' => '5', 'help' => 'Blank = 5 laps'],
					'caution_lap_factor' => ['label' => 'Caution: lap time factor', 'type' => 'decimal', 'placeholder' => '1.4', 'help' => 'For the time-to-stop estimate under caution when this sheet has no yellow laps yet: a yellow lap takes this many times a green lap. Blank = 1.4'],
					'caution_fuel_factor' => ['label' => 'Caution: fuel factor', 'type' => 'decimal', 'placeholder' => '0.5', 'help' => 'A yellow lap uses this share of a green lap\'s fuel (when no yellow rate is set above). Blank = 0.5'],
					'caution_laps' => ['label' => 'Caution: laps assumed to last', 'type' => 'int', 'placeholder' => '3', 'help' => 'The time-to-stop estimate under caution assumes the caution lasts this many more laps, then green. A caution that has run longer is assumed to last 1 more. Blank = 3'],
					'tire_base_tire_c' => ['label' => 'Tires: baseline tire temp', 'type' => 'temp', 'placeholder' => '87',
						'help' => 'The tire temperature the baseline pressures are defined at. The tire pressure panel corrects the start pressure by 0.06 psi per °F away from it.'],
					'tire_base_track_c' => ['label' => 'Tires: base track temp', 'type' => 'temp', 'placeholder' => '87',
						'help' => 'Track temperature the baseline is defined at: 1 psi lower start per 20 °F hotter track.'],
					'cold_min_front_kpa' => ['label' => 'Legal min cold, front', 'type' => 'pressure'],
					'cold_min_rear_kpa' => ['label' => 'Legal min cold, rear', 'type' => 'pressure'],
					'hot_min_kpa' => ['label' => 'Legal min hot', 'type' => 'pressure'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
				],
				'defaults' => function (?array $parent, $request = null) {
					// Mode from ?mode= (the "New run sheet" links can pass it), else race.
					$mode = $request ? (string) $request->query('mode', '') : '';
					$length = $parent['layout_id']
						? scope()->value('SELECT length_km FROM track_layouts WHERE id = :id AND team_id = :team_id', ['id' => $parent['layout_id']])
						: null;
					$entries = Lookup::entries($parent['id']);
					// Tire method settings carry over from this event's latest run sheet;
					// legal minimums otherwise come from the event's series rules.
					$prev = scope()->one(
						'SELECT tire_base_tire_c, tire_base_track_c, cold_min_front_kpa, cold_min_rear_kpa, hot_min_kpa FROM strategy_plans
						 WHERE team_id = :team_id AND event_id = :event ORDER BY created_at DESC LIMIT 1',
						['event' => $parent['id']],
					) ?: [];
					$rules = $parent['series_id'] ? scope()->one(
						'SELECT cold_min_front_kpa, cold_min_rear_kpa, hot_min_kpa FROM series WHERE team_id = :team_id AND id = :id',
						['id' => $parent['series_id']],
					) : null;
					foreach (['cold_min_front_kpa', 'cold_min_rear_kpa', 'hot_min_kpa'] as $k) {
						if (($prev[$k] ?? null) === null && ($rules[$k] ?? null) !== null) {
							$prev[$k] = $rules[$k];
						}
					}
					// First run sheet of the event: start fuel per lap from the car's
					// most recent fuel per km elsewhere × this track's length.
					$fuelEstimate = [];
					$hasSheet = scope()->value('SELECT 1 FROM strategy_plans WHERE team_id = :team_id AND event_id = :event LIMIT 1', ['event' => $parent['id']]);
					$entryId = array_key_first($entries);
					if (!$hasSheet && $entryId && $length) {
						$assetId = scope()->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $entryId]);
						$history = $assetId ? \RaceWorks\Controllers\StrategyController::carHistory((string) $assetId) : [];
						unset($history[$parent['id']]);
						$perKm = null;
						foreach ($history as $h) {
							$perKm = $h['fuel_per_km_l'] ?? $perKm;   // in event order: the latest wins
						}
						if ($perKm) {
							$fuelEstimate['fuel_per_lap_l'] = round($perKm * (float) $length, 3);
						}
					}
					// The car's tank and the event's target lap (src/RunSheetDefaults.php).
					$basics = new \RaceWorks\RunSheetDefaults(scope());
					$fromSettings = array_filter([
						'tank_capacity_l' => $basics->tankForForm($entries),
						'target_lap_ms' => $basics->lapForEvent($parent['id']),
					], fn ($v) => $v !== null);
					return $prev + $fuelEstimate + $fromSettings + [
						'mode' => in_array($mode, ['practice', 'qualifying', 'race'], true) ? $mode : 'race',
						'entry_id' => array_key_first($entries),
						'track_length_km' => $length,
						'race_length_ms' => 7_200_000,
						'required_stops' => 0,
					];
				},
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$data['reserve_l'] ??= 0;
					$data['required_stops'] ??= 0;
					// Blank tank or target lap: the car's and the event's.
					return (new \RaceWorks\RunSheetDefaults(scope()))->fill($data, (string) ($row['event_id'] ?? $parent['id'] ?? ''), $errors);
				},
				'after_save' => function (string $id, array $data, ?array $row): void {
					if ($row !== null) {
						// A person's save: a window saving after it merges against these values (Concurrency).
						scope()->update('strategy_plans', $id, \RaceWorks\Concurrency::stamp($row, \RaceWorks\Concurrency::changedPaths(array_intersect_key($row, $data), $data)), false);
						\RaceWorks\Plans::touch(scope(), $id);
						// Name, mode, start or car changed: its session follows.
						\RaceWorks\Controllers\StrategyController::syncTrackSession(scope(), scope()->find('strategy_plans', $id));
					}
				},
				'trail' => fn (?array $row, ?array $parent) => array_merge($eventTrail('strategy', 'Run sheets')($row, $parent), $row ? [[$row['name'], '/strategy/' . $row['id']]] : []),
				'after_delete' => fn (array $row) => '/events/' . $row['event_id'] . '/strategy',
			],
		];
	}

	/** Sections a text block can fill in the event doc. */
	public static function blockKeys(): array {
		return [
			'attire' => 'Attire',
			'safety' => 'Personal safety gear',
			'weather' => 'Weather',
			'travel' => 'Travel notes',
			'food' => 'Food & drinks',
			'general' => 'Other notes',
		];
	}

	/** Helpful for tests and docs: which permission a resource needs. */
	/** When a list is used (migration 058): what the dashboard shows it for. */
	public const USED_WHEN = [
		'planning' => 'Before the event (planning)',
		'track' => 'At the track (race day)',
		'post' => 'After the race',
	];

	/** The "When used" field shared by job lists and checklist templates. */
	public static function usedWhenField(): array {
		return ['label' => 'When used', 'type' => 'select', 'blank' => 'Any time (not on the dashboard)', 'options' => self::USED_WHEN,
			'help' => 'Puts the list on the dashboard at that time. Lists started from a template take its setting.'];
	}

	public static function permFor(string $name): string {
		return self::get($name)['perm'] ?? 'core.edit';
	}

	public static function permissionLabel(string $name): string {
		return Perm::DESCRIPTIONS[self::permFor($name)] ?? '';
	}

	/** Unit helper used by templates showing plan values. */
	public static function fuel(?float $litres): string {
		if ($litres === null) {
			return '';
		}
		return number_format((float) Units::litresTo($litres, fuel_unit()), 2) . ' ' . fuel_unit();
	}
}
