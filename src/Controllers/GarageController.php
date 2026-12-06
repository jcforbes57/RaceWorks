<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Form;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Garage;
use RaceWorks\Lookup;
use RaceWorks\PartNaming;

/**
 * Garage: serialized parts, sets, installs and wear readings.
 * The calculations (distance, location, latest wear) live in src/Garage.php.
 */
final class GarageController {
	private const STATUSES = ['active' => 'In use & spares', 'installed' => 'On a car', 'spare' => 'Spares', 'retired' => 'Retired', 'all' => 'All'];

	// ── Lists ─────────────────────────────────────────────────────────────────

	public function index(Request $request): string {
		$type = $request->str('type');
		$status = $request->str('status') ?: 'active';
		$status = isset(self::STATUSES[$status]) ? $status : 'active';
		$q = $request->str('q');

		$where = '';
		$params = [];
		if ($type !== '') {
			$where .= ' AND p.part_type_id = :type';
			$params['type'] = $type;
		}
		if ($q !== '') {
			$where .= ' AND (p.serial LIKE :q OR p.brand LIKE :q OR p.model LIKE :q OR p.size LIKE :q)';
			$params['q'] = '%' . $q . '%';
		}
		if ($status === 'retired') {
			$where .= ' AND p.retired_on IS NOT NULL';
		} elseif ($status !== 'all') {
			$where .= ' AND p.retired_on IS NULL';
		}
		$parts = Garage::make()->parts($where, $params);
		if (in_array($status, ['installed', 'spare'], true)) {
			$parts = array_values(array_filter($parts, fn ($p) => $p['status'] === $status));
		}
		return view('garage/index', [
			'title' => 'Garage',
			'nav' => 'garage',
			'parts' => $parts,
			'types' => Lookup::partTypes(),
			'type' => $type,
			'status' => $status,
			'statuses' => self::STATUSES,
			'q' => $q,
		]);
	}

	public function types(Request $request): string {
		return view('garage/types', [
			'title' => 'Part types',
			'nav' => 'garage',
			'types' => scope()->all(
				'SELECT pt.*, (SELECT COUNT(*) FROM parts p WHERE p.part_type_id = pt.id AND p.retired_on IS NULL) AS active_count
				 FROM part_types pt WHERE pt.team_id = :team_id ORDER BY pt.sort_order, pt.name'
			),
		]);
	}

	/** The fuel jug register: number, size, dry weight. */
	public function jugs(Request $request): string {
		return view('garage/jugs', [
			'title' => 'Fuel jugs',
			'nav' => 'garage',
			'jugs' => scope()->all(
				'SELECT j.*, (SELECT COUNT(*) FROM fuel_stop_jugs w WHERE w.jug_id = j.id) AS weighings
				 FROM fuel_jugs j WHERE j.team_id = :team_id ORDER BY j.is_active DESC, j.sort_order, j.label + 0, j.label'
			),
		]);
	}

	private const SET_STATUSES = ['active' => 'In use', 'retired' => 'Retired', 'all' => 'All'];

	public function sets(Request $request): string {
		$type = $request->str('type');
		$status = $request->str('status') ?: 'active';
		$status = isset(self::SET_STATUSES[$status]) ? $status : 'active';
		$where = '';
		$params = [];
		if ($type !== '') {
			$where .= ' AND ps.part_type_id = :type';
			$params['type'] = $type;
		}
		if ($status !== 'all') {
			$where .= $status === 'retired' ? ' AND ps.retired_on IS NOT NULL' : ' AND ps.retired_on IS NULL';
		}
		$sets = scope()->all(
			"SELECT ps.*, pt.name AS type_name, pt.category FROM part_sets ps JOIN part_types pt ON pt.id = ps.part_type_id
			 WHERE ps.team_id = :team_id {$where} ORDER BY ps.retired_on IS NOT NULL, pt.sort_order, ps.axle, ps.name",
			$params,
		);
		$members = scope()->all('SELECT set_id, part_id FROM part_set_members WHERE team_id = :team_id AND left_at IS NULL');
		$garage = Garage::make();
		$parts = array_column($garage->decorate(scope()->all(
			'SELECT p.*, pt.name AS type_name, pt.category, pt.life_km AS type_life_km, pt.min_wear_mm, pt.positions
			 FROM parts p JOIN part_types pt ON pt.id = p.part_type_id
			 WHERE p.team_id = :team_id AND p.id IN (SELECT part_id FROM part_set_members WHERE team_id = :team_id AND left_at IS NULL)'
		)), null, 'id');
		$bySet = [];
		foreach ($members as $m) {
			if (isset($parts[$m['part_id']])) {
				$bySet[$m['set_id']][] = $parts[$m['part_id']];
			}
		}
		return view('garage/sets', [
			'title' => 'Sets',
			'nav' => 'garage',
			'sets' => $sets,
			'bySet' => $bySet,
			'types' => Lookup::partTypes(),
			'type' => $type,
			'status' => $status,
			'statuses' => self::SET_STATUSES,
		]);
	}

	// ── One part ──────────────────────────────────────────────────────────────

