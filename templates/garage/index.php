<?php
$unit = distance_unit();
?>
<?= page_head('Garage', [], [
	'meta' => 'Serialized consumables · distance comes from sessions run while installed',
	'actions' => can('garage.edit')
		? '<a class="btn" href="' . e(url('/garage/wear')) . '">Enter tread</a>'
			. '<a class="btn" href="' . e(url('/garage/install')) . '">Install</a>'
			. '<a class="btn btn-primary" href="' . e(url('/garage/bulk', ['type' => $type ?: null])) . '">Add parts</a>'
		: '',
]) ?>
<?= section_tabs(\RaceWorks\Controllers\GarageController::TABS, 'parts', 'Garage') ?>

<form method="get" action="<?= e(url('/garage')) ?>" class="filters">
	<select name="type" data-autosubmit aria-label="Part type">
		<option value="">All types</option>
		<?php foreach ($types as $id => $label): ?><option value="<?= e($id) ?>"<?= $type === $id ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
	</select>
	<select name="status" data-autosubmit aria-label="Status">
		<?php foreach ($statuses as $key => $label): ?><option value="<?= e($key) ?>"<?= $status === $key ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
	</select>
	<input type="search" name="q" value="<?= e($q) ?>" placeholder="Serial, brand, size…" aria-label="Search">
	<button type="submit" class="btn btn-small">Filter</button>
</form>

<?php if (!$parts): ?>
	<p class="empty">No parts match. <?php if (can('garage.edit')): ?><a href="<?= e(url('/garage/bulk')) ?>">Add parts</a> by serial number.<?php endif; ?></p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr>
			<th>Serial</th><th>Type</th><th class="hide-sm">Brand / model</th><th>Where</th>
			<th class="num">Distance</th><th class="num hide-sm">Sessions</th><th>Latest wear</th>
		</tr></thead>
		<tbody<?= list_attrs('parts', can('garage.edit') ? ['retire', 'unretire'] : []) ?>>
		<?php foreach ($parts as $p): ?>
			<tr<?= $p['status'] === 'retired' ? ' class="dim"' : '' ?><?= row_attrs($p['id'], $p['serial'], [$p['status'] === 'retired' ? 'unretire' : 'retire'], '/parts/' . $p['id']) ?>>
				<td><a class="mono" href="<?= e(url('/parts/' . $p['id'])) ?>"><?= e($p['serial']) ?></a><?php if ($p['flags']): ?><span class="sub flag-note"><?= e(implode(' · ', $p['flags'])) ?></span><?php endif; ?></td>
				<td><?= e($p['type_name']) ?><?php if ($p['size']): ?><span class="sub"><?= e($p['size']) ?></span><?php endif; ?></td>
				<td class="hide-sm"><?= e(trim($p['brand'] . ' ' . $p['model'])) ?></td>
				<td>
					<?php if ($p['status'] === 'installed'): ?>
						<span class="st st-installed"><?= e($p['location']['nickname']) ?> <?= e($p['location']['position']) ?></span>
					<?php elseif ($p['status'] === 'retired'): ?>
						<span class="st st-retired">Retired</span>
					<?php else: ?>
						<span class="st st-spare">Spare</span>
					<?php endif; ?>
					<?php if ($p['set']): ?><span class="sub"><a href="<?= e(url('/sets/' . $p['set']['set_id'])) ?>"><?= e($p['set']['name']) ?></a><?= $p['set']['slot'] ? ' · ' . e($p['set']['slot']) : '' ?></span><?php endif; ?>
					<?php if ($p['mount']): ?><span class="sub"><?= $p['category'] === 'tire' ? 'on wheel' : 'tire' ?> <a class="mono" href="<?= e(url('/parts/' . $p['mount']['partner_id'])) ?>"><?= e($p['mount']['partner_serial']) ?></a></span><?php endif; ?>
				</td>
				<td class="num">
					<?= e(fmt_num(\RaceWorks\Core\Units::kmTo($p['total_km'], $unit), 1)) ?>
					<?php if ($p['life_pct'] !== null): ?>
						<span class="pct-bar<?= $p['life_pct'] >= 1 ? ' over' : ($p['life_pct'] >= 0.9 ? ' warn' : '') ?>" title="<?= e(round($p['life_pct'] * 100)) ?>% of expected life"><span style="width:<?= e(min(100, round($p['life_pct'] * 100))) ?>%"></span></span>
					<?php endif; ?>
				</td>
				<td class="num hide-sm"><?= e($p['usage']['sessions']) ?></td>
				<td class="tread nowrap"><?= $p['wear'] ? partial('garage/_wear', ['part' => $p]) : '<span class="muted">—</span>' ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
	<p class="hint">Distance in <?= e($unit) ?>, including any distance a part had when it was entered.</p>
<?php endif; ?>
