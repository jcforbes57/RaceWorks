<?php
/** Shared header and tabs for every event page; the tab's own content is $body. */
$base = '/events/' . $event['id'];
$tabs = [
	'overview' => [$base, 'Overview'],
	'roster' => [$base . '/roster', 'Roster'],
	'sessions' => [$base . '/sessions', 'Sessions'],
	'logistics' => [$base . '/logistics', 'Logistics'],
	'doc' => [$base . '/doc', 'Team doc'],
	'strategy' => [$base . '/strategy', 'Run sheets'],
	'notes' => [$base . '/notes', 'Notes'],
	'debrief' => [$base . '/debrief', 'Debrief'],
];
?>
<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/events')) ?>">Events</a></div>
		<h1><?= e($event['name']) ?></h1>
		<div class="meta">
			<?= e(fmt_date_range($event['start_date'], $event['end_date'])) ?>
			<?php if ($event['track']): ?>
				<span class="sep">/</span><a href="<?= e(url('/tracks/' . $event['track']['id'])) ?>"><?= e($event['track']['name']) ?></a>
				<?php if ($event['layout']): ?><span class="muted"> · <?= e($event['layout']['name']) ?> <?= e(dist($event['layout']['length_km'], 3)) ?></span><?php endif; ?>
			<?php endif; ?>
			<?php if ($event['series']): ?><span class="sep">/</span><?= e($event['series']['short_name'] ?: $event['series']['name']) ?><?php endif; ?>
			<?php if (($event['fueling'] ?? 'rig') === 'jugs'): ?><span class="sep">/</span>fuel jugs<?php endif; ?>
			<span class="sep">/</span><span class="st st-<?= e($event['status']) ?>"><?= e($event['status']) ?></span>
		</div>
	</div>
	<div class="actions">
		<a class="btn" href="<?= e(url('/events/' . $event['id'] . '/clock')) ?>" target="_blank" rel="noopener">Pit clock</a>
		<?php if (can('core.edit')): ?><a class="btn" href="<?= e(url('/events/' . $event['id'] . '/edit')) ?>">Edit event</a><?php endif; ?>
	</div>
</div>
<nav class="tabs" aria-label="Event sections">
	<?php foreach ($tabs as $key => [$href, $label]): ?>
		<a href="<?= e(url($href)) ?>"<?= $tab === $key ? ' class="active" aria-current="page"' : '' ?>><?= e($label) ?></a>
	<?php endforeach; ?>
</nav>
<?= $body ?>