	public function part(Request $request, string $id): string {
		$garage = Garage::make();
		$rows = $garage->parts('AND p.id = :id', ['id' => $id]);
		if (!$rows) {
			throw new HttpException(404);
		}
		$part = $rows[0];

		$installs = scope()->all(
			'SELECT i.*, a.nickname,
				(SELECT COUNT(*) FROM track_sessions s
				 WHERE s.team_id = i.team_id AND s.asset_id = i.asset_id AND s.starts_at >= i.installed_at
				 AND (i.removed_at IS NULL OR s.starts_at < i.removed_at)) AS sessions,
				0 AS km
			 FROM installations i JOIN assets a ON a.id = i.asset_id
			 WHERE i.team_id = :team_id AND i.part_id = :part ORDER BY i.installed_at DESC',
			['part' => $id],
		);

		// Each install's distance: the car's odometer when it came off (or now)
		// minus when it went on.
		foreach ($installs as &$i) {
			$i['km'] = $garage->odometer()->between($i['asset_id'], $i['installed_at'], $i['removed_at']);
		}
		unset($i);
		$readings = scope()->all(
			'SELECT w.*, s.name AS session_name, s.kind AS session_kind FROM wear_readings w
			 LEFT JOIN track_sessions s ON s.id = w.session_id
			 WHERE w.team_id = :team_id AND w.part_id = :part ORDER BY w.measured_at',
			['part' => $id],
		);
		// Distance the part had covered at the moment of each reading, so wear
		// can be plotted against distance and a wear rate worked out.
		foreach ($readings as &$r) {
			$r['km_at'] = (float) $part['initial_km'] + $garage->usage([$id], $r['measured_at'])[$id]['km'];
			$vals = array_filter([$r['inside_mm'], $r['center_mm'], $r['outside_mm']], fn ($v) => $v !== null);
			$r['avg_mm'] = $vals ? array_sum(array_map('floatval', $vals)) / count($vals) : null;
		}
		unset($r);

		$sets = scope()->all(
			'SELECT m.*, ps.name FROM part_set_members m JOIN part_sets ps ON ps.id = m.set_id
			 WHERE m.team_id = :team_id AND m.part_id = :part ORDER BY m.joined_at DESC',
			['part' => $id],
		);

		// Tires and wheels: what it's been mounted with, and what it could go on.
		$partnerCategory = ['tire' => 'wheel', 'wheel' => 'tire'][$part['category']] ?? null;
		$mounts = $partnerCategory ? scope()->all(
			'SELECT tm.*, p.serial AS partner_serial, p.id AS partner_id FROM tire_mounts tm
			 JOIN parts p ON p.id = IF(tm.tire_part_id = :id, tm.wheel_part_id, tm.tire_part_id)
			 WHERE tm.team_id = :team_id AND (tm.tire_part_id = :id OR tm.wheel_part_id = :id) ORDER BY tm.mounted_at DESC',
			['id' => $id],
		) : [];
		$mountCandidates = $partnerCategory ? array_values(array_filter(
			$garage->parts("AND p.retired_on IS NULL AND pt.category = :cat", ['cat' => $partnerCategory]),
			fn ($p) => $p['mount'] === null,
		)) : [];
		return view('garage/part', [
			'title' => $part['serial'],
			'nav' => 'garage',
			'part' => $part,
			'installs' => $installs,
			'readings' => $readings,
			'wearRate' => self::wearRate($readings),
			'sets' => $sets,
			'partnerCategory' => $partnerCategory,
			'mounts' => $mounts,
			'mountCandidates' => $mountCandidates,
		]);
	}

	/**
	 * Average wear per 100 distance units between the first and latest
	 * readings, or null without two readings far enough apart.
	 * @return array{per100_mm: float, distance: float}|null
	 */
	public static function wearRate(array $readings): ?array {
		$valid = array_values(array_filter($readings, fn ($r) => $r['avg_mm'] !== null));
		if (count($valid) < 2) {
			return null;
		}
		$first = $valid[0];
		$last = $valid[count($valid) - 1];
		$distance = Units::kmTo($last['km_at'] - $first['km_at'], distance_unit());
		if ($distance < 1) {
			return null;
		}
		$wornMm = $first['avg_mm'] - $last['avg_mm'];
		return ['per100_mm' => $wornMm / $distance * 100, 'distance' => $distance];
	}

	// ── Sets ──────────────────────────────────────────────────────────────────

	public function set(Request $request, string $id): string {
		$set = scope()->findOrFail('part_sets', $id);
		$type = scope()->findOrFail('part_types', $set['part_type_id']);
		$garage = Garage::make();
		$members = scope()->all(
			'SELECT m.* FROM part_set_members m WHERE m.team_id = :team_id AND m.set_id = :set AND m.left_at IS NULL ORDER BY m.slot',
			['set' => $id],
		);
		$parts = array_column($garage->parts('AND p.id IN (SELECT part_id FROM part_set_members WHERE team_id = :team_id AND set_id = :set AND left_at IS NULL)', ['set' => $id]), null, 'id');
		$history = scope()->all(
			'SELECT m.*, p.serial FROM part_set_members m JOIN parts p ON p.id = m.part_id
			 WHERE m.team_id = :team_id AND m.set_id = :set AND m.left_at IS NOT NULL ORDER BY m.left_at DESC',
			['set' => $id],
		);
		$candidates = array_values(array_filter(
			$garage->parts('AND p.retired_on IS NULL AND p.part_type_id = :type', ['type' => $set['part_type_id']]),
			fn ($p) => $p['set'] === null,
		));
		$positions = Garage::setPositions($type, $set['axle']);
		$used = array_column($members, 'slot');
		// Tire set ↔ wheel set: the sets this one could be mounted with.
		$partnerCategory = ['tire' => 'wheel', 'wheel' => 'tire'][$type['category']] ?? null;
		$partnerSets = $partnerCategory ? scope()->all(
			'SELECT ps.id, ps.name FROM part_sets ps JOIN part_types pt ON pt.id = ps.part_type_id
			 WHERE ps.team_id = :team_id AND pt.category = :cat AND ps.retired_on IS NULL ORDER BY ps.name',
			['cat' => $partnerCategory],
		) : [];
		return view('garage/set', [
			'title' => $set['name'],
			'nav' => 'garage',
			'set' => $set,
			'type' => $type,
			'members' => $members,
			'parts' => $parts,
			'history' => $history,
			'candidates' => $candidates,
			'freeSlots' => array_values(array_diff($positions, $used)),
			'positions' => $positions,
			'partnerCategory' => $partnerCategory,
			'partnerSets' => $partnerSets,
			// Pressure history: practice runs on any tire now in this set.
			'pressureRuns' => $type['category'] === 'tire' ? \RaceWorks\RunSheetTires::pressureHistory(scope(), array_column($members, 'part_id')) : [],
		]);
	}

