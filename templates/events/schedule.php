<?php
/**
 * The event's Schedule tab: the timeline by day, each track session with its run sheet per car, then what the
 * cars ran. $byDate[date] is a time-ordered list of ['item' => schedule item] or ['byHand' => track session].
 */
$z = $event['zone'];
$ev = ['event_id' => $event['id']];
$edit = can('logistics.edit');
$sheetEdit = can('strategy.edit');
$kinds = \RaceWorks\ScheduleSessions::KINDS;
$clockUrl = $event['clock_token'] ? \RaceWorks\Controllers\DocController::absoluteUrl('/c/' . $event['clock_token']) : null;
$car = fn (?string $number, ?string $nickname) => trim(($number ? '#' . $number . ' · ' : '') . ($nickname ?? ''));
$chip = function (array $p) use ($car): string {
	$state = '<span class="st ' . ($p['state'] === 'Running' ? 'st-ok' : '') . '">' . e($p['state']) . '</span>';
	$laps = (int) $p['lap_rows'] ? ' <span class="muted">' . e(plural((int) $p['lap_rows'], 'lap')) . '</span>' : '';
	return '<a class="sheet-chip" href="' . e(url('/strategy/' . $p['id'])) . '"><strong>' . e($car($p['race_number'], $p['car']) ?: 'No car') . '</strong> '
		. e($p['name']) . ' ' . $state . $laps . '</a>';
};
?>
<div class="section-head">
	<h2>Schedule</h2>
	<div class="actions">
		<a href="<?= e(url('/events/' . $event['id'] . '/clock')) ?>" target="_blank" rel="noopener">Pit clock</a>
		<?php if ($sheetEdit): ?> · <a href="<?= e(url('/events/' . $event['id'] . '/weekend')) ?>">Plan the weekend</a> · <a href="<?= e(url('/plans/new', $ev)) ?>">+ Run sheet</a><?php endif; ?>
		<?php if ($edit): ?> · <a href="<?= e(url('/schedule/new', $ev)) ?>">+ Add item</a><?php endif; ?>
	</div>
</div>
<p class="hint">Times are track local (<?= e($z) ?>). A track session holds a run sheet for each car in it. The schedule is the truth for practice, qualifying and race sessions: their run sheets take the session's start and length, and if the schedule changes, edit the session here and its run sheets follow. Starting late doesn't change anything. <strong>Open track time</strong> (a test day) leaves each run sheet its own start, for running when you choose.
	The pit clock counts down to the next item marked <span class="tag">Clock</span>, and to its end if it has one; an item for one car gives that car its own countdown.
	<?php if ($clockUrl): ?>
		Screens without an account (a TV in the pit box) can show it at <code data-select-all><?= e($clockUrl) ?></code>
		<?php if ($edit): ?><?= post_button('/events/' . $event['id'] . '/clock/share', 'Turn off', 'linkish', 'Turn off the pit clock link? Screens using it stop updating.', ['enable' => '0']) ?><?php endif; ?>
	<?php elseif ($edit): ?>
		<?= post_button('/events/' . $event['id'] . '/clock/share', 'Make a link for screens without an account', 'linkish', null, ['enable' => '1']) ?>
	<?php endif; ?>
</p>

<?php foreach ($dates as $date): ?>
	<?php $day = $days[$date] ?? null; ?>
	<div class="day-block">
		<h3><?= e(date('l, F j', strtotime($date))) ?><?= $day && $day['title'] !== '' ? ' — ' . e($day['title']) : '' ?>
			<?php if ($edit && $day): ?><a class="small" href="<?= e(url('/days/' . $day['id'] . '/edit')) ?>"><?= $day['title'] === '' ? 'name this day' : 'edit' ?></a><?php endif; ?></h3>
		<?php if (empty($byDate[$date])): ?>
			<p class="empty small">Nothing scheduled.</p>
		<?php else: ?>
			<table class="grid schedule-day">
				<tbody>
				<?php foreach ($byDate[$date] as $row): ?>
					<?php if (isset($row['byHand'])): $r = $row['byHand']; ?>
						<tr>
							<td class="nowrap col-time"><?= e(fmt_dt($r['starts_at'], $z, 'g:i A')) ?></td>
							<td><?= e($r['name'] ?: ucfirst($r['kind'])) ?> <span class="muted">· <?= e($r['nickname']) ?> · <?= e(plural((int) $r['laps'], 'lap')) ?></span>
								<span class="sub">Track session logged by hand (no run sheet)</span></td>
							<td class="act"><?php if (can('garage.edit')): ?><a href="<?= e(url('/sessions/' . $r['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
						</tr>
					<?php else: $item = $row['item']; $kind = $item['session_kind']; ?>
						<tr<?= $kind ? ' class="on-track"' : '' ?>>
							<td class="nowrap col-time"><?= e(fmt_dt($item['starts_at'], $z, 'g:i A')) ?><?= $item['ends_at'] ? ' – ' . e(fmt_dt($item['ends_at'], $z, 'g:i A')) : '' ?></td>
							<td>
								<?= $item['is_highlight'] ? '<strong>' . e($item['title']) . '</strong>' : e($item['title']) ?>
								<?php if ($kind): ?><span class="mode-tag mode-<?= e($kind) ?>"><?= e($kinds[$kind]) ?></span><?php endif; ?>
								<?= $item['location'] ? ' <span class="muted">· ' . e($item['location']) . '</span>' : '' ?>
								<?php if ($item['entry_id']): ?><span class="muted">· <?= e($car($item['race_number'], $item['nickname'])) ?></span><?php endif; ?>
								<?php if (!empty($item['on_clock'])): ?><span class="tag" title="On the pit clock">Clock</span><?php endif; ?>
								<?php if (!$item['is_internal']): ?><span class="sub">Series schedule</span><?php endif; ?>
								<?php if ($kind): ?>
									<?php
									// One chip per car in the session: its run sheet(s), or a way to make one.
									$on = $sheets[$item['id']] ?? [];
									$cars = $item['entry_id'] ? [$item['entry_id'] => $entries[$item['entry_id']] ?? ''] : $entries;
									$has = array_flip(array_filter(array_column($on, 'entry_id')));
									?>
									<div class="sheet-chips">
										<?php foreach ($on as $p): ?><?= $chip($p) ?><?php endforeach; ?>
										<?php if ($sheetEdit): ?>
											<?php foreach ($cars as $entryId => $label): ?>
												<?php if (!isset($has[$entryId])): ?>
													<a class="sheet-chip add" href="<?= e(url('/plans/new', $ev + ['schedule_item_id' => $item['id'], 'entry_id' => $entryId, 'mode' => \RaceWorks\ScheduleSessions::mode($kind)])) ?>">+ run sheet <span class="muted"><?= e($label) ?></span></a>
												<?php endif; ?>
											<?php endforeach; ?>
										<?php endif; ?>
									</div>
								<?php endif; ?>
							</td>
							<td class="act"><?php if ($edit): ?><a href="<?= e(url('/schedule/' . $item['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
						</tr>
					<?php endif; ?>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>
	</div>
