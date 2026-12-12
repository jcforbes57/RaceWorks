<?php
/**
 * A track: its layouts, details and the team's events there.
 * $editable: the team may change the track itself (a shared one only a RaceWorks admin changes);
 * $shared: shared tracks the team's own track might be, to switch to; $original: the shared track it was copied from.
 */
$isShared = (int) $track['is_shared'] === 1;
$edit = can('core.edit') && $editable;
?>
<?= page_head($track['name'], [['Tracks', '/tracks']], [
	'meta' => implode('<span class="sep">/</span>', array_map('e', array_filter([trim($track['city'] . ($track['state'] ? ', ' . $track['state'] : ''), ', '), $track['timezone']])))
		. ($isShared ? '<span class="sep">/</span><span class="st st-spare">Shared</span>' : ''),
	'actions' => '<a class="btn" href="' . e(url('/tracks/' . $track['id'] . '/sectors')) . '">' . ($edit ? 'Sectors and corners' : 'View sectors') . '</a>'
		. ($isShared && can('core.edit') ? '<a class="btn" href="' . e(url('/tracks/' . $track['id'] . '/team')) . '">Your team\'s details</a>' : '')
		. ($isShared && !$track['own'] && can('core.edit') ? post_button('/tracks/' . $track['id'] . '/copy', 'Make my own copy', 'btn',
			'Make your team its own copy of ' . $track['name'] . ', with its layouts, map, sectors and corners? Your events here move to the copy, and you stop seeing changes made to the shared track.') : '')
		. ($edit ? '<a class="btn" href="' . e(url('/tracks/' . $track['id'] . '/edit')) . '">Edit track</a>' : ''),
]) ?>

<?php if ($isShared): ?>
	<p class="hint">Shared with every team on RaceWorks<?= $track['own'] ? ', made by your team' : '' ?>. <?= $editable ? 'As a RaceWorks admin you change it for everyone.' : 'Only a RaceWorks admin changes it: make your own copy to change it for your team.' ?> Distance and drive time from your shop, and notes, are your team's own.</p>
<?php elseif ($original): ?>
	<p class="hint">Your team's own copy of the shared <a href="<?= e(url('/tracks/' . $original['id'])) ?>"><?= e($original['name']) ?></a>: changes to either don't reach the other.</p>
<?php endif; ?>
<?php if ($shared && can('core.edit')): ?>
	<form method="post" action="<?= e(url('/tracks/' . $track['id'] . '/switch')) ?>" class="notice notice-ok track-switch" data-confirm="Use the shared track instead? Your events and sessions here move to it (each layout to the one of the same name, or the nearest length) and this track is deleted, with its own layouts, map, sectors and corners.">
		<?= csrf_field() ?>
		<span>RaceWorks has a shared version of this track, kept up to date for every team:</span>
		<select name="shared" aria-label="Shared track">
			<?php foreach ($shared as $s): ?><option value="<?= e($s['id']) ?>"><?= e($s['name'] . ($s['city'] ? ' (' . $s['city'] . ')' : '')) ?></option><?php endforeach; ?>
		</select>
		<button type="submit" class="btn">Use the shared track instead</button>
	</form>
<?php endif; ?>

<div class="figures">
	<div class="figure"><span class="val"><?= e(count($events)) ?></span><span class="lbl">Events</span></div>
	<div class="figure"><span class="val"><?= e($totals['sessions']) ?></span><span class="lbl">Sessions run</span></div>
	<div class="figure"><span class="val"><?= e(fmt_num($totals['laps'])) ?></span><span class="lbl">Laps</span></div>
	<div class="figure"><span class="val"><?= e(fmt_num(\RaceWorks\Core\Units::kmTo((float) $totals['km'], distance_unit()))) ?><small><?= e(distance_unit()) ?></small></span><span class="lbl">Distance here</span></div>
</div>

<div class="cols">
	<div>
		<div class="section-head">
			<h2>Layouts</h2>
			<div class="actions"><?php if ($edit): ?><a href="<?= e(url('/layouts/new', ['track_id' => $track['id']])) ?>">+ Add layout</a><?php endif; ?></div>
		</div>
		<?php if (!$layouts): ?>
			<p class="empty">Add a layout so sessions here can turn laps into distance.</p>
		<?php else: ?>
			<table class="grid">
				<thead><tr><th>Layout</th><th class="num">Length</th><th class="num">Turns</th><th>Direction</th><th class="act"></th></tr></thead>
				<tbody>
				<?php foreach ($layouts as $l): ?>
					<tr>
						<td><?= e($l['name']) ?><?php if ($l['is_default']): ?> <span class="st st-ok">Default</span><?php endif; ?></td>
						<td class="num"><?= e(dist($l['length_km'], 3)) ?></td>
						<td class="num"><?= e($l['turns']) ?></td>
						<td><?= e($l['direction'] === 'cw' ? 'Clockwise' : ($l['direction'] === 'ccw' ? 'Counter-clockwise' : '')) ?></td>
						<td class="act"><?php if ($edit): ?><a href="<?= e(url('/layouts/' . $l['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>

		<h2>Details</h2>
		<dl class="kv">
			<?php if ($track['address']): ?><dt>Address</dt><dd><?= e($track['address']) ?><?= $track['postal_code'] ? ' ' . e($track['postal_code']) : '' ?></dd><?php endif; ?>
			<?php if ($track['distance_from_base_km'] !== null): ?><dt>From shop</dt><dd><?= e(dist($track['distance_from_base_km'], 0)) ?><?= $track['drive_minutes_from_base'] ? ' · ' . e(intdiv((int) $track['drive_minutes_from_base'], 60)) . 'h ' . e((int) $track['drive_minutes_from_base'] % 60) . 'm drive' : '' ?></dd><?php endif; ?>
			<?php if ($track['website_url']): ?><dt>Website</dt><dd><a href="<?= e($track['website_url']) ?>" target="_blank" rel="noopener"><?= e(preg_replace('#^https?://#', '', $track['website_url'])) ?></a></dd><?php endif; ?>
			<dt>Time zone</dt><dd><?= e($track['timezone']) ?></dd>
		</dl>
		<?php if ($track['notes']): ?><div class="prose"><?= rich($track['notes']) ?></div><?php endif; ?>
	</div>

	<div>
		<h2>Events here</h2>
		<?php if (!$events): ?>
			<p class="empty">None yet.</p>
		<?php else: ?>
			<table class="grid">
				<tbody>
				<?php foreach ($events as $ev): ?>
					<tr><td class="nowrap"><?= e(fmt_date_range($ev['start_date'], $ev['end_date'])) ?></td><td><a href="<?= e(url('/events/' . $ev['id'])) ?>"><?= e($ev['name']) ?></a><span class="sub"><?= e($ev['layout_name']) ?></span></td></tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>
		<?php if ($track['map_url']): ?>
			<h2>Track map</h2>
			<img class="figure-img" src="<?= e(media_url($track['map_url'])) ?>" alt="<?= e($track['name']) ?> map">
		<?php endif; ?>
		<?php if ($track['paddock_map_url']): ?>
			<h2>Paddock map</h2>
			<img class="figure-img" src="<?= e(media_url($track['paddock_map_url'])) ?>" alt="<?= e($track['name']) ?> paddock">
		<?php endif; ?>
	</div>
</div>
