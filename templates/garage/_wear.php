<?php
/**
 * Latest wear reading for a decorated part: "I 6.2  C 6.8  O 5.9" for tires,
 * a single thickness for discs and pads, or inner/outer pad from a checklist. Values at or under the part type's
 * minimum are marked .low.
 */
$w = $part['wear'];
$min = $part['min_wear_mm'] !== null ? (float) $part['min_wear_mm'] : null;
$fmt = function ($mm) use ($min) {
	if ($mm === null) {
		return '–';
	}
	$text = e(tread($mm));
	return ($min !== null && (float) $mm <= $min) ? '<span class="low">' . $text . '</span>' : $text;
};
if ($part['category'] === 'tire'): ?>
I <?= $fmt($w['inside_mm']) ?> &nbsp;C <?= $fmt($w['center_mm']) ?> &nbsp;O <?= $fmt($w['outside_mm']) ?> <span class="muted"><?= e(\RaceWorks\Core\Units::treadLabel(tread_unit())) ?></span>
<?php elseif ($w && ($w['inside_mm'] !== null || $w['outside_mm'] !== null)): ?>
In <?= $fmt($w['inside_mm']) ?> &nbsp;Out <?= $fmt($w['outside_mm']) ?> <span class="muted"><?= e(\RaceWorks\Core\Units::treadLabel(tread_unit())) ?></span>
<?php else: ?>
<?= $fmt($w['center_mm']) ?> <span class="muted"><?= e(\RaceWorks\Core\Units::treadLabel(tread_unit())) ?></span>
<?php endif;
