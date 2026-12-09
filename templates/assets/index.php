<?php
$kinds = ['car' => 'Race cars', 'truck' => 'Trucks', 'trailer' => 'Trailers', 'other' => 'Other'];
$grouped = [];
foreach ($assets as $a) {
	$grouped[$a['is_active'] ? $a['kind'] : 'inactive'][] = $a;
}
$kinds['inactive'] = 'Inactive';
?>
<?= page_head('Garage', [], [
	'meta' => 'Cars, trucks and trailers',
	'actions' => can('core.edit') ? '<a class="btn btn-primary" href="' . e(url('/garage/new')) . '">Add vehicle</a>' : '',
]) ?>

<?php if (!$assets): ?>
	<p class="empty">Nothing here yet.<?php if (can('import.run')): ?> Add a car, or <a href="<?= e(url('/import', ['type' => 'assets'])) ?>">import your cars spreadsheet</a>.<?php endif; ?></p>
<?php endif; ?>

<?php foreach ($kinds as $kind => $label): ?>
	<?php if (empty($grouped[$kind])) { continue; } ?>
	<h2><?= e($label) ?></h2>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>Name</th><th>Vehicle</th><th class="hide-sm">Number</th><th class="hide-sm">Owner</th><th class="num">Track distance</th><th class="num hide-sm">Last run</th></tr></thead>
		<tbody<?= list_attrs('assets', can('core.edit') ? ['inactive', 'active'] : [], '/garage') ?>>
		<?php foreach ($grouped[$kind] as $a): $d = $distances[$a['id']] ?? null; ?>
			<tr<?= row_attrs($a['id'], $a['nickname'], [$a['is_active'] ? 'inactive' : 'active'], '/garage/' . $a['id']) ?>>
				<td><a href="<?= e(url('/garage/' . $a['id'])) ?>"><?= e($a['nickname']) ?></a></td>
				<td><?= e(trim($a['year'] . ' ' . $a['make'] . ' ' . $a['model'])) ?><?php if ($a['color']): ?><span class="sub"><?= e($a['color']) ?></span><?php endif; ?></td>
				<td class="hide-sm mono"><?= $a['default_number'] ? '#' . e($a['default_number']) : '' ?></td>
				<td class="hide-sm"><?= e($a['owner_first'] ? trim($a['owner_first'] . ' ' . $a['owner_last']) : $a['owner_text']) ?></td>
				<td class="num"><?= $a['kind'] === 'car' ? e(\RaceWorks\Core\Units::distance((float) $a['base_km'] + (float) ($d['km'] ?? 0), \RaceWorks\Odometer::unit($a))) : '' ?></td>
				<td class="num hide-sm"><?= e($d ? fmt_dt($d['last_run'], null, 'M j, Y') : '') ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endforeach; ?>