	public function addMember(Request $request, string $id): Response {
		$set = scope()->findOrFail('part_sets', $id);
		$part = scope()->findOrFail('parts', $request->str('part_id'));
		if ($part['part_type_id'] !== $set['part_type_id']) {
			flash('That part is a different type from this set.', 'error');
			return redirect('/sets/' . $id);
		}
		$slot = strtoupper(mb_substr($request->str('slot'), 0, 10)) ?: null;
		$type = scope()->findOrFail('part_types', $set['part_type_id']);
		if ($slot !== null && !in_array($slot, Garage::setPositions($type, $set['axle']), true)) {
			flash($set['name'] . ' is a ' . $set['axle'] . ' axle set: ' . $slot . ' is on the other axle.', 'error');
			return redirect('/sets/' . $id);
		}
		$now = Time::nowUtc();
		scope()->transaction(function ($s) use ($part, $set, $slot, $now) {
			// A part belongs to one set at a time: leaving the old set is recorded, not erased.
			$s->execute(
				'UPDATE part_set_members SET left_at = :now, updated_at = :now WHERE team_id = :team_id AND part_id = :part AND left_at IS NULL',
				['now' => $now, 'part' => $part['id']],
			);
			$s->insert('part_set_members', ['set_id' => $set['id'], 'part_id' => $part['id'], 'slot' => $slot, 'joined_at' => $now]);
		});
		flash($part['serial'] . ' added to ' . $set['name'] . '.');
		return redirect('/sets/' . $id);
	}

	public function removeMember(Request $request, string $id, string $memberId): Response {
		$member = scope()->findOrFail('part_set_members', $memberId);
		if ($member['set_id'] !== $id) {
			throw new HttpException(404);
		}
		scope()->update('part_set_members', $memberId, ['left_at' => Time::nowUtc()]);
		flash('Removed from the set.');
		return redirect('/sets/' . $id);
	}

	// ── Tires on wheels ───────────────────────────────────────────────────────

	/**
	 * Mount this tire set on a wheel set (or this wheel set under a tire
	 * set), corner by corner: the tire in slot FL goes on the wheel in FL.
	 */
	public function mountSet(Request $request, string $id): Response {
		$set = scope()->findOrFail('part_sets', $id);
		$other = scope()->findOrFail('part_sets', $request->str('partner_set_id'));
		$cat = fn ($sid) => scope()->value('SELECT pt.category FROM part_sets ps JOIN part_types pt ON pt.id = ps.part_type_id WHERE ps.id = :id AND ps.team_id = :team_id', ['id' => $sid]);
		$cats = [$cat($set['id']), $cat($other['id'])];
		sort($cats);
		if ($cats !== ['tire', 'wheel']) {
			flash('Tires mount on wheels: pick a wheel set for a tire set, or a tire set for a wheel set.', 'error');
			return redirect('/sets/' . $id);
		}
		[$tireSet, $wheelSet] = $cat($set['id']) === 'tire' ? [$set, $other] : [$other, $set];
		$slots = fn ($sid) => array_column(scope()->all('SELECT part_id, slot FROM part_set_members WHERE team_id = :team_id AND set_id = :set AND left_at IS NULL', ['set' => $sid]), 'part_id', 'slot');
		$tires = $slots($tireSet['id']);
		$wheels = $slots($wheelSet['id']);
		$at = Time::toUtc($request->str('mounted_at'), tz()) ?? Time::nowUtc();
		$pairs = [];
		foreach ($tires as $slot => $tireId) {
			if ($slot !== '' && isset($wheels[$slot])) {
				$pairs[$slot] = [$tireId, $wheels[$slot]];
			}
		}
		$order = array_flip(['FL', 'FR', 'RL', 'RR']);
		uksort($pairs, fn ($a, $b) => [$order[$a] ?? 9, $a] <=> [$order[$b] ?? 9, $b]);
		scope()->transaction(function ($s) use ($pairs, $at) {
			foreach ($pairs as [$tireId, $wheelId]) {
				self::mountPair($s, $tireId, $wheelId, $at);
			}
		});
		$skipped = array_values(array_diff(array_unique(array_merge(array_keys($tires), array_keys($wheels))), array_keys($pairs)));
		flash($pairs
			? $tireSet['name'] . ' mounted on ' . $wheelSet['name'] . ' (' . implode(', ', array_keys($pairs)) . ').' . ($skipped ? ' Not paired: ' . implode(', ', $skipped) . ' (no part in that slot on one side).' : '')
			: 'Nothing mounted: the two sets have no slots in common.', $pairs ? 'ok' : 'error');
		return redirect('/sets/' . $id);
	}

