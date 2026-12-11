<?php
/**
 * A setup laid out like the car seen from above: a corner field is two rows, front over rear, with left and right
 * across (FL FR / RL RR), so each value sits where its wheel is. An axle field is front over rear; a one-value
 * field is one row.
 *
 * $values         the setup's values
 * $compare        optional: values to compare against (changed cells are
 *                 highlighted and show the difference)
 * $inputs         true to draw text inputs instead of values (the form)
 */
use RaceWorks\SetupSheet;

$compare = $compare ?? null;
$inputs = $inputs ?? false;
$cellValue = function (array $field, string $slot) use ($values, $compare, $inputs) {
	$v = SetupSheet::value($values, $field, $slot);
	if ($inputs) {
		$name = 'v[' . $field['key'] . '][' . ($slot === '' ? '_' : $slot) . ']';
		$was = $compare !== null ? SetupSheet::value($compare, $field, $slot) : null;
		return '<input name="' . e($name) . '" value="' . e($v) . '" autocomplete="off" inputmode="text"'
			. ($was !== null && $was !== '' ? ' data-was="' . e($was) . '"' : '') . ' aria-label="' . e($field['label'] . ' ' . $slot) . '">';
	}
	if ($compare === null) {
		return e($v);
	}
	$old = SetupSheet::value($compare, $field, $slot);
	if ($old === $v) {
		return e($v);
	}
	$delta = (is_numeric($old) && is_numeric($v)) ? SetupSheet::formatDelta((float) $v - (float) $old) : '';
	return '<span class="changed" title="was ' . e($old === '' ? 'blank' : $old) . '">' . e($v === '' ? '—' : $v) . '</span>'
		. ($delta !== '' ? '<span class="delta">' . e($delta) . '</span>' : '<span class="delta">was ' . e($old === '' ? '—' : $old) . '</span>');
};
?>
<div class="table-scroll">
<table class="grid setup-sheet<?= $inputs ? ' setup-form' : '' ?>">
	<colgroup><col class="setup-label-col"><col class="setup-end-col"><col class="setup-val-col"><col class="setup-val-col"><col class="setup-unit-col"></colgroup>
	<?php foreach ($sections as $section): ?>
		<tbody>
			<tr class="group"><td colspan="5"><?= e($section['title']) ?></td></tr>
			<?php if (array_filter($section['fields'], fn ($f) => $f['layout'] === 'corners')): ?>
				<tr class="corner-head"><td></td><td></td><td>Left</td><td>Right</td><td></td></tr>
			<?php endif; ?>
			<?php foreach ($section['fields'] as $field): ?>
				<?php if ($field['layout'] === 'corners'): ?>
					<tr class="setup-front">
						<td class="setup-label" rowspan="2"><?= e($field['label']) ?></td>
						<td class="setup-end" title="Front">F</td>
						<td class="setup-val"><?= $cellValue($field, 'FL') ?></td>
						<td class="setup-val"><?= $cellValue($field, 'FR') ?></td>
						<td class="unit" rowspan="2"><?= e($field['unit']) ?></td>
					</tr>
					<tr class="setup-rear">
						<td class="setup-end" title="Rear">R</td>
						<td class="setup-val"><?= $cellValue($field, 'RL') ?></td>
						<td class="setup-val"><?= $cellValue($field, 'RR') ?></td>
					</tr>
				<?php elseif ($field['layout'] === 'axle'): ?>
					<tr class="setup-front">
						<td class="setup-label" rowspan="2"><?= e($field['label']) ?></td>
						<td class="setup-end" title="Front">F</td>
						<td class="setup-val" colspan="2"><?= $cellValue($field, 'F') ?></td>
						<td class="unit" rowspan="2"><?= e($field['unit']) ?></td>
					</tr>
					<tr class="setup-rear">
						<td class="setup-end" title="Rear">R</td>
						<td class="setup-val" colspan="2"><?= $cellValue($field, 'R') ?></td>
					</tr>
				<?php else: ?>
					<tr>
						<td class="setup-label"><?= e($field['label']) ?></td>
						<td class="setup-end"></td>
						<td class="setup-val" colspan="2"><?= $cellValue($field, '') ?></td>
						<td class="unit"><?= e($field['unit']) ?></td>
					</tr>
				<?php endif; ?>
			<?php endforeach; ?>
		</tbody>
	<?php endforeach; ?>
</table>
</div>
