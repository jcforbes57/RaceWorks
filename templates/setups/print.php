<?php
/**
 * The printed setup sheet: the car from above with each corner's values beside its wheel, the front's and rear's
 * above and below it, then the rest of the sheet by section. Every field comes from the setup's template, so a car's
 * sheet lists what that car's template asks for; a blank value prints as a line to write on.
 */
use RaceWorks\SetupSheet;

$car = SetupSheet::onCar($sections);
$cornerNames = ['FL' => 'Left front', 'FR' => 'Right front', 'RL' => 'Left rear', 'RR' => 'Right rear'];
/** A box's rows: label, value, unit; a small heading wherever the run moves to another section. */
$rows = function (array $entries) use ($values): string {
	$html = '';
	$sectionsIn = array_unique(array_column($entries, 'section'));
	$last = null;
	foreach ($entries as $x) {
		if (count($sectionsIn) > 1 && $x['section'] !== $last) {
			$html .= '<tr class="sp-sub"><td colspan="3">' . e($x['section']) . '</td></tr>';
		}
		$last = $x['section'];
		$v = SetupSheet::value($values, $x['field'], $x['slot']);
		$html .= '<tr><th>' . e($x['field']['label']) . '</th><td class="sp-val' . ($v === '' ? ' sp-blank' : '') . '">' . e($v) . '</td>'
			. '<td class="sp-unit">' . e($x['field']['unit']) . '</td></tr>';
	}
	return $html;
};
$box = function (string $class, string $title, array $entries) use ($rows): string {
	if (!$entries) {
		return '<div class="sp-box sp-empty ' . $class . '"></div>';
	}
	return '<div class="sp-box ' . $class . '"><div class="sp-title">' . e($title) . '</div><table>' . $rows($entries) . '</table></div>';
};
$crew = entry_crew(null, $setup['event_id'], $setup['asset_id']);
?>
<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title><?= e($setup['nickname'] . ' · ' . $setup['name']) ?> · Setup</title>
	<link rel="stylesheet" href="<?= e(asset('css/rw.css')) ?>">
</head>
<body class="doc-body">
	<div class="doc-print-bar no-print">
		<button type="button" class="btn btn-primary" onclick="window.print()">Print / Save as PDF</button>
	</div>
	<article class="doc-paper setup-paper">
		<header class="sp-head">
			<div class="sp-box sp-notes">
				<div class="sp-title">Measured with</div>
				<p><?= $setup['conditions'] ? e($setup['conditions']) : '<span class="sp-blank-line"></span>' ?></p>
			</div>
			<div class="sp-box sp-name">
				<div class="sp-title">Setup</div>
				<strong><?= e($setup['name']) ?></strong>
				<div><?= e(\RaceWorks\Controllers\SetupsController::KIND_LABELS[$setup['kind']] ?? '') ?></div>
			</div>
			<div class="sp-box sp-meta">
				<table>
					<tr><th>Car</th><td><?= e($setup['nickname']) ?><?php $model = trim($setup['year'] . ' ' . $setup['make'] . ' ' . $setup['model']); ?><?= $model !== '' ? ' · ' . e($model) : '' ?></td></tr>
					<tr><th>Event</th><td><?= e($setup['event_name'] ?? '') ?></td></tr>
					<tr><th>Date</th><td><?= e(fmt_dt($setup['created_at'], null, 'M j, Y g:i A')) ?></td></tr>
					<?php foreach ($crew as $role => $who): ?><tr><th><?= e($role) ?></th><td><?= e($who) ?></td></tr><?php endforeach; ?>
					<tr><th>Team</th><td><?= e($team['name'] ?? '') ?></td></tr>
				</table>
			</div>
		</header>

		<section class="sp-car" aria-label="The car">
			<?= $box('sp-fl', $cornerNames['FL'], $car['corners']['FL']) ?>
			<?= $box('sp-front', 'Front', $car['front']) ?>
			<?= $box('sp-fr', $cornerNames['FR'], $car['corners']['FR']) ?>
			<div class="sp-drawing"><?= partial('setups/_car') ?></div>
			<?= $box('sp-rl', $cornerNames['RL'], $car['corners']['RL']) ?>
			<?= $box('sp-rear', 'Rear', $car['rear']) ?>
			<?= $box('sp-rr', $cornerNames['RR'], $car['corners']['RR']) ?>
		</section>

		<?php if ($car['rest']): ?>
			<section class="sp-rest">
				<?php foreach ($car['rest'] as $section): ?>
					<?= $box('', $section['title'], array_map(fn ($f) => ['section' => $section['title'], 'field' => $f, 'slot' => ''], $section['fields'])) ?>
				<?php endforeach; ?>
			</section>
		<?php endif; ?>

		<div class="sp-box sp-notes-box">
			<div class="sp-title">Notes</div>
			<?php if ($setup['notes']): ?><div class="doc-text"><?= rich($setup['notes']) ?></div><?php else: ?><div class="sp-write"></div><?php endif; ?>
		</div>
		<p class="doc-foot">RaceWorks · <?= e($setup['template_name']) ?></p>
	</article>
</body>
</html>
