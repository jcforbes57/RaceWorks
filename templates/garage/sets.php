<div class="page-head">
	<div>
		<h1>Garage</h1>
	</div>
	<div class="actions">
		<?php if (can('garage.edit')): ?>
			<a class="btn" href="<?= e(url('/garage/bulk')) ?>">Add parts as a set</a>
			<a class="btn btn-primary" href="<?= e(url('/sets/new')) ?>">New empty set</a>
		<?php endif; ?>
	</div>
</div>
<?= partial('garage/_nav', ['active' => 'sets']) ?>
<p class="hint">A set groups parts that usually run together. Measurements and mileage stay with each individual part, so a tire that moves to another set keeps its history.</p>

<?php if (!$sets): ?>
	<p class="empty">No sets yet.</p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>Set</th><th>Type</th><th>Members</th><th>Where</th><th class="num">Avg distance</th><th class="num">Lowest wear</th></tr></thead>
		<tbody>
		<?php foreach ($sets as $s):
			$members = $bySet[$s['id']] ?? [];
			$cars = array_unique(array_map(fn ($p) => $p['location'] ? $p['location']['nickname'] : 'shelf', $members));
			$avg = $members ? array_sum(array_column($members, 'total_km')) / count($members) : null;
			$lows = array_filter(array_column($members, 'wear_min'), fn ($v) => $v !== null);
		?>
			<tr<?= $s['retired_on'] ? ' class="dim"' : '' ?>>
				<td><a href="<?= e(url('/sets/' . $s['id'])) ?>"><?= e($s['name']) ?></a><?= $s['retired_on'] ? ' <span class="st st-retired">retired</span>' : '' ?></td>
				<td><?= e($s['type_name']) ?></td>
				<td class="mono small"><?= e(implode(' ', array_map(fn ($p) => ($p['set']['slot'] ? $p['set']['slot'] . ':' : '') . $p['serial'], $members))) ?: '<span class="muted">empty</span>' ?></td>
				<td><?= $members ? (count($cars) === 1 ? ($cars[0] === 'shelf' ? '<span class="st st-spare">Spare</span>' : '<span class="st st-installed">' . e($cars[0]) . '</span>') : '<span class="muted">Split</span>') : '' ?></td>
				<td class="num"><?= $avg !== null ? e(dist($avg)) : '' ?></td>
				<td class="num tread"><?= $lows ? e(tread(min($lows))) : '' ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endif; ?>
