<?php
/**
 * One checklist. The header mirrors the paper work list (event, track, car,
 * next session, grid closed, start, length); public/js/checklist.js draws the
 * items from #checklist-boot and saves each check as it's made.
 */
?>
<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/checklists')) ?>">Checklists</a><?= $event ? ' / <a href="' . e(url('/events/' . $event['id'])) . '">' . e($event['name']) . '</a>' : '' ?></div>
		<h1><?= e($list['title']) ?></h1>
	</div>
	<div class="actions">
		<?php if ($plan): ?><a class="btn" href="<?= e(url('/strategy/' . $plan['id'])) ?>">Run sheet</a><?php endif; ?>
		<button type="button" class="btn" onclick="window.print()">Print</button>
	</div>
</div>

<dl class="checklist-head">
	<div><dt>Date</dt><dd><?= e(fmt_dt($list['created_at'], $zone, 'D M j, Y')) ?></dd></div>
	<?php if ($event): ?><div><dt>Event</dt><dd><?= e($event['name']) ?></dd></div><?php endif; ?>
	<?php if ($track): ?><div><dt>Track</dt><dd><?= e($track['name']) ?></dd></div><?php endif; ?>
	<?php if ($entry): ?><div><dt>Car</dt><dd><?= e(($entry['race_number'] ? '#' . $entry['race_number'] . ' · ' : '') . $entry['nickname']) ?></dd></div><?php endif; ?>
	<?php foreach ($crew as $role => $who): ?><div><dt><?= e($role) ?></dt><dd><?= e($who) ?></dd></div><?php endforeach; ?>
	<?php if ($plan): ?>
		<div><dt>Next session</dt><dd><a href="<?= e(url('/strategy/' . $plan['id'])) ?>"><?= e($plan['name']) ?></a></dd></div>
		<div><dt>Grid closed</dt><dd><?= $plan['pregrid_at'] ? e(fmt_dt($plan['pregrid_at'], $zone, 'D g:i A')) : '—' ?></dd></div>
		<div><dt>Session start</dt><dd><?= $plan['race_start_at'] ? e(fmt_dt($plan['race_start_at'], $zone, 'D g:i A')) : '—' ?></dd></div>
		<div><dt>Length</dt><dd><?= e(fmt_ms((int) $plan['race_length_ms'], true, 0)) ?></dd></div>
	<?php endif; ?>
	<?php if ($previous): ?><div><dt>Previous session</dt><dd><a href="<?= e(url('/strategy/' . $previous['id'])) ?>"><?= e($previous['name']) ?></a></dd></div><?php endif; ?>
</dl>

<div class="checklist-progress" id="checklist-progress" aria-live="polite"></div>
<div id="checklist-root"></div>
<?php if (!$plan): ?><p class="hint">Not linked to a run sheet, so linked items (fuel, tires, pressures) are only recorded here.</p><?php endif; ?>

<script type="application/json" id="checklist-boot"><?= json_encode($boot, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE) ?></script>
<script src="<?= e(asset('js/checklist.js')) ?>" defer></script>
