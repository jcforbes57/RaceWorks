<?php
use RaceWorks\Core\Units;

$wu = weight_unit();
$vu = Units::jugVolumeUnit($wu);
?>
<div class="page-head">
	<div>
		<h1>Garage</h1>
	</div>
	<div class="actions">
		<?php if (can('garage.edit')): ?><a class="btn btn-primary" href="<?= e(url('/fuel-jugs/new')) ?>">Add jug</a><?php endif; ?>
	</div>
</div>
<?= partial('garage/_nav', ['active' => 'jugs']) ?>
<p class="lead">Serialized fuel jugs for events that fuel from jugs. Each one's dry weight lets the weighing sheet show how full it was; the fuel that went in comes from the weight each jug lost.</p>
<?php if (!$jugs): ?>
	<p class="empty">No jugs yet.</p>
<?php else: ?>
	<table class="grid">
		<thead><tr><th>Jug</th><th class="num">Size (<?= e($vu) ?>)</th><th class="num">Dry weight (<?= e($wu) ?>)</th><th class="hide-sm">Serial</th><th class="num">Times weighed</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($jugs as $j): ?>
			<tr<?= $j['is_active'] ? '' : ' class="dim"' ?>>
				<td class="mono"><?= e($j['label']) ?><?= $j['is_active'] ? '' : ' <span class="st st-retired">not in use</span>' ?><?php if ($j['notes']): ?><span class="sub"><?= e($j['notes']) ?></span><?php endif; ?></td>
				<td class="num"><?= e(number_format((float) Units::litresTo((float) $j['capacity_l'], $vu), 1)) ?></td>
				<td class="num"><?= $j['empty_kg'] !== null ? e(weight($j['empty_kg'])) : '<span class="tbd">TBD</span>' ?></td>
				<td class="hide-sm mono"><?= e($j['serial']) ?></td>
				<td class="num"><?= e($j['weighings']) ?></td>
				<td class="act"><?php if (can('garage.edit')): ?><a href="<?= e(url('/fuel-jugs/' . $j['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>
