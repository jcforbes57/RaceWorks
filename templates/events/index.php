<div class="page-head">
	<div>
		<h1>Events</h1>
		<div class="meta"><?= e(count($upcoming)) ?> upcoming · <?= e(count($past)) ?> past</div>
	</div>
	<div class="actions">
		<?php if (can('core.edit')): ?>
			<a class="btn" href="<?= e(url('/series')) ?>">Series</a>
			<a class="btn btn-primary" href="<?= e(url('/events/new')) ?>">Add event</a>
		<?php endif; ?>
	</div>
</div>

<?php foreach (['Upcoming' => $upcoming, 'Past' => $past] as $heading => $list): ?>
	<h2><?= e($heading) ?></h2>
	<?php if (!$list): ?>
		<p class="empty"><?= $heading === 'Upcoming' ? 'Nothing scheduled.' : 'No past events yet.' ?></p>
	<?php else: ?>
		<div class="table-scroll">
		<table class="grid">
			<thead><tr><th>Dates</th><th>Event</th><th>Track</th><th class="hide-sm">Series</th><th class="num">Cars</th><th class="num hide-sm">Crew</th><th>Status</th></tr></thead>
			<tbody>
			<?php foreach ($list as $ev): ?>
				<tr>
					<td class="nowrap"><?= e(fmt_date_range($ev['start_date'], $ev['end_date'])) ?></td>
					<td><a href="<?= e(url('/events/' . $ev['id'])) ?>"><?= e($ev['name']) ?></a></td>
					<td><?= e($ev['track_name']) ?></td>
					<td class="hide-sm"><?= e($ev['series_short'] ?: $ev['series_name']) ?></td>
					<td class="num"><?= e($ev['entry_count']) ?></td>
					<td class="num hide-sm"><?= e($ev['crew_count']) ?></td>
					<td><span class="st st-<?= e($ev['status']) ?>"><?= e($ev['status']) ?></span></td>
				</tr>
			<?php endforeach; ?>
			</tbody>
		</table>
		</div>
	<?php endif; ?>
<?php endforeach; ?>
