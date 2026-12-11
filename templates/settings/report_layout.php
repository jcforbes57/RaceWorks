<?php
/** Edit a report layout: its name, its cars, its lap time channel and the channel rows (docs/plan-session-reports.md). */
use RaceWorks\Reports\Layout;

$action = $row ? '/settings/reports/' . $row['id'] : '/settings/reports/new';
$blank = ['name' => '', 'columns' => [], 'unit' => '', 'group' => '', 'show' => 'line', 'corner' => '', 'decimals' => null, 'valid_min' => null, 'valid_max' => null];
$all = array_merge($rows, array_fill(0, 5, $blank));
$firstAdded = count($rows) - $addedFrom;
$groups = array_values(array_unique(array_merge(array_filter(array_column($rows, 'group')), ['Performance', 'Tires', 'Engine & gearbox', 'Fuel', 'Brakes', 'Driver settings', 'Life'])));
?>
<?= partial('settings/_tabs', ['title' => $title, 'active' => 'reports']) ?>
<p><a href="<?= e(url('/settings/reports')) ?>">All layouts</a></p>

<form method="get" class="inline-fields rpt-sample">
	<div class="field">
		<label for="sample">Columns from an export</label>
		<select id="sample" name="sample" data-autosubmit>
			<option value="">—</option>
			<?php foreach ($samples as $s): ?><option value="<?= e($s['id']) ?>"<?= $sample && $sample['id'] === $s['id'] ? ' selected' : '' ?>><?= e($s['event_name'] . ' · ' . $s['name']) ?></option><?php endforeach; ?>
		</select>
	</div>
	<noscript><div class="field tiny"><button class="btn" type="submit">Show</button></div></noscript>
</form>
<?php if ($addedFrom): ?><p class="notice"><?= e(plural($addedFrom, 'column')) ?> from that export <?= $addedFrom === 1 ? 'isn\'t' : 'aren\'t' ?> in the layout yet: <?= $addedFrom === 1 ? 'it is' : 'they are' ?> added at the end with a guess, marked new. Save to keep <?= $addedFrom === 1 ? 'it' : 'them' ?>; clear a name to leave one out.</p><?php endif; ?>

