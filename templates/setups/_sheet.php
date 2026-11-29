<?php
/**
 * A setup laid out like a paper setup sheet: one row per field, corner
 * fields across FL FR RL RR, axle fields across Front / Rear.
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
	<?php foreach ($sections as $section): ?>
		<tbody>
			<tr class="group"><td colspan="6"><?= e($section['title']) ?></td></tr>
			<?php
			$hasCorners = (bool) array_filter($section['fields'], fn ($f) => $f['layout'] === 'corners');
			if ($hasCorners): ?>
				<tr class="corner-head"><td></td><td>FL</td><td>FR</td><td>RL</td><td>RR</td><td></td></tr>
			<?php endif; ?>
			<?php foreach ($section['fields'] as $field): ?>
				<tr>
					<td class="setup-label"><?= e($field['label']) ?></td>
					<?php if ($field['layout'] === 'corners'): ?>
						<?php foreach (SetupSheet::CORNERS as $c): ?><td class="setup-val"><?= $cellValue($field, $c) ?></td><?php endforeach; ?>
					<?php elseif ($field['layout'] === 'axle'): ?>
						<td class="setup-val" colspan="2"><span class="axle">F</span> <?= $cellValue($field, 'F') ?></td>
						<td class="setup-val" colspan="2"><span class="axle">R</span> <?= $cellValue($field, 'R') ?></td>
					<?php else: ?>
						<td class="setup-val" colspan="4"><?= $cellValue($field, '') ?></td>
					<?php endif; ?>
					<td class="unit"><?= e($field['unit']) ?></td>
				</tr>
			<?php endforeach; ?>
		</tbody>
	<?php endforeach; ?>
</table>
</div>
