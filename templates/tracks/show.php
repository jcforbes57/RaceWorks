<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/tracks')) ?>">Tracks</a></div>
		<h1><?= e($track['name']) ?></h1>
		<div class="meta"><?= e(trim($track['city'] . ($track['state'] ? ', ' . $track['state'] : ''))) ?><span class="sep">/</span><?= e($track['timezone']) ?></div>
	</div>
	<div class="actions">
		<a class="btn" href="<?= e(url('/tracks/' . $track['id'] . '/sectors')) ?>"><?= can('core.edit') ? 'Sectors and corners' : 'View sectors' ?></a>
		<?php if (can('core.edit')): ?><a class="btn" href="<?= e(url('/tracks/' . $track['id'] . '/edit')) ?>">Edit track</a><?php endif; ?>
	</div>
</div>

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
			<div class="actions"><?php if (can('core.edit')): ?><a href="<?= e(url('/layouts/new', ['track_id' => $track['id']])) ?>">+ Add layout</a><?php endif; ?></div>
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
						<td class="act"><?php if (can('core.edit')): ?><a href="<?= e(url('/layouts/' . $l['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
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
