<?php
$edit = can('logistics.edit');
$z = $event['zone'];
$ev = ['event_id' => $event['id']];
$slots = ['breakfast' => 'Breakfast', 'lunch' => 'Lunch', 'dinner' => 'Dinner'];
$daysByDate = array_column($days, null, 'day_date');
$scheduleByDate = [];
foreach ($schedule as $item) {
	$scheduleByDate[fmt_dt($item['starts_at'], $z, 'Y-m-d')][] = $item;
}
?>
<p class="hint">Everything on this tab feeds the <a href="<?= e(url('/events/' . $event['id'] . '/doc')) ?>">team doc</a>. Times are track local (<?= e($z) ?>).</p>

<!-- Links -->
<div class="section-head">
	<h2>Links</h2>
	<div class="actions"><?php if ($edit): ?><a href="<?= e(url('/links/new', $ev)) ?>">+ Add link</a><?php endif; ?></div>
</div>
<?php if (!$links): ?>
	<p class="empty">Event page, rule book, entry list, handbook… add the links your crew needs.</p>
<?php else: ?>
	<table class="grid">
		<tbody>
		<?php foreach ($links as $l): ?>
			<tr>
				<td><?= e($l['label']) ?></td>
				<td><a href="<?= e($l['url']) ?>" target="_blank" rel="noopener"><?= e($l['link_text'] ?: $l['url']) ?></a></td>
				<td class="act"><?php if ($edit): ?><a href="<?= e(url('/links/' . $l['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>

<!-- Travel -->
<div class="section-head">
	<h2>Travel</h2>
	<div class="actions"><?php if ($edit): ?><a href="<?= e(url('/travel/new', $ev)) ?>">+ Add travel</a><?php endif; ?></div>
</div>
<?php if (!$travel): ?>
	<p class="empty">Truck and trailer, flights, rental cars.</p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>What</th><th>Who</th><th>Departs</th><th>Arrives</th><th class="hide-sm">Ref</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($travel as $t): ?>
			<tr>
				<td><?= e($t['title']) ?><?php if ($t['is_tbd']): ?> <span class="tbd">TBD</span><?php endif; ?>
					<span class="sub"><?= e(trim(($t['from_place'] ? $t['from_place'] . ' → ' : '') . ($t['to_place'] ?? ''))) ?><?= $t['distance_km'] ? ' · ' . e(dist($t['distance_km'], 0)) : '' ?></span></td>
				<td><?= e($t['people_text']) ?></td>
				<td class="nowrap"><?= e(fmt_dt($t['depart_at'], $z, 'D M j g:i A')) ?></td>
				<td class="nowrap"><?= e(fmt_dt($t['arrive_at'], $z, 'D M j g:i A')) ?></td>
				<td class="hide-sm"><?= e(trim(($t['carrier'] ?? '') . ' ' . ($t['reference'] ?? ''))) ?></td>
				<td class="act"><?php if ($edit): ?><a href="<?= e(url('/travel/' . $t['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endif; ?>

<!-- Lodging -->
<div class="section-head">
	<h2>Lodging</h2>
	<div class="actions"><?php if ($edit): ?><a href="<?= e(url('/lodging/new', $ev)) ?>">+ Add lodging</a><?php endif; ?></div>
</div>
<?php if (!$lodgings): ?>
	<p class="empty">No lodging yet.</p>