	/** Take every tire in this set off its wheel (or every tire off this set's wheels). */
	public function dismountSet(Request $request, string $id): Response {
		scope()->findOrFail('part_sets', $id);
		$at = Time::toUtc($request->str('dismounted_at'), tz()) ?? Time::nowUtc();
		$n = scope()->execute(
			'UPDATE tire_mounts SET dismounted_at = :at, updated_at = :at WHERE team_id = :team_id AND dismounted_at IS NULL
			 AND (tire_part_id IN (SELECT part_id FROM part_set_members WHERE team_id = :team_id AND set_id = :set AND left_at IS NULL)
			  OR wheel_part_id IN (SELECT part_id FROM part_set_members WHERE team_id = :team_id AND set_id = :set AND left_at IS NULL))',
			['at' => $at, 'set' => $id],
		);
		flash($n ? plural($n, 'tire') . ' dismounted.' : 'Nothing was mounted.');
		return redirect('/sets/' . $id);
	}

	/** One tire onto one wheel (from either part's page). */
	public function mountPart(Request $request, string $id): Response {
		$part = scope()->findOrFail('parts', $id);
		$other = scope()->findOrFail('parts', $request->str('partner_part_id'));
		$cat = fn ($p) => scope()->value('SELECT category FROM part_types WHERE id = :id AND team_id = :team_id', ['id' => $p['part_type_id']]);
		$pair = [$cat($part) => $part, $cat($other) => $other];
		if (!isset($pair['tire'], $pair['wheel'])) {
			flash('A tire mounts on a wheel.', 'error');
			return redirect('/parts/' . $id);
		}
		$at = Time::toUtc($request->str('mounted_at'), tz()) ?? Time::nowUtc();
		scope()->transaction(fn ($s) => self::mountPair($s, $pair['tire']['id'], $pair['wheel']['id'], $at));
		flash($pair['tire']['serial'] . ' mounted on ' . $pair['wheel']['serial'] . '.');
		return redirect('/parts/' . $id);
	}

	public function dismountPart(Request $request, string $id): Response {
		scope()->findOrFail('parts', $id);
		$n = scope()->execute(
			'UPDATE tire_mounts SET dismounted_at = :at, updated_at = :at WHERE team_id = :team_id AND dismounted_at IS NULL AND (tire_part_id = :id OR wheel_part_id = :id)',
			['at' => Time::nowUtc(), 'id' => $id],
		);
		flash($n ? 'Dismounted.' : 'Nothing was mounted.');
		return redirect('/parts/' . $id);
	}

	/**
	 * A tire goes on a wheel: whatever either was mounted with before is
	 * dismounted at the same moment (history is kept, not erased).
	 */
	private static function mountPair(\RaceWorks\Core\Scope $s, string $tireId, string $wheelId, string $at): void {
		$current = $s->one('SELECT id FROM tire_mounts WHERE team_id = :team_id AND tire_part_id = :t AND wheel_part_id = :w AND dismounted_at IS NULL', ['t' => $tireId, 'w' => $wheelId]);
		if (!$current) {
			$s->execute(
				'UPDATE tire_mounts SET dismounted_at = :at, updated_at = :at WHERE team_id = :team_id AND dismounted_at IS NULL AND (tire_part_id = :t OR wheel_part_id = :w)',
				['at' => $at, 't' => $tireId, 'w' => $wheelId],
			);
			$s->insert('tire_mounts', ['tire_part_id' => $tireId, 'wheel_part_id' => $wheelId, 'mounted_at' => $at, 'created_by' => \RaceWorks\Core\Auth::userId()]);
		}
		// Already on a car (tires fitted before the team kept track of wheels):
		// the one that isn't fitted anywhere goes on at the same corner.
		$on = fn ($id) => $s->one('SELECT * FROM installations WHERE team_id = :team_id AND part_id = :id AND removed_at IS NULL', ['id' => $id]);
		$tireOn = $on($tireId);
		$wheelOn = $on($wheelId);
		if (($tireOn === null) !== ($wheelOn === null)) {
			$from = $tireOn ?? $wheelOn;
			$part = $s->find('parts', $tireOn ? $wheelId : $tireId);
			$asset = $s->find('assets', $from['asset_id']);
			if ($part && $asset && $part['retired_on'] === null) {
				self::installOne($s, $part, $asset, $from['position'], max($at, $from['installed_at']), 'Mounted with ' . ($tireOn ? 'its tire' : 'its wheel'));
			}
		}
	}

	// ── Bulk add ──────────────────────────────────────────────────────────────

