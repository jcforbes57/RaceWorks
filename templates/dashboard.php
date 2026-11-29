<div class="page-head">
	<div>
		<div class="eyebrow"><?= e(date('l, F j', strtotime($today))) ?></div>
		<h1><?= e(team()['name'] ?? 'RaceWorks') ?></h1>
	</div>
	<div class="actions">
		<?php if (can('garage.edit')): ?><a class="btn" href="<?= e(url('/garage/wear')) ?>">Enter tread</a><?php endif; ?>
		<?php if (can('core.edit')): ?><a class="btn btn-primary" href="<?= e(url('/events/new')) ?>">Add event</a><?php endif; ?>
	</div>
</div>

<div class="cols-main">
	<div>
		<?php if ($next): ?>
			<div class="section-head">
				<h2>Next up</h2>
				<div class="actions"><a href="<?= e(url('/events/' . $next['id'])) ?>">Open event</a></div>
			</div>
			<div class="next-event">
				<h3 class="next-title"><a href="<?= e(url('/events/' . $next['id'])) ?>"><?= e($next['name']) ?></a></h3>
				<div class="meta"><?= e(fmt_date_range($next['start_date'], $next['end_date'])) ?><?= $next['track_name'] ? '<span class="sep">/</span>' . e($next['track_name']) : '' ?>
					<?php
					$daysOut = (int) floor((strtotime($next['start_date']) - strtotime($today)) / 86400);
					if ($daysOut > 0): ?><span class="sep">/</span><strong><?= e(plural($daysOut, 'day')) ?></strong> away<?php elseif ($next['start_date'] <= $today): ?><span class="sep">/</span><strong class="st st-ok">Underway</strong><?php endif; ?>
				</div>
				<?php if ($openItems): ?>
					<ul class="plain open-items">
						<?php foreach (array_slice($openItems, 0, 6) as $item): ?>
							<li><span class="tbd">TBD</span> <a href="<?= e(url($item['href'])) ?>"><?= e($item['text']) ?></a></li>
						<?php endforeach; ?>
						<?php if (count($openItems) > 6): ?><li class="muted">and <?= e(count($openItems) - 6) ?> more</li><?php endif; ?>
					</ul>
				<?php else: ?>
					<p class="muted">No open items.</p>
				<?php endif; ?>
			</div>
		<?php endif; ?>

		<div class="section-head">
			<h2>Upcoming events</h2>
			<div class="actions"><a href="<?= e(url('/events')) ?>">All events</a></div>
		</div>
		<?php if (!$events): ?>
			<p class="empty">Nothing scheduled. <?php if (can('core.edit')): ?><a href="<?= e(url('/events/new')) ?>">Add an event</a>.<?php endif; ?></p>
		<?php else: ?>
			<table class="grid">
				<tbody>
				<?php foreach ($events as $ev): ?>
					<tr>
						<td class="nowrap"><?= e(fmt_date_range($ev['start_date'], $ev['end_date'])) ?></td>
						<td><a href="<?= e(url('/events/' . $ev['id'])) ?>"><?= e($ev['name']) ?></a></td>
						<td class="hide-sm"><?= e($ev['track_short'] ?: $ev['track_name']) ?></td>
						<td><span class="st st-<?= e($ev['status']) ?>"><?= e($ev['status']) ?></span></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>

		<div class="section-head">
			<h2>Cars</h2>
			<div class="actions"><a href="<?= e(url('/assets')) ?>">Fleet</a></div>
		</div>
		<?php if (!$cars): ?>
			<p class="empty">No cars yet. <?php if (can('core.edit')): ?><a href="<?= e(url('/assets/new')) ?>">Add a car</a>.<?php endif; ?></p>
		<?php else: ?>
			<table class="grid">
				<thead><tr><th>Car</th><th class="num">Track distance</th><th class="num hide-sm">Sessions</th><th class="num">Last run</th></tr></thead>
				<tbody>
				<?php foreach ($cars as $car): $d = $distances[$car['id']] ?? null; ?>
					<tr>
						<td><a href="<?= e(url('/assets/' . $car['id'])) ?>"><?= e($car['nickname']) ?></a><span class="sub"><?= e(trim($car['year'] . ' ' . $car['make'] . ' ' . $car['model'])) ?></span></td>
						<td class="num"><?= e(dist((float) $car['base_km'] + (float) ($d['km'] ?? 0))) ?></td>
						<td class="num hide-sm"><?= e($d['sessions'] ?? 0) ?></td>
						<td class="num"><?= e($d ? fmt_dt($d['last_run'], null, 'M j, Y') : '—') ?></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>
	</div>

	<div>
		<div class="section-head">
			<h2>Needs a look</h2>
			<div class="actions"><a href="<?= e(url('/garage')) ?>">Garage</a></div>
		</div>
		<?php if (!$attention): ?>
			<p class="empty">No parts near their limits.</p>
		<?php else: ?>
			<ul class="plain attention">
				<?php foreach ($attention as $p): ?>
					<li>
						<a class="mono" href="<?= e(url('/parts/' . $p['id'])) ?>"><?= e($p['serial']) ?></a>
						<span class="muted"><?= e($p['type_name']) ?><?= $p['location'] ? ' · ' . e($p['location']['nickname'] . ' ' . $p['location']['position']) : '' ?></span>
						<div class="flag-note"><?= e(implode(' · ', $p['flags'])) ?></div>
					</li>
				<?php endforeach; ?>
			</ul>
		<?php endif; ?>

		<div class="section-head">
			<h2>Recent changes</h2>
			<div class="actions"><a href="<?= e(url('/settings/history')) ?>">Change log</a></div>
		</div>
		<?php if (!$recent): ?>
			<p class="empty">No changes yet.</p>
		<?php else: ?>
			<ul class="plain activity">
				<?php foreach ($recent as $a): ?>
					<li><span class="muted small"><?= e(fmt_dt($a['created_at'], null, 'M j g:i A')) ?></span>
						<?= e($a['user_name'] ?? 'System') ?> <?= e(\RaceWorks\Controllers\SettingsController::describe($a)) ?></li>
				<?php endforeach; ?>
			</ul>
		<?php endif; ?>
	</div>
</div>
