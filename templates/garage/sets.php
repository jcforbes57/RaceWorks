<?= page_head('Garage', [], [
	'actions' => can('garage.edit')
		? '<a class="btn" href="' . e(url('/garage/bulk')) . '">Add parts as a set</a><a class="btn btn-primary" href="' . e(url('/sets/new')) . '">New empty set</a>'
		: '',
]) ?>
<?= section_tabs(\RaceWorks\Controllers\GarageController::TABS, 'sets', 'Garage') ?>
<p class="hint">A set groups parts that usually run together. Measurements and mileage stay with each individual part, so a tire that moves to another set keeps its history. Brake pads and discs are in axle sets (front or rear).</p>

<form method="get" action="<?= e(url('/garage/sets')) ?>" class="filters">
	<select name="type" data-autosubmit aria-label="Part type">
		<option value="">All types</option>
		<?php foreach ($types as $id => $label): ?><option value="<?= e($id) ?>"<?= $type === $id ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
	</select>
	<select name="status" data-autosubmit aria-label="Status">
		<?php foreach ($statuses as $key => $label): ?><option value="<?= e($key) ?>"<?= $status === $key ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
	</select>
	<noscript><button type="submit" class="btn btn-small">Filter</button></noscript>
</form>

<?php if (!$sets): ?>
	<p class="empty"><?= $type !== '' || $status !== 'active' ? 'No sets match.' : 'No sets yet.' ?></p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>Set</th><th>Type</th><th>Members</th><th>Paired with</th><th>Where</th><th class="num">Avg distance</th><th class="num">Lowest wear</th></tr></thead>
		<tbody<?= list_attrs('sets', can('garage.edit') ? ['retire', 'unretire'] : []) ?>>
		<?php foreach ($sets as $s):
			$members = $bySet[$s['id']] ?? [];
			$slotOrder = ['FL' => 1, 'FR' => 2, 'RL' => 3, 'RR' => 4];
			usort($members, fn ($a, $b) => ($slotOrder[$a['set']['slot'] ?? ''] ?? 9) <=> ($slotOrder[$b['set']['slot'] ?? ''] ?? 9));
			$cars = array_unique(array_map(fn ($p) => $p['location'] ? $p['location']['nickname'] : 'shelf', $members));
			$avg = $members ? array_sum(array_column($members, 'total_km')) / count($members) : null;
			$lows = array_filter(array_column($members, 'wear_min'), fn ($v) => $v !== null);
			// Tire set on a wheel set (or the reverse): the partner sets of its members.
			$paired = [];
			foreach ($members as $p) {
				if ($p['mount'] && $p['mount']['partner_set_id']) {
					$paired[$p['mount']['partner_set_id']] = $p['mount']['partner_set'];
				}
			}
			$axleSet = in_array($s['category'], \RaceWorks\Garage::AXLE_CATEGORIES, true);
		?>
			<tr<?= $s['retired_on'] ? ' class="dim"' : '' ?><?= row_attrs($s['id'], $s['name'], [$s['retired_on'] ? 'unretire' : 'retire'], '/sets/' . $s['id']) ?>>
				<td><a href="<?= e(url('/sets/' . $s['id'])) ?>"><?= e($s['name']) ?></a><?= $s['retired_on'] ? ' <span class="st st-retired">retired</span>' : '' ?></td>
				<td><?= e($s['type_name']) ?><?php if ($axleSet): ?><span class="sub"><?= $s['axle'] ? e(ucfirst($s['axle'])) . ' axle' : '<span class="warn-text">Front and rear: split into axle sets</span>' ?></span><?php endif; ?></td>
				<td class="mono small"><?= e(implode(' ', array_map(fn ($p) => ($p['set']['slot'] ? $p['set']['slot'] . ':' : '') . $p['serial'], $members))) ?: '<span class="muted">empty</span>' ?></td>
				<td><?php foreach ($paired as $pid => $pname): ?><a href="<?= e(url('/sets/' . $pid)) ?>"><?= e($pname) ?></a> <?php endforeach; ?></td>
				<td><?= $members ? (count($cars) === 1 ? ($cars[0] === 'shelf' ? '<span class="st st-spare">Spare</span>' : '<span class="st st-installed">' . e($cars[0]) . '</span>') : '<span class="muted">Split</span>') : '' ?></td>
				<td class="num"><?= $avg !== null ? e(dist($avg)) : '' ?></td>
				<td class="num tread"><?= $lows ? e(tread(min($lows))) : '' ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endif; ?>