	private function bulkFields(): array {
		return [
			'part_type_id' => ['label' => 'Type', 'type' => 'select', 'required' => true, 'options' => Lookup::partTypes()],
			'brand' => ['label' => 'Brand', 'max' => 60],
			'model' => ['label' => 'Model / compound', 'max' => 80],
			'size' => ['label' => 'Size', 'max' => 60],
			'purchased_on' => ['label' => 'Purchased', 'type' => 'date'],
			'cost' => ['label' => 'Cost each', 'type' => 'decimal', 'unit' => '$'],
			'vendor' => ['label' => 'Vendor', 'max' => 80],
			'axle' => ['label' => 'Axle', 'type' => 'select', 'blank' => '—', 'options' => ['front' => 'Front (FL, FR)', 'rear' => 'Rear (RL, RR)'],
				'help' => 'Brake pads and discs: sets are per axle, two parts each.'],
			'set_name' => ['label' => 'Also make a set named', 'max' => 60, 'placeholder' => 'Set 12', 'help' => 'Optional. Parts fill the set\'s positions in the order listed.'],
			'serials' => ['label' => 'Serial numbers', 'type' => 'textarea', 'wide' => true, 'rows' => 6, 'help' => 'One per line (or separated by commas). Or leave empty and name them from a pattern below.'],
			'pattern' => ['label' => 'Or name from a pattern', 'max' => 60, 'placeholder' => '18-R08-{S}{P}',
				'help' => '{N} running number ({NN} pads to 2 digits), {S} set number, {P} position number in the set (1–4, or 1–2 for an axle set), {POS} position (FL…).'],
			'make_sets' => ['label' => 'Group into sets (one per position)', 'type' => 'checkbox'],
			'set_pattern' => ['label' => 'Set names', 'max' => 60, 'placeholder' => '18-R08-S{S}', 'help' => 'With sets: how each set is named ({S} = set number).'],
			'how_many' => ['label' => 'How many', 'type' => 'int', 'help' => 'Sets when grouping into sets, otherwise parts.'],
			'first_no' => ['label' => 'First number', 'type' => 'int', 'placeholder' => '1', 'help' => 'Where {N} and {S} start.'],
		];
	}

	public function bulkForm(Request $request): string {
		$fields = $this->bulkFields();
		return view('garage/bulk', [
			'title' => 'Add parts',
			'nav' => 'garage',
			'fields' => $fields,
			'values' => ['part_type_id' => $request->query('type'), 'purchased_on' => Time::local(Time::nowUtc(), tz(), 'Y-m-d')],
			'errors' => [],
			'naming' => self::namingBoot(),
		]);
	}

	/**
	 * What the Add parts page suggests, per part type (public/js/garage-bulk.js):
	 * the next set name per axle, how corners are joined to it, the type's
	 * positions and whether it comes in axle sets.
	 */
	private static function namingBoot(): array {
		$suggest = PartNaming::suggestions(scope());
		$types = [];
		foreach (scope()->all('SELECT id, category, positions FROM part_types WHERE team_id = :team_id') as $t) {
			$types[$t['id']] = [
				'positions' => array_values(array_filter(array_map('trim', explode(',', (string) $t['positions'])))),
				'axleSets' => in_array($t['category'], Garage::AXLE_CATEGORIES, true),
			] + ($suggest[$t['id']] ?? ['sets' => [], 'joiner' => '']);
		}
		return $types;
	}

	public function bulkSave(Request $request): Response|string {
		$fields = $this->bulkFields();
		$errors = [];
		$data = Form::parse($fields, $request->allPost(), form_ctx(), $errors);
		$serials = array_values(array_unique(array_filter(array_map('trim', preg_split('/[\r\n,]+/', (string) ($data['serials'] ?? ''))))));
		$groups = [];   // serial => [set number, position index] when named from a pattern
		$type = scope()->find('part_types', (string) ($data['part_type_id'] ?? ''));
		$axleType = $type && in_array($type['category'], Garage::AXLE_CATEGORIES, true);
		$makingSets = !empty($data['set_name']) || !empty($data['make_sets']);
		if ($axleType && $makingSets && empty($data['axle'])) {
			$errors['axle'] = 'Brake pads and discs come in axle sets: choose front or rear.';
		}
		$axle = $axleType ? ($data['axle'] ?: null) : null;
		if (!$errors && !$serials && !empty($data['pattern'])) {
			$positions = $type ? Garage::setPositions($type, $axle) : ['FL', 'FR', 'RL', 'RR'];
			[$serials, $groups] = self::fromPattern((string) $data['pattern'], (int) ($data['how_many'] ?? 0), (int) ($data['first_no'] ?? 1) ?: 1, !empty($data['make_sets']), $positions);
			if (!$serials) {
				$errors['how_many'] = 'How many to add (1 to 200 parts).';
			}
		}
		if (!$errors && !$serials) {
			$errors['serials'] = 'Enter at least one serial number, or a pattern.';
		}
		$taken = [];
		foreach ($serials as $serial) {
			if (mb_strlen($serial) > 60) {
				$errors['serials'] = 'Serial numbers can be at most 60 characters.';
			}
			$exists = scope()->value(
				'SELECT id FROM parts WHERE team_id = :team_id AND part_type_id = :type AND serial = :serial',
				['type' => $data['part_type_id'] ?? '', 'serial' => $serial],
			);
			if ($exists) {
				$taken[] = $serial;
			}
		}
		if ($taken) {
			$errors['serials'] = 'Already in RaceWorks: ' . implode(', ', $taken);
		}
		if ($errors) {
			return view('garage/bulk', ['title' => 'Add parts', 'nav' => 'garage', 'fields' => $fields, 'values' => $request->allPost(), 'errors' => $errors, 'naming' => self::namingBoot()]);
		}

		$type = scope()->findOrFail('part_types', $data['part_type_id']);
		$positions = Garage::setPositions($type, $axle);
		$setId = scope()->transaction(function ($s) use ($data, $serials, $positions, $groups, $axle) {
			$setId = null;
			if (!empty($data['set_name']) && !$groups) {
				$setId = $s->insert('part_sets', ['part_type_id' => $data['part_type_id'], 'axle' => $axle, 'name' => $data['set_name']]);
			}
			$patternSets = [];
			foreach ($serials as $i => $serial) {
				$partId = $s->insert('parts', [
					'part_type_id' => $data['part_type_id'],
					'serial' => $serial,
					'brand' => $data['brand'],
					'model' => $data['model'],
					'size' => $data['size'],
					'purchased_on' => $data['purchased_on'],
					'cost' => $data['cost'],
					'vendor' => $data['vendor'],
					'initial_km' => 0,
				]);
				if ($groups && !empty($data['make_sets'])) {
					// Named from a pattern, grouped into sets: one set per {S}.
					[$setNo, $posIndex] = $groups[$serial];
					if (!isset($patternSets[$setNo])) {
						$name = strtr((string) ($data['set_pattern'] ?: 'Set {S}'), ['{S}' => (string) $setNo]);
						$patternSets[$setNo] = $s->insert('part_sets', ['part_type_id' => $data['part_type_id'], 'axle' => $axle, 'name' => mb_substr($name, 0, 60)]);
					}
					$s->insert('part_set_members', [
						'set_id' => $patternSets[$setNo],
						'part_id' => $partId,
						'slot' => $positions[$posIndex] ?? null,
						'joined_at' => Time::nowUtc(),
					]);
				} elseif ($setId !== null) {
					$s->insert('part_set_members', [
						'set_id' => $setId,
						'part_id' => $partId,
						'slot' => $positions[$i] ?? null,
						'joined_at' => Time::nowUtc(),
					]);
				}
			}
			return $setId;
		});
		flash(plural(count($serials), 'part') . ' added' . ($setId ? ' as ' . $data['set_name'] : ($groups && !empty($data['make_sets']) ? ' in ' . plural((int) ceil(count($serials) / max(count($positions), 1)), 'set') : '')) . '.');
		return redirect($setId ? '/sets/' . $setId : ($groups && !empty($data['make_sets']) ? '/garage/sets' : '/garage?type=' . $data['part_type_id']));
	}

