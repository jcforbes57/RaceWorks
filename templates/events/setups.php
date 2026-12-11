<?php
/**
 * A car's setups at this event side by side, oldest on the left: each setup a column (left and right across, front
 * over rear for a corner field), a heavy rule between setups, and a value highlighted where it changed from the
 * last value that cell had.
 *
 * $cars [{id, nickname, setups}] cars with setups at this event; $car the one shown
 * $setups the car's setups here, oldest first; $values each one's values; $changed SetupSheet::changesAlong
 * $sections the merged sheet
 */
use RaceWorks\Controllers\SetupsController;
use RaceWorks\SetupSheet;

$n = count($setups);
$cell = function (int $i, array $field, string $slot, string $class = '', int $span = 1) use ($values, $changed): string {
	$v = SetupSheet::value($values[$i], $field, $slot);
	$was = $changed[$i][$field['key'] . '|' . $slot] ?? null;
	$classes = trim('es-val ' . $class . ($was !== null ? ' es-changed' : '') . ($i % 2 ? ' es-alt' : ''));
	$delta = $was !== null && is_numeric($was) && is_numeric($v) ? SetupSheet::formatDelta((float) $v - (float) $was) : '';
	return '<td class="' . $classes . '"' . ($span > 1 ? ' colspan="' . $span . '"' : '')
		. ($was !== null ? ' title="was ' . e($was) . '"' : '') . '>' . e($v)
		. ($delta !== '' ? '<span class="es-delta">' . e($delta) . '</span>' : '')
		. ($was !== null ? '<span class="visually-hidden"> (was ' . e($was) . ')</span>' : '') . '</td>';
};
/** Rows no setup has a value in are left off the printed copy (they stay on screen: what's still to measure). */
$blank = fn (array $field) => !array_filter(array_keys($values), fn ($i) => array_filter(SetupSheet::slots($field), fn ($slot) => SetupSheet::value($values[$i], $field, $slot) !== ''));
$hasCorners = (bool) array_filter($sections, fn ($s) => array_filter($s['fields'], fn ($f) => $f['layout'] === 'corners'));
$cols = 3 + 2 * $n;
$latest = $setups ? $setups[$n - 1] : null;
?>
<?php if (!$cars): ?>
	<p class="empty">No setups recorded for this event yet.
		<?php if (can('setups.edit')): ?><a href="<?= e(url('/setups/new', ['event_id' => $event['id']])) ?>">Record a setup</a> and choose this event, and each one appears here side by side.<?php endif; ?></p>