<?php endif; ?>
<?php foreach ($lodgings as $l): ?>
	<div class="lodging">
		<h3><?= e($l['name']) ?><?php if ($l['is_tbd']): ?> <span class="tbd">TBD</span><?php endif; ?>
			<?php if ($edit): ?><a class="small" href="<?= e(url('/lodging/' . $l['id'] . '/edit')) ?>">Edit</a><?php endif; ?></h3>
		<dl class="kv">
			<?php if ($l['address']): ?><dt>Address</dt><dd><?= e($l['address']) ?></dd><?php endif; ?>
			<?php if ($l['check_in_at']): ?><dt>Check-in</dt><dd><?= e(fmt_dt($l['check_in_at'], $z, 'D M j, g:i A')) ?></dd><?php endif; ?>
			<?php if ($l['check_out_at']): ?><dt>Check-out</dt><dd><?= e(fmt_dt($l['check_out_at'], $z, 'D M j, g:i A')) ?></dd><?php endif; ?>
			<?php if ($l['drive_minutes_to_track']): ?><dt>To track</dt><dd><?= e($l['drive_minutes_to_track']) ?> min</dd><?php endif; ?>
			<?php if ($l['confirmation']): ?><dt>Confirmation</dt><dd class="mono"><?= e($l['confirmation']) ?></dd><?php endif; ?>
			<dt>Rooms</dt>
			<dd>
				<?php if (empty($guestsBy[$l['id']])): ?><span class="muted">Nobody assigned</span><?php endif; ?>
				<?php foreach ($guestsBy[$l['id']] ?? [] as $g): ?>
					<div><?= e(person_name($g)) ?><?= $g['room'] ? ' <span class="muted">· ' . e($g['room']) . '</span>' : '' ?>
						<?php if ($edit): ?><a class="small" href="<?= e(url('/guests/' . $g['id'] . '/edit')) ?>">edit</a><?php endif; ?></div>
				<?php endforeach; ?>
				<?php if ($edit): ?><a class="small" href="<?= e(url('/guests/new', ['lodging_id' => $l['id']])) ?>">+ Assign a room</a><?php endif; ?>
			</dd>
		</dl>
	</div>
<?php endforeach; ?>

<!-- Schedule -->
<div class="section-head">
	<h2>Schedule</h2>
	<div class="actions">
		<a href="<?= e(url('/events/' . $event['id'] . '/clock')) ?>" target="_blank" rel="noopener">Pit clock</a>
		<?php if ($edit): ?> · <a href="<?= e(url('/schedule/new', $ev)) ?>">+ Add item</a><?php endif; ?>
	</div>
</div>
<?php $clockUrl = $event['clock_token'] ? \RaceWorks\Controllers\DocController::absoluteUrl('/c/' . $event['clock_token']) : null; ?>
<p class="hint">The pit clock counts down to the next item marked <span class="tag">Sessions</span> and the next marked <span class="tag">Deadlines</span> (set on each item).
	<?php if ($clockUrl): ?>
		Screens without an account (a TV in the pit box) can show it at <code data-select-all><?= e($clockUrl) ?></code>
		<?php if ($edit): ?><?= post_button('/events/' . $event['id'] . '/clock/share', 'Turn off', 'linkish', 'Turn off the pit clock link? Screens using it stop updating.', ['enable' => '0']) ?><?php endif; ?>
	<?php elseif ($edit): ?>
		<?= post_button('/events/' . $event['id'] . '/clock/share', 'Make a link for screens without an account', 'linkish', null, ['enable' => '1']) ?>
	<?php endif; ?>
</p>
<?php foreach ($dates as $date => $label): ?>
	<?php $day = $daysByDate[$date] ?? null; ?>
	<div class="day-block">
		<h3><?= e(date('l, F j', strtotime($date))) ?><?= $day && $day['title'] !== '' ? ' — ' . e($day['title']) : '' ?>
			<?php if ($edit && $day): ?><a class="small" href="<?= e(url('/days/' . $day['id'] . '/edit')) ?>"><?= $day['title'] === '' ? 'name this day' : 'edit' ?></a><?php endif; ?></h3>
		<?php if (empty($scheduleByDate[$date])): ?>
			<p class="empty small">Nothing scheduled.</p>
		<?php else: ?>
			<table class="grid">
				<tbody>
				<?php foreach ($scheduleByDate[$date] as $item): ?>
					<tr>
						<td class="nowrap col-time"><?= e(fmt_dt($item['starts_at'], $z, 'g:i A')) ?><?= $item['ends_at'] ? ' – ' . e(fmt_dt($item['ends_at'], $z, 'g:i A')) : '' ?></td>
						<td><?= $item['is_highlight'] ? '<strong>' . e($item['title']) . '</strong>' : e($item['title']) ?><?= $item['location'] ? ' <span class="muted">· ' . e($item['location']) . '</span>' : '' ?>
							<?php if (!$item['is_internal']): ?><span class="sub">Series schedule</span><?php endif; ?>
							<?php if (($item['clock_side'] ?? 'hide') !== 'hide'): ?><span class="tag" title="On the pit clock"><?= $item['clock_side'] === 'right' ? 'Deadlines' : 'Sessions' ?></span><?php endif; ?></td>
						<td class="act"><?php if ($edit): ?><a href="<?= e(url('/schedule/' . $item['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
					</tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>
	</div>