	/**
	 * Serials from a naming pattern, like the "18-R08-{S}{P}" tires of a
	 * round: {N} running number ({NN}… pads), {S} set number, {P} position
	 * number within the set (1-based), {POS} position code.
	 *
	 * @return array{0: string[], 1: array<string, array{0: int, 1: int}>}
	 */
	public static function fromPattern(string $pattern, int $howMany, int $first, bool $sets, array $positions): array {
		$per = $sets ? max(count($positions), 1) : 1;
		$total = $howMany * $per;
		if ($howMany < 1 || $total > 200) {
			return [[], []];
		}
		$serials = [];
		$groups = [];
		for ($i = 0; $i < $total; $i++) {
			$setNo = $first + intdiv($i, $per);
			$posIndex = $sets ? $i % $per : 0;
			$serial = preg_replace_callback('/\{(N+)\}/', fn ($m) => str_pad((string) ($first + $i), strlen($m[1]), '0', STR_PAD_LEFT), $pattern);
			$serial = strtr($serial, ['{S}' => (string) $setNo, '{P}' => (string) ($posIndex + 1), '{POS}' => (string) ($positions[$posIndex] ?? '')]);
			$serials[] = $serial;
			$groups[$serial] = [$setNo, $posIndex];
		}
		return [array_values(array_unique($serials)), $groups];
	}

	// ── Install / remove ──────────────────────────────────────────────────────

	public function installForm(Request $request): string {
		$cars = Lookup::assets(['car']);
		$assetId = $request->str('asset_id') ?: (string) array_key_first($cars);
		$types = scope()->all('SELECT * FROM part_types WHERE team_id = :team_id ORDER BY sort_order, name');
		$typeId = $request->str('type') ?: ($types[0]['id'] ?? '');
		$type = null;
		foreach ($types as $t) {
			if ($t['id'] === $typeId) {
				$type = $t;
			}
		}
		$garage = Garage::make();
		$current = $assetId !== '' ? ($garage->onAsset($assetId)[$typeId] ?? []) : [];
		$available = $type ? array_values(array_filter(
			$garage->parts('AND p.retired_on IS NULL AND p.part_type_id = :type', ['type' => $typeId]),
			fn ($p) => $p['location'] === null || $p['location']['asset_id'] !== $assetId,
		)) : [];
		$sets = $type ? scope()->all(
			"SELECT ps.id, CONCAT(ps.name, IF(ps.axle IS NULL, '', CONCAT(' (', ps.axle, ')'))) AS name FROM part_sets ps
			 WHERE ps.team_id = :team_id AND ps.part_type_id = :type AND ps.retired_on IS NULL ORDER BY ps.axle, ps.name",
			['type' => $typeId],
		) : [];
		$setMembers = [];
		foreach (scope()->all('SELECT set_id, part_id, slot FROM part_set_members WHERE team_id = :team_id AND left_at IS NULL') as $m) {
			$setMembers[$m['set_id']][] = $m;
		}
		return view('garage/install', [
			'title' => 'Install parts',
			'nav' => 'garage',
			'cars' => $cars,
			'assetId' => $assetId,
			'types' => $types,
			'type' => $type,
			'current' => $current,
			'available' => $available,
			'sets' => $sets,
			'setMembers' => $setMembers,
			'preselectSet' => $request->str('set'),
			'now' => Time::inputValue(Time::nowUtc(), tz()),
		]);
	}