<?php else: ?>
	<div class="filters no-print">
		<?php if (count($cars) > 1): ?>
			<form method="get" action="<?= e(url('/events/' . $event['id'] . '/setups')) ?>">
				<select name="car" data-autosubmit aria-label="Car">
					<?php foreach ($cars as $c): ?><option value="<?= e($c['id']) ?>"<?= $c['id'] === $car ? ' selected' : '' ?>><?= e($c['nickname']) ?> (<?= e(plural((int) $c['setups'], 'setup')) ?>)</option><?php endforeach; ?>
				</select>
			</form>
		<?php endif; ?>
		<?php if ($latest && can('setups.edit')): ?>
			<a class="btn btn-primary" href="<?= e(url('/setups/new', ['based_on' => $latest['id']])) ?>">Change from <?= e($latest['name']) ?></a>
		<?php endif; ?>
		<button type="button" class="btn" onclick="window.print()">Print</button>
		<span class="hint">Highlighted: changed from the setup before. A setdown is compared with its setup; tech checks aren't compared. Blanks aren't changes.</span>
	</div>

	<div class="table-scroll es-scroll">
	<table class="grid es-sheet">
		<thead>
			<tr class="es-names">
				<th class="es-label"></th><th class="es-end"></th>
				<?php foreach ($setups as $i => $s): ?>
					<th colspan="2" class="es-first<?= $i % 2 ? ' es-alt' : '' ?>">
						<a href="<?= e(url('/setups/' . $s['id'])) ?>"><?= e($s['name']) ?></a>
						<div class="es-sub"><?= e(SetupsController::KIND_LABELS[$s['kind']] ?? '') ?> · <?= e(fmt_dt($s['created_at'], $event['zone'] ?? null, 'D g:i A')) ?></div>
						<?php $count = count($changed[$i]); ?>
						<div class="es-sub"><?= $s['kind'] === 'tech' ? 'as measured' : ($i === 0 ? 'first here' : ($count ? e(plural($count, 'change')) : 'no changes')) ?></div>
					</th>
				<?php endforeach; ?>
				<th class="es-unit"></th>
			</tr>
			<?php if ($hasCorners): ?>
				<tr class="es-lr">
					<th></th><th></th>
					<?php foreach ($setups as $i => $s): ?><th class="es-first<?= $i % 2 ? ' es-alt' : '' ?>">Left</th><th class="<?= $i % 2 ? 'es-alt' : '' ?>">Right</th><?php endforeach; ?>
					<th></th>
				</tr>
			<?php endif; ?>
		</thead>
		<?php foreach ($sections as $section): ?>
			<tbody<?= array_filter($section['fields'], fn ($f) => !$blank($f)) ? '' : ' class="es-blank"' ?>>
				<tr class="group"><td colspan="<?= $cols ?>"><?= e($section['title']) ?></td></tr>
				<?php foreach ($section['fields'] as $field): $empty = $blank($field) ? ' es-blank' : ''; ?>
					<?php if ($field['layout'] === 'corners'): ?>
						<tr class="setup-front<?= $empty ?>">
							<th class="es-label" rowspan="2"><?= e($field['label']) ?></th><td class="es-end">F</td>
							<?php foreach ($setups as $i => $s): ?><?= $cell($i, $field, 'FL', 'es-first') ?><?= $cell($i, $field, 'FR') ?><?php endforeach; ?>
							<td class="es-unit" rowspan="2"><?= e($field['unit']) ?></td>
						</tr>
						<tr class="setup-rear<?= $empty ?>">
							<td class="es-end">R</td>
							<?php foreach ($setups as $i => $s): ?><?= $cell($i, $field, 'RL', 'es-first') ?><?= $cell($i, $field, 'RR') ?><?php endforeach; ?>
						</tr>
					<?php elseif ($field['layout'] === 'axle'): ?>
						<tr class="setup-front<?= $empty ?>">
							<th class="es-label" rowspan="2"><?= e($field['label']) ?></th><td class="es-end">F</td>
							<?php foreach ($setups as $i => $s): ?><?= $cell($i, $field, 'F', 'es-first', 2) ?><?php endforeach; ?>
							<td class="es-unit" rowspan="2"><?= e($field['unit']) ?></td>
						</tr>
						<tr class="setup-rear<?= $empty ?>">
							<td class="es-end">R</td>
							<?php foreach ($setups as $i => $s): ?><?= $cell($i, $field, 'R', 'es-first', 2) ?><?php endforeach; ?>
						</tr>
					<?php else: ?>
						<tr class="<?= trim($empty) ?>">
							<th class="es-label"><?= e($field['label']) ?></th><td class="es-end"></td>
							<?php foreach ($setups as $i => $s): ?><?= $cell($i, $field, '', 'es-first', 2) ?><?php endforeach; ?>
							<td class="es-unit"><?= e($field['unit']) ?></td>
						</tr>
					<?php endif; ?>
				<?php endforeach; ?>
			</tbody>
		<?php endforeach; ?>
		<tbody>
			<tr class="group"><td colspan="<?= $cols ?>">About each</td></tr>
			<tr>
				<th class="es-label">Measured with</th><td class="es-end"></td>
				<?php foreach ($setups as $i => $s): ?><td colspan="2" class="es-first es-text<?= $i % 2 ? ' es-alt' : '' ?>"><?= e((string) $s['conditions']) ?></td><?php endforeach; ?>
				<td></td>
			</tr>
			<tr>
				<th class="es-label">Notes</th><td class="es-end"></td>
				<?php foreach ($setups as $i => $s): ?><td colspan="2" class="es-first es-text<?= $i % 2 ? ' es-alt' : '' ?>"><?= e((string) $s['notes']) ?></td><?php endforeach; ?>
				<td></td>
			</tr>
		</tbody>
	</table>
	</div>
<?php endif; ?>