<?php endforeach; ?>

<!-- Food -->
<div class="section-head" id="food">
	<h2>Food</h2>
	<div class="actions">
		<?php if ($edit): ?>
			<?= post_button('/events/' . $event['id'] . '/meals/fill', 'Fill empty days', 'linkish') ?>
			<a href="<?= e(url('/meals/new', $ev)) ?>">+ Add meal</a>
		<?php endif; ?>
	</div>
</div>
<div class="table-scroll">
<table class="grid meals-grid">
	<thead><tr><th>Day</th><?php foreach ($slots as $label): ?><th><?= e($label) ?></th><?php endforeach; ?></tr></thead>
	<tbody>
	<?php foreach ($dates as $date => $label): ?>
		<tr>
			<td class="nowrap"><?= e($label) ?></td>
			<?php foreach ($slots as $slot => $slotLabel): ?>
				<?php $m = $mealGrid[$date][$slot] ?? null; ?>
				<td>
					<?php if ($m): ?>
						<?php if ($m['is_tbd'] || !$m['description']): ?><span class="tbd">TBD</span><?php endif; ?>
						<?= e($m['description']) ?>
						<?php if ($m['time_text']): ?><span class="sub"><?= e($m['time_text']) ?><?= $m['location'] ? ' · ' . e($m['location']) : '' ?></span><?php endif; ?>
						<?php if ($edit): ?><a class="small" href="<?= e(url('/meals/' . $m['id'] . '/edit')) ?>">edit</a><?php endif; ?>
					<?php elseif ($edit): ?>
						<a class="small muted" href="<?= e(url('/meals/new', $ev + ['day' => $date, 'slot' => $slot])) ?>">+ add</a>
					<?php endif; ?>
				</td>
			<?php endforeach; ?>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
</div>

<!-- Text blocks -->
<div class="section-head">
	<h2>Doc text</h2>
	<div class="actions"><?php if ($edit): ?><a href="<?= e(url('/settings/blocks')) ?>">Team defaults</a><?php endif; ?></div>
</div>
<p class="hint">Sections like Attire come from the team's default text. Override one for just this event when it needs to differ.</p>
<table class="grid">
	<thead><tr><th>Section</th><th>Using</th><th class="act"></th></tr></thead>
	<tbody>
	<?php foreach ($blockKeys as $key => $label): ?>
		<?php $b = $blocks[$key] ?? null; ?>
		<tr>
			<td><?= e($label) ?></td>
			<td><?php if ($b): ?><?= e($b['title']) ?> <span class="muted">· <?= $b['event_id'] ? 'this event' : ($b['series_id'] ? 'series default' : 'team default') ?></span><?php else: ?><span class="muted">Not set — left out of the doc</span><?php endif; ?></td>
			<td class="act">
				<?php if ($edit): ?>
					<?php if ($b && $b['event_id']): ?>
						<a href="<?= e(url('/blocks/' . $b['id'] . '/edit')) ?>">Edit</a>
					<?php else: ?>
						<a href="<?= e(url('/blocks/new', $ev + ['key' => $key])) ?>">Override</a>
					<?php endif; ?>
				<?php endif; ?>
			</td>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