	/**
	 * Put parts on a car. For each position: close whatever was installed
	 * there, close the chosen part's install elsewhere (it can't be on two
	 * cars), then open a new installation. All in one transaction, so a
	 * failure halfway leaves nothing half-swapped.
	 */
	public function install(Request $request): Response {
		$asset = scope()->findOrFail('assets', $request->str('asset_id'));
		$type = scope()->findOrFail('part_types', $request->str('type_id'));
		$at = Time::toUtc($request->str('installed_at'), tz()) ?? Time::nowUtc();
		$note = mb_substr($request->str('note'), 0, 255) ?: null;
		$positions = array_values(array_filter(explode(',', $type['positions'])));
		$chosen = (array) $request->post('position', []);

		$withPartner = 0;
		$count = scope()->transaction(function ($s) use ($asset, $type, $at, $note, $positions, $chosen, &$withPartner) {
			$count = 0;
			foreach ($positions as $pos) {
				$partId = (string) ($chosen[$pos] ?? '');
				if ($partId === '') {
					continue;
				}
				$part = $s->find('parts', $partId);
				if ($part === null || $part['part_type_id'] !== $type['id'] || $part['retired_on'] !== null) {
					continue;
				}
				if (self::installOne($s, $part, $asset, $pos, $at, $note)) {
					$count++;
				}
				// A tire mounted on a wheel goes on with its wheel (and the reverse).
				$partnerId = $s->value(
					'SELECT IF(tire_part_id = :id, wheel_part_id, tire_part_id) FROM tire_mounts
					 WHERE team_id = :team_id AND dismounted_at IS NULL AND (tire_part_id = :id OR wheel_part_id = :id)',
					['id' => $partId],
				);
				$partner = $partnerId ? $s->find('parts', (string) $partnerId) : null;
				if ($partner && $partner['retired_on'] === null && self::installOne($s, $partner, $asset, $pos, $at, $note ?? 'With ' . $part['serial'])) {
					$withPartner++;
				}
			}
			return $count;
		});
		flash($count || $withPartner
			? plural($count, $type['name']) . ' installed on ' . $asset['nickname'] . ($withPartner ? ', with ' . plural($withPartner, $type['category'] === 'tire' ? 'wheel' : 'tire') . ' mounted to them' : '') . '.'
			: 'Nothing changed.');
		return redirect('/assets/' . $asset['id']);
	}

	/**
	 * One part onto one corner: close whatever of its type is there, close
	 * its install elsewhere (it can't be on two cars), then open the new
	 * one. False when it's already there.
	 */
	private static function installOne(\RaceWorks\Core\Scope $s, array $part, array $asset, string $pos, string $at, ?string $note): bool {
		// What's at this position *of this part type*: a tire and a brake pad
		// (or a tire and its wheel) can all be at FL; installing one must not
		// remove the others.
		$here = $s->one(
			'SELECT i.* FROM installations i JOIN parts p ON p.id = i.part_id
			 WHERE i.team_id = :team_id AND i.asset_id = :asset AND i.position = :pos
			 AND i.removed_at IS NULL AND p.part_type_id = :type',
			['asset' => $asset['id'], 'pos' => $pos, 'type' => $part['part_type_id']],
		);
		if ($here !== null && $here['part_id'] === $part['id']) {
			return false; // already there
		}
		if ($here !== null) {
			$s->update('installations', $here['id'], ['removed_at' => $at, 'remove_note' => 'Replaced by ' . $part['serial']]);
		}
		$elsewhere = $s->one('SELECT * FROM installations WHERE team_id = :team_id AND part_id = :part AND removed_at IS NULL', ['part' => $part['id']]);
		if ($elsewhere !== null) {
			$s->update('installations', $elsewhere['id'], ['removed_at' => $at, 'remove_note' => 'Moved to ' . $asset['nickname'] . ' ' . $pos]);
		}
		$s->insert('installations', [
			'part_id' => $part['id'],
			'asset_id' => $asset['id'],
			'position' => $pos,
			'installed_at' => $at,
			'install_note' => $note,
			'created_by' => \RaceWorks\Core\Auth::userId(),
		]);
		return true;
	}

	public function remove(Request $request, string $id): Response {
		$install = scope()->findOrFail('installations', $id);
		if ($install['removed_at'] === null) {
			$at = Time::toUtc($request->str('removed_at'), tz()) ?? Time::nowUtc();
			$note = mb_substr($request->str('note'), 0, 255) ?: 'Removed';
			scope()->update('installations', $id, ['removed_at' => $at, 'remove_note' => $note]);
			// Its tire or wheel comes off with it, if it's on the same corner.
			$partner = scope()->one(
				'SELECT i.id FROM tire_mounts tm JOIN installations i ON i.part_id = IF(tm.tire_part_id = :part, tm.wheel_part_id, tm.tire_part_id)
				 WHERE tm.team_id = :team_id AND tm.dismounted_at IS NULL AND (tm.tire_part_id = :part OR tm.wheel_part_id = :part)
				 AND i.removed_at IS NULL AND i.asset_id = :asset AND i.position = :pos',
				['part' => $install['part_id'], 'asset' => $install['asset_id'], 'pos' => $install['position']],
			);
			if ($partner) {
				scope()->update('installations', $partner['id'], ['removed_at' => $at, 'remove_note' => $note]);
			}
			flash($partner ? 'Removed from the car, with the tire / wheel mounted to it.' : 'Part removed from the car.');
		}
		$back = $request->str('back');
		return redirect(safe_next($back, '/parts/' . $install['part_id']));
	}

