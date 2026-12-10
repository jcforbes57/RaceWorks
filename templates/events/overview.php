<div class="cols-main">
	<div>
		<div class="section-head">
			<h2>Cars entered</h2>
			<div class="actions">
				<?php if (can('core.edit')): ?><a href="<?= e(url('/entries/new', ['event_id' => $event['id']])) ?>">+ Enter a car</a><?php endif; ?>
			</div>
		</div>
		<?php if (!$entries): ?>
			<p class="empty">No cars entered yet.</p>
		<?php else: ?>
			<table class="grid">
				<thead><tr><th>Car</th><th>Class</th><th>Number</th><th>Garage</th><th class="act"></th></tr></thead>
				<tbody>
				<?php foreach ($entries as $en): ?>
					<tr>
						<td><a href="<?= e(url('/garage/' . $en['asset_id'])) ?>"><?= e($en['nickname']) ?></a><span class="sub"><?= e(trim($en['year'] . ' ' . $en['make'] . ' ' . $en['model'])) ?></span></td>
						<td><?= e($en['class_name']) ?></td>
						<td class="mono"><?= $en['race_number'] !== null && $en['race_number'] !== '' ? '#' . e($en['race_number']) : '<span class="tbd">TBD</span>' ?></td>
						<td><?= e($en['garage']) ?></td>
						<td class="act"><?php if (can('core.edit')): ?><a href="<?= e(url('/entries/' . $en['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>

		<?php if ($event['highlights']): ?>
			<h2>Highlights</h2>
			<div class="prose"><?= rich($event['highlights']) ?></div>
		<?php endif; ?>

		<h2>At a glance</h2>
		<div class="figures">
			<div class="figure"><span class="val"><?= e($counts['crew']) ?></span><span class="lbl">On roster</span></div>
			<div class="figure"><span class="val"><?= e($counts['sessions']) ?></span><span class="lbl">Sessions</span></div>
			<div class="figure"><span class="val"><?= e($counts['plans']) ?></span><span class="lbl">Run sheets</span></div>
			<div class="figure<?= $openItems ? ' warn' : ' good' ?>"><span class="val"><?= e(count($openItems)) ?></span><span class="lbl">Open items</span></div>
		</div>

		<?php if ($event['notes']): ?>
			<h2>Internal notes</h2>
			<div class="prose"><?= rich($event['notes']) ?></div>
		<?php endif; ?>
	</div>

	<div>
		<div class="section-head"><h2>Open items</h2></div>
		<?php if (!$openItems): ?>
			<p class="empty">Nothing outstanding.</p>
		<?php else: ?>
			<ul class="plain open-items">
				<?php foreach ($openItems as $item): ?>
					<li><span class="tbd">TBD</span> <a href="<?= e(url($item['href'])) ?>"><?= e($item['text']) ?></a></li>
				<?php endforeach; ?>
			</ul>
		<?php endif; ?>

		<div class="section-head">
			<h2>Job lists</h2>
			<div class="actions"><?php if (can('jobs.edit')): ?><a href="<?= e(url('/job-lists/new', ['event_id' => $event['id']])) ?>">+ New list</a><?php endif; ?></div>
		</div>
		<?php if (!$jobLists): ?>
			<p class="empty">No job lists for this event.</p>
		<?php else: ?>
			<ul class="plain open-items">
				<?php foreach ($jobLists as $l): ?>
					<li><a href="<?= e(url('/job-lists/' . $l['id'])) ?>"><?= e($l['title']) ?></a> <span class="muted small"><?= e($l['done']) ?>/<?= e($l['total']) ?> done</span></li>
				<?php endforeach; ?>
			</ul>
		<?php endif; ?>
		<?php if ($jobTemplates && can('jobs.edit')): ?>
			<p class="small muted">From a template:
				<?php foreach ($jobTemplates as $i => $t): ?>
					<?= post_button('/job-lists/' . $t['id'] . '/copy', $t['title'], 'linkish', null, ['event_id' => $event['id']]) ?><?= $i < count($jobTemplates) - 1 ? ' · ' : '' ?>
				<?php endforeach; ?>
			</p>
		<?php endif; ?>

		<div class="section-head"><h2>Quick links</h2></div>
		<ul class="plain">
			<li><a href="<?= e(url('/events/' . $event['id'] . '/doc')) ?>">Team doc</a> <span class="muted">— printable itinerary</span></li>
			<li><a href="<?= e(url('/events/' . $event['id'] . '/schedule')) ?>">Schedule &amp; run sheets</a> <span class="muted">— sessions, live lap logs, fuel and stints</span></li>
			<?php if ($event['track']): ?><li><a href="<?= e(url('/tracks/' . $event['track']['id'])) ?>"><?= e($event['track']['name']) ?></a> <span class="muted">— track info</span></li><?php endif; ?>
		</ul>
	</div>
</div>
