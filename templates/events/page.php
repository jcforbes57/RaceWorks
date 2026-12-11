<?php
/** Shared header and tabs for every event page; the tab's own content is $body. */
$base = '/events/' . $event['id'];
$tabs = [
	'overview' => [$base, 'Overview'],
	'roster' => [$base . '/roster', 'Roster'],
	'schedule' => [$base . '/schedule', 'Schedule'],
	'setups' => [$base . '/setups', 'Setups'],
	'logistics' => [$base . '/logistics', 'Logistics'],
	'doc' => [$base . '/doc', 'Team doc'],
	'notes' => [$base . '/notes', 'Notes'],
	'debrief' => [$base . '/debrief', 'Debrief'],
	'report' => [$base . '/report', 'Data'],
	'race' => [$base . '/race', 'Race report'],
];
?>
<?php ob_start(); ?>
	<?= e(fmt_date_range($event['start_date'], $event['end_date'])) ?>
	<?php if ($event['track']): ?>
		<span class="sep">/</span><a href="<?= e(url('/tracks/' . $event['track']['id'])) ?>"><?= e($event['track']['name']) ?></a>
		<?php if ($event['layout']): ?><span class="muted"> · <?= e($event['layout']['name']) ?> <?= e(dist($event['layout']['length_km'], 3)) ?></span><?php endif; ?>
	<?php endif; ?>
	<?php if ($event['series']): ?><span class="sep">/</span><?= e($event['series']['short_name'] ?: $event['series']['name']) ?><?php endif; ?>
	<?php if (($event['fueling'] ?? 'rig') === 'jugs'): ?><span class="sep">/</span>fuel jugs<?php endif; ?>
	<span class="sep">/</span><span class="st st-<?= e($event['status']) ?>"><?= e($event['status']) ?></span>
<?php $meta = ob_get_clean(); ?>
<?= page_head($event['name'], [['Events', '/events']], [
	'meta' => $meta,
	'actions' => '<a class="btn" href="' . e(url('/events/' . $event['id'] . '/clock')) . '" target="_blank" rel="noopener">Pit clock</a>'
		. (can('core.edit') ? '<a class="btn" href="' . e(url('/events/' . $event['id'] . '/edit')) . '">Edit event</a>' : ''),
]) ?>
<?= section_tabs($tabs, $tab, 'Event sections') ?>
<?= $body ?>