	// ── Wear readings ─────────────────────────────────────────────────────────

	public function wearForm(Request $request): string {
		$garage = Garage::make();
		$setId = $request->str('set_id');
		$cars = Lookup::assets(['car']);
		$assetId = $request->str('asset_id') ?: ($setId === '' ? (string) array_key_first($cars) : '');
		$context = '';
		$parts = [];
		$sessions = [];
		if ($setId !== '') {
			$set = scope()->findOrFail('part_sets', $setId);
			$context = 'Set ' . $set['name'];
			$parts = $garage->parts(
				'AND p.id IN (SELECT part_id FROM part_set_members WHERE team_id = :team_id AND set_id = :set AND left_at IS NULL)',
				['set' => $setId],
			);
		} elseif ($assetId !== '') {
			$asset = scope()->findOrFail('assets', $assetId);
			$context = $asset['nickname'];
			foreach ($garage->onAsset($assetId) as $byPos) {
				foreach ($byPos as $p) {
					$parts[] = $p;
				}
			}
			$sessions = scope()->all(
				'SELECT s.id, s.kind, s.name, s.starts_at, e.name AS event_name FROM track_sessions s LEFT JOIN events e ON e.id = s.event_id
				 WHERE s.team_id = :team_id AND s.asset_id = :asset ORDER BY s.starts_at DESC LIMIT 15',
				['asset' => $assetId],
			);
		}
		// Wheels have no tread to measure.
		$parts = array_values(array_filter($parts, fn ($p) => $p['category'] !== 'wheel'));
		$order = ['FL' => 1, 'FR' => 2, 'RL' => 3, 'RR' => 4];
		usort($parts, fn ($a, $b) => [$a['category'] !== 'tire', $a['type_name'], $order[$a['location']['position'] ?? $a['set']['slot'] ?? ''] ?? 9]
			<=> [$b['category'] !== 'tire', $b['type_name'], $order[$b['location']['position'] ?? $b['set']['slot'] ?? ''] ?? 9]);
		return view('garage/wear', [
			'title' => 'Enter wear readings',
			'nav' => 'garage',
			'cars' => $cars,
			'assetId' => $assetId,
			'setId' => $setId,
			'sets' => options(scope()->all('SELECT id, name FROM part_sets WHERE team_id = :team_id AND retired_on IS NULL ORDER BY name'), 'name'),
			'context' => $context,
			'parts' => $parts,
			'sessions' => $sessions,
			'now' => Time::inputValue(Time::nowUtc(), tz()),
		]);
	}

	public function wearSave(Request $request): Response {
		$at = Time::toUtc($request->str('measured_at'), tz()) ?? Time::nowUtc();
		$sessionId = $request->str('session_id');
		if ($sessionId !== '' && scope()->find('track_sessions', $sessionId) === null) {
			$sessionId = '';
		}
		$unit = tread_unit();
		$saved = 0;
		$bad = 0;
		foreach ((array) $request->post('wear', []) as $partId => $values) {
			if (!is_array($values) || scope()->find('parts', (string) $partId) === null) {
				continue;
			}
			$mm = [];
			foreach (['inside', 'center', 'outside'] as $k) {
				$raw = trim((string) ($values[$k] ?? ''));
				if ($raw === '') {
					$mm[$k] = null;
					continue;
				}
				if (!is_numeric(str_replace(',', '.', $raw))) {
					$bad++;
					continue 2;
				}
				$mm[$k] = round((float) Units::toMm((float) str_replace(',', '.', $raw), $unit), 2);
			}
			if ($mm['inside'] === null && $mm['center'] === null && $mm['outside'] === null) {
				continue;
			}
			scope()->insert('wear_readings', [
				'part_id' => $partId,
				'measured_at' => $at,
				'inside_mm' => $mm['inside'],
				'center_mm' => $mm['center'],
				'outside_mm' => $mm['outside'],
				'session_id' => $sessionId !== '' ? $sessionId : null,
				'notes' => mb_substr(trim((string) ($values['notes'] ?? '')), 0, 255) ?: null,
				'created_by' => \RaceWorks\Core\Auth::userId(),
			]);
			$saved++;
		}
		flash(($saved ? plural($saved, 'reading') . ' saved.' : 'No readings entered.') . ($bad ? " {$bad} skipped because a value wasn't a number." : ''), $bad ? 'warn' : 'ok');
		$back = $request->str('set_id') !== '' ? '/sets/' . $request->str('set_id') : '/assets/' . $request->str('asset_id');
		return redirect($back === '/assets/' ? '/garage' : $back);
	}

	public function wearDelete(Request $request, string $id): Response {
		$reading = scope()->findOrFail('wear_readings', $id);
		scope()->delete('wear_readings', $id);
		flash('Reading deleted.');
		return redirect('/parts/' . $reading['part_id']);
	}
}
