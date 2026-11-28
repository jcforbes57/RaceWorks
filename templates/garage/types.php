<div class="page-head">
	<div>
		<h1>Garage</h1>
	</div>
	<div class="actions">
		<?php if (can('garage.edit')): ?><a class="btn btn-primary" href="<?= e(url('/part-types/new')) ?>">Add part type</a><?php endif; ?>
	</div>
</div>
<?= partial('garage/_nav', ['active' => 'types']) ?>
<p class="lead">Each type sets where its parts mount on a car and when to flag them: past an expected distance, or worn below a minimum.</p>
<table class="grid">
	<thead><tr><th>Type</th><th>Measured as</th><th>Positions</th><th class="num">Expected life</th><th class="num">Minimum</th><th class="num">In use</th><th class="act"></th></tr></thead>
	<tbody>
	<?php foreach ($types as $t): ?>
		<tr>
			<td><a href="<?= e(url('/garage', ['type' => $t['id']])) ?>"><?= e($t['name']) ?></a></td>
			<td><?= e(['tire' => 'Inside / center / outside', 'brake_disc' => 'Thickness', 'brake_pad' => 'Thickness', 'other' => 'Thickness'][$t['category']] ?? '') ?></td>
			<td class="mono"><?= e(str_replace(',', ' ', $t['positions'])) ?></td>
			<td class="num"><?= e($t['life_km'] !== null ? dist($t['life_km'], 0) : '—') ?></td>
			<td class="num"><?= e($t['min_wear_mm'] !== null ? tread($t['min_wear_mm']) . ' ' . \RaceWorks\Core\Units::treadLabel(tread_unit()) : '—') ?></td>
			<td class="num"><?= e($t['active_count']) ?></td>
			<td class="act"><?php if (can('garage.edit')): ?><a href="<?= e(url('/part-types/' . $t['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
