<?php
/**
 * Where a part is, as a badge: its car and corner, Retired or Spare.
 * $part (a Garage::parts() row); $long: "On 979 FL" and the retirement date, for the part's own page.
 */
$long ??= false;
?>
<?php if ($part['status'] === 'installed'): ?>
	<span class="st st-installed"><?= $long ? 'On ' : '' ?><?= e($part['location']['nickname'] . ' ' . $part['location']['position']) ?></span>
<?php elseif ($part['status'] === 'retired'): ?>
	<span class="st st-retired">Retired<?= $long ? ' ' . e(fmt_date($part['retired_on'])) : '' ?></span>
<?php else: ?>
	<span class="st st-spare">Spare</span>
<?php endif; ?>