<form method="post" action="<?= e(url($action)) ?>" class="rpt-layout-form">
	<?= csrf_field() ?>
	<div class="inline-fields">
		<div class="field"><label for="name">Layout name</label><input id="name" name="name" required maxlength="80" value="<?= e($row['name'] ?? $layout->name) ?>" placeholder="GT4, MoTeC export"></div>
		<div class="field">
			<label for="lap_time_channel">Lap time channel</label>
			<select id="lap_time_channel" name="lap_time_channel">
				<option value="">None</option>
				<?php foreach ($rows as $c): ?><option<?= $c['name'] === $layout->lapTime ? ' selected' : '' ?>><?= e($c['name']) ?></option><?php endforeach; ?>
			</select>
		</div>
	</div>
	<fieldset class="rpt-layout-cars">
		<legend>Cars using this layout</legend>
		<?php foreach ($cars as $c): ?>
			<label class="check"><input type="checkbox" name="cars[]" value="<?= e($c['id']) ?>"<?= in_array($c['id'], $checked, true) ? ' checked' : '' ?>> <?= e($c['nickname']) ?></label>
		<?php endforeach; ?>
		<?php if (!$cars): ?><p class="hint">No active cars.</p><?php endif; ?>
	</fieldset>

	<?php help_begin(); ?>
		<p class="hint">Each row is a channel in the report.</p>
		<ul>
			<li><b>CSV columns</b>: the export's header for it. If exports name it differently, list each, comma-separated: the first one found is used.</li>
			<li><b>Group</b> is the report section. Sections come in the order their first row is listed.</li>
			<li>Lines with different <b>units</b> get separate charts, stacked on the same laps, so pressures and temperatures never share an axis.</li>
			<li><b>Corner</b> gives a channel its corner's colour on every chart, and puts it in the group's corner grid (fast lap and peak).</li>
			<li><b>Valid range</b>: a reading outside it is treated as no reading: not drawn, not a peak, and the report says how many it left out. A tire sensor that isn't reading sends a value no tire runs at (6+ bar), so a corner's tire pressure or temperature is valid up to 75 psi, 5.2 bar, 520 kPa, 150 °C or 300 °F, and a speed up to 400 kph or 250 mph, unless you set a range (the greyed number is that default).</li>
			<li>Clear a row's name to remove it.</li>
		</ul>
	<?php help_end('report-layout-help'); ?>

	<div class="table-scroll">
		<table class="grid compact rpt-channels">
			<thead><tr><th>Name</th><th>CSV columns</th><th>Unit</th><th>Group</th><th>Show as</th><th>Corner</th><th>Decimals</th><th colspan="2">Valid range</th></tr></thead>
			<tbody>
				<?php foreach ($all as $i => $c): $p = 'ch[' . $i . ']'; ?>
					<tr<?= $addedFrom && $i >= $firstAdded && $i < count($rows) ? ' class="rpt-new"' : '' ?>>
						<td><input name="<?= $p ?>[name]" value="<?= e($c['name']) ?>" maxlength="60" aria-label="Name"><?= $addedFrom && $i >= $firstAdded && $i < count($rows) ? ' <span class="rpt-flag">New</span>' : '' ?></td>
						<td><input name="<?= $p ?>[columns]" value="<?= e(implode(', ', $c['columns'])) ?>" list="rpt-cols" aria-label="CSV columns"></td>
						<td class="tiny"><input name="<?= $p ?>[unit]" value="<?= e($c['unit']) ?>" maxlength="16" aria-label="Unit"></td>
						<td><input name="<?= $p ?>[group]" value="<?= e($c['group']) ?>" maxlength="40" list="rpt-groups" aria-label="Group"></td>
						<td><select name="<?= $p ?>[show]" aria-label="Show as"><?php foreach (Layout::SHOW as $k => $label): ?><option value="<?= $k ?>"<?= $c['show'] === $k ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?></select></td>
						<td><select name="<?= $p ?>[corner]" aria-label="Corner"><option value="">—</option><?php foreach (Layout::CORNERS as $k): ?><option<?= $c['corner'] === $k ? ' selected' : '' ?>><?= $k ?></option><?php endforeach; ?></select></td>
						<td class="tiny"><input name="<?= $p ?>[decimals]" type="number" min="0" max="4" value="<?= e($c['decimals'] === null ? '' : (string) $c['decimals']) ?>" placeholder="auto" aria-label="Decimals"></td>
						<td class="tiny"><input name="<?= $p ?>[valid_min]" type="number" step="any" value="<?= e($c['valid_min'] === null ? '' : (string) $c['valid_min']) ?>" placeholder="min" aria-label="Valid from"></td>
						<td class="tiny"><input name="<?= $p ?>[valid_max]" type="number" step="any" value="<?= e($c['valid_max'] === null ? '' : (string) $c['valid_max']) ?>" placeholder="<?= e(($d = Layout::defaultMax($c)) !== null && $c['valid_min'] === null ? (string) $d : 'max') ?>" aria-label="Valid up to"></td>
					</tr>
				<?php endforeach; ?>
			</tbody>
		</table>
	</div>
	<datalist id="rpt-groups"><?php foreach ($groups as $g): ?><option value="<?= e($g) ?>"><?php endforeach; ?></datalist>
	<datalist id="rpt-cols"><?php foreach ($sampleColumns as $col): ?><option value="<?= e($col) ?>"><?php endforeach; ?></datalist>
	<p class="hint">Need more rows? Save, and five more blank ones appear.</p>
	<div class="form-actions"><button type="submit" class="btn btn-primary">Save</button></div>
</form>
<script src="<?= e(asset('js/rw-help.js')) ?>" defer></script>