<?php endforeach; ?>

<?php if ($unlinked): ?>
	<h2 id="not-scheduled">Run sheets not on the schedule</h2>
	<p class="hint">These run sheets aren't tied to a session, so their start is their own. Open <strong>Settings</strong> and choose the session each one is for: it then takes the session's time. Add the session first (<strong>+ Add item</strong>, with <strong>On track</strong> set) if it isn't on the schedule yet.</p>
	<table class="grid">
		<thead><tr><th>Run sheet</th><th>Car</th><th>Start</th><th class="num">Length</th><th class="num">Laps</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($unlinked as $p): ?>
			<tr>
				<td><a href="<?= e(url('/strategy/' . $p['id'])) ?>"><?= e($p['name']) ?></a><?php $m = $p['mode'] ?? 'race'; ?> <span class="mode-tag mode-<?= e($m) ?>"><?= e(ucfirst($m)) ?></span></td>
				<td><?= e($car($p['race_number'], $p['car'])) ?></td>
				<td class="nowrap"><?= e(fmt_dt($p['race_start_at'], $z, 'D M j g:i A')) ?></td>
				<td class="num"><?= e(fmt_ms((int) $p['race_length_ms'], true, 0)) ?></td>
				<td class="num"><?= e($p['lap_rows']) ?></td>
				<td class="act"><?php if ($sheetEdit): ?><a href="<?= e(url('/plans/' . $p['id'] . '/edit')) ?>">Settings</a><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>

<div class="section-head" id="mileage">
	<h2>Mileage this event</h2>
	<div class="actions">
		<?php if (can('garage.edit') && $hasEntries): ?><a href="<?= e(url('/sessions/new', $ev)) ?>">+ Log a session</a><?php endif; ?>
	</div>
</div>
<p class="hint">What each car ran, in its odometer unit. Run sheets add theirs as laps are entered; log other running (a shakedown, a test day without a run sheet) by hand. Every session adds distance to the car and to each part installed on it at the time.</p>
<?php if (!$hasEntries): ?>
	<p class="empty">Enter a car in this event (Overview tab) before logging sessions.</p>
<?php elseif (!$sessions): ?>
	<p class="empty">Nothing run yet.</p>
<?php else: ?>
	<table class="grid">
		<thead><tr><th>Car</th><th class="num">Sessions</th><th class="num">Laps</th><th class="num">Distance</th></tr></thead>
		<tbody>
		<?php foreach ($totals as $t): ?>
			<tr><td><?= e($t['nickname']) ?></td><td class="num"><?= e($t['sessions']) ?></td><td class="num"><?= e($t['laps']) ?></td><td class="num"><?= e(\RaceWorks\Core\Units::distance($t['km'], \RaceWorks\Odometer::unit($t))) ?></td></tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	<details class="fold">
		<summary>Every track session (<?= e(count($sessions)) ?>)</summary>
		<div class="table-scroll">
		<table class="grid">
			<thead><tr><th>Started</th><th>Car</th><th>Session</th><th class="hide-sm">Layout</th><th class="num">Laps</th><th class="num">Distance</th><th class="act"></th></tr></thead>
			<tbody>
			<?php foreach ($sessions as $r): ?>
				<tr>
					<td class="nowrap"><?= e(fmt_dt($r['starts_at'], $z, 'D M j g:i A')) ?></td>
					<td><a href="<?= e(url('/garage/' . $r['asset_id'])) ?>"><?= e($r['nickname']) ?></a></td>
					<td><?= e(ucfirst($r['kind'])) ?><?= $r['name'] ? ' · ' . e($r['name']) : '' ?><span class="sub"><?= $r['from_sheet'] ? 'from the run sheet' : 'logged by hand' ?></span></td>
					<td class="hide-sm"><?= e($r['layout_name']) ?></td>
					<td class="num"><?= e($r['laps']) ?></td>
					<td class="num"><?= e(\RaceWorks\Core\Units::distance($r['km'], \RaceWorks\Odometer::unit($r))) ?><?php if ($r['distance_km_override'] !== null): ?><span class="sub">manual</span><?php endif; ?></td>
					<td class="act"><?php if (can('garage.edit')): ?><a href="<?= e(url('/sessions/' . $r['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
				</tr>
			<?php endforeach; ?>
			</tbody>
		</table>
		</div>
	</details>
<?php endif; ?>
