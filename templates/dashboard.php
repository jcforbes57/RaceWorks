<?php
/**
 * Dashboard. The top half follows the focus event's phase (see
 * RaceWorks\Dashboard): planning, track (race day) or post (after the race).
 * Each phase is a list of section names; the loop below draws them in
 * order, so moving a section for drivers is just reordering a list.
 */
$ev = $focus;
$base = $ev ? '/events/' . $ev['id'] : '';
$isDriver = !empty($me['is_driver']);
$phaseLabel = ['planning' => 'Planning', 'track' => 'Race day', 'post' => 'Post-race'][$phase] ?? '';
$sections = match ($phase) {
	'track' => $isDriver ? ['plans', 'schedule', 'lists'] : ['lists', 'plans', 'schedule'],
	'post' => ['lists', 'debrief'],
	'planning' => ['open', 'lists'],
	default => [],
};
$listHead = ['planning' => 'Planning lists', 'track' => 'Today\'s lists', 'post' => 'Post-race lists'][$phase] ?? 'Lists';
$canStart = can('jobs.edit');
?>
<?= page_head(team()['name'] ?? 'RaceWorks', [], [
	'eyebrow' => date('l, F j', strtotime($today)),
	'actions' => can('core.edit') ? '<a class="btn btn-primary" href="' . e(url('/events/new')) . '">Add event</a>' : '',
]) ?>

<div class="cols-main">
	<div>
		<?php if ($ev): ?>
			<div class="focus focus-<?= e($phase) ?>">
				<div class="focus-phase"><?= e($phaseLabel) ?></div>
				<h3 class="next-title"><a href="<?= e(url($base)) ?>"><?= e($ev['name']) ?></a></h3>
				<div class="meta"><?= e(fmt_date_range($ev['start_date'], $ev['end_date'])) ?><?= $ev['track_name'] ? '<span class="sep">/</span>' . e($ev['track_name']) : '' ?>
					<?php if ($phase === 'planning'):
						$daysOut = (int) floor((strtotime($ev['start_date']) - strtotime($today)) / 86400); ?>
						<span class="sep">/</span><strong><?= e(plural($daysOut, 'day')) ?></strong> away
					<?php elseif ($phase === 'track'): ?>
						<span class="sep">/</span><strong class="st st-ok">Underway</strong>
					<?php elseif ($ev['end_date'] < $today): ?>
						<span class="sep">/</span>ended <?= e(fmt_date($ev['end_date'], 'M j')) ?>
					<?php else: ?>
						<span class="sep">/</span><strong>Race over</strong>
					<?php endif; ?>
				</div>
				<?php if ($me): ?>
					<p class="focus-me">You: <?= e(implode(' · ', array_filter([
						$isDriver ? 'Driver' : null,
						$me['position'],
						$me['pit_duty'] ? 'pit: ' . $me['pit_duty'] : null,
						$me['car'],
					])) ?: 'on the roster') ?></p>
				<?php endif; ?>
				<div class="focus-links">
					<?php if ($phase === 'track'): ?>
						<a class="btn btn-small" href="<?= e(url($base . '/strategy')) ?>">Run sheets</a>
						<a class="btn btn-small" href="<?= e(url($base . '/clock')) ?>">Pit clock</a>
						<a class="btn btn-small" href="<?= e(url($base . '/logistics')) ?>">Schedule</a>
						<a class="btn btn-small" href="<?= e(url($base . '/notes')) ?>">Notes</a>
					<?php elseif ($phase === 'post'): ?>
						<a class="btn btn-small" href="<?= e(url($base . '/debrief')) ?>">Debrief</a>
						<a class="btn btn-small" href="<?= e(url($base . '/notes', ['show' => 'open'])) ?>">Notes<?= !empty($notesOpen) ? ' (' . e($notesOpen) . ' to review)' : '' ?></a>
						<a class="btn btn-small" href="<?= e(url($base . '/strategy')) ?>">Run sheets</a>
					<?php else: ?>
						<a class="btn btn-small" href="<?= e(url($base . '/roster')) ?>">Roster</a>
						<a class="btn btn-small" href="<?= e(url($base . '/logistics')) ?>"><?= can('logistics.edit') ? 'Logistics' : 'Schedule & travel' ?></a>
						<?php if (can('strategy.edit')): ?><a class="btn btn-small" href="<?= e(url($base . '/weekend')) ?>">Plan the weekend</a><?php endif; ?>
						<a class="btn btn-small" href="<?= e(url($base . '/doc')) ?>">Team doc</a>
					<?php endif; ?>
				</div>
			</div>

			<?php foreach ($sections as $section): ?>
				<?php if ($section === 'lists'): ?>
					<div class="section-head">
						<h2><?= e($listHead) ?></h2>
						<div class="actions"><a href="<?= e(url('/jobs')) ?>">All jobs</a></div>
					</div>
					<?php if (!$lists && !$templates): ?>
						<p class="empty">No lists marked for <?= e(strtolower($phaseLabel)) ?>. Set "When used" on a checklist template or job list to bring it here.</p>
					<?php endif; ?>
					<?php if ($lists): ?>
						<ul class="plain dash-lists">
							<?php foreach ($lists as $l): $pct = $l['total'] ? (int) round($l['done'] * 100 / $l['total']) : 0; ?>
								<li class="<?= $l['total'] && $l['done'] >= $l['total'] ? 'is-done' : '' ?>">
									<a href="<?= e(url($l['href'])) ?>"><?= e($l['title']) ?></a>
									<span class="muted small"><?= e($l['kind']) ?><?= $l['car'] ? ' · ' . e($l['car']) : '' ?></span>
									<span class="dash-count"><?= e($l['done']) ?>/<?= e($l['total']) ?></span>
									<span class="ck-bar dash-bar"><span class="ck-bar-fill" style="width: <?= e($pct) ?>%"></span></span>
								</li>
							<?php endforeach; ?>
						</ul>
					<?php endif; ?>
					<?php if ($templates && $canStart): ?>
						<div class="dash-start">
							<span class="muted small">Start for this event:</span>
							<?php foreach ($templates as $t): ?>
								<?php if ($t['kind'] === 'checklist'): ?>
									<form method="post" action="<?= e(url('/checklists')) ?>">
										<?= csrf_field() ?>
										<input type="hidden" name="template_id" value="<?= e($t['id']) ?>">
										<input type="hidden" name="event_id" value="<?= e($ev['id']) ?>">
										<button class="btn btn-small" type="submit"><?= e($t['title']) ?><?= $t['started'] ? ' (again)' : '' ?></button>
									</form>
								<?php else: ?>
									<form method="post" action="<?= e(url('/job-lists/' . $t['id'] . '/copy')) ?>">
										<?= csrf_field() ?>
										<input type="hidden" name="event_id" value="<?= e($ev['id']) ?>">
										<button class="btn btn-small" type="submit"><?= e($t['title']) ?></button>
									</form>
								<?php endif; ?>
							<?php endforeach; ?>
						</div>
					<?php endif; ?>

				<?php elseif ($section === 'plans'): ?>
					<div class="section-head">
						<h2><?= $phase === 'track' ? 'Today\'s run sheets' : 'Run sheets' ?></h2>
						<div class="actions"><a href="<?= e(url($base . '/strategy')) ?>">All for this event</a></div>
					</div>
					<?php if (!$plans): ?>
						<p class="empty">No run sheets for today. <?php if (can('strategy.edit')): ?><a href="<?= e(url($base . '/strategy')) ?>">Make one</a>.<?php endif; ?></p>
					<?php else: ?>
						<table class="grid">
							<tbody>
							<?php foreach ($plans as $pl): ?>
								<tr>
									<td><a href="<?= e(url('/strategy/' . $pl['id'])) ?>"><?= e($pl['name']) ?></a><span class="sub"><?= e(ucfirst($pl['mode'])) ?><?= $pl['car'] ? ' · ' . e($pl['car']) : '' ?></span></td>
									<td class="num"><span class="st <?= in_array($pl['state'], ['Running'], true) ? 'st-ok' : '' ?>"><?= e($pl['state']) ?></span></td>
								</tr>
							<?php endforeach; ?>
							</tbody>
						</table>
					<?php endif; ?>

				<?php elseif ($section === 'schedule'): ?>
					<div class="section-head">
						<h2>Today's schedule</h2>
						<div class="actions"><a href="<?= e(url($base . '/logistics')) ?>">Whole weekend</a></div>
					</div>
					<?php if (!$schedule): ?>
						<p class="empty">Nothing on the schedule today.</p>
					<?php else: ?>
						<table class="grid">
							<tbody>
							<?php foreach ($schedule as $row): ?>
								<tr class="<?= $row['is_highlight'] ? 'dash-hl' : '' ?>">
									<td class="nowrap col-time"><?= e(\RaceWorks\Core\Time::local($row['starts_at'], $zone, 'g:i A')) ?><?= $row['ends_at'] ? '–' . e(\RaceWorks\Core\Time::local($row['ends_at'], $zone, 'g:i A')) : '' ?></td>
									<td><?= e($row['title']) ?><?= $row['location'] ? '<span class="sub">' . e($row['location']) . '</span>' : '' ?></td>
								</tr>
							<?php endforeach; ?>
							</tbody>
						</table>
					<?php endif; ?>

				<?php elseif ($section === 'debrief'): ?>
					<div class="section-head">
						<h2>Debrief</h2>
						<div class="actions"><a href="<?= e(url($base . '/debrief')) ?>">Open debrief</a></div>
					</div>
					<p class="dash-note">
						<?php if (!empty($notesOpen)): ?>
							<a href="<?= e(url($base . '/notes', ['show' => 'open'])) ?>"><?= e(plural($notesOpen, 'note')) ?> to review</a> from the weekend.
						<?php else: ?>
							Every note from the weekend has been reviewed.
						<?php endif; ?>
						<?php if ($plans): ?>
							<?= e(plural(count($plans), 'run sheet')) ?> to look back on.
						<?php endif; ?>
					</p>

				<?php elseif ($section === 'open'): ?>
					<div class="section-head">
						<h2>Still to sort out</h2>
						<div class="actions"><a href="<?= e(url($base)) ?>">Open event</a></div>
					</div>
					<?php if (!$openItems): ?>
						<p class="empty">No open items.</p>
					<?php else: ?>
						<ul class="plain open-items">
							<?php foreach (array_slice($openItems, 0, 8) as $item): ?>
								<li><span class="tbd">TBD</span> <a href="<?= e(url($item['href'])) ?>"><?= e($item['text']) ?></a></li>
							<?php endforeach; ?>
							<?php if (count($openItems) > 8): ?><li class="muted">and <?= e(count($openItems) - 8) ?> more</li><?php endif; ?>
						</ul>
					<?php endif; ?>
				<?php endif; ?>
			<?php endforeach; ?>
		<?php else: ?>
			<p class="empty">No events coming up. <?php if (can('core.edit')): ?><a href="<?= e(url('/events/new')) ?>">Add an event</a>.<?php endif; ?></p>
		<?php endif; ?>

		<div class="section-head">
			<h2>My jobs</h2>
			<div class="actions"><a href="<?= e(url('/jobs')) ?>">All jobs</a></div>
		</div>
		<?php if (!$hasPerson): ?>
			<p class="empty">Your sign-in isn't linked to a person on the team, so jobs can't be assigned to you. An admin can link it under Settings → Members.</p>
		<?php elseif (!$myJobs): ?>
			<p class="empty">Nothing assigned to you.</p>
		<?php else: ?>
			<ul class="plain dash-jobs">
				<?php foreach ($myJobs as $j): ?>
					<li>
						<a href="<?= e(url('/job-lists/' . $j['list_id'])) ?>"><?= e($j['title']) ?></a>
						<span class="muted small"><?= e($j['list_title']) ?><?= $j['status'] === 'doing' ? ' · in progress' : '' ?></span>
						<?php if ($j['due_date']): ?><span class="dash-due<?= $j['due_date'] < $today ? ' is-late' : '' ?>"><?= e(fmt_date($j['due_date'], 'M j')) ?></span><?php endif; ?>
					</li>
				<?php endforeach; ?>
			</ul>
		<?php endif; ?>
	</div>

	<div>
		<div class="section-head">
			<h2><?= $ev ? 'Also coming up' : 'Upcoming events' ?></h2>
			<div class="actions"><a href="<?= e(url('/events')) ?>">All events</a></div>
		</div>
		<?php if (!$upcoming): ?>
			<p class="empty">Nothing else scheduled.</p>
		<?php else: ?>
			<ul class="plain open-items">
				<?php foreach ($upcoming as $u): ?>
					<li><a href="<?= e(url('/events/' . $u['id'])) ?>"><?= e($u['name']) ?></a>
						<span class="muted small"><?= e(fmt_date_range($u['start_date'], $u['end_date'])) ?><?= ($u['track_short'] ?: $u['track_name']) ? ' · ' . e($u['track_short'] ?: $u['track_name']) : '' ?></span></li>
				<?php endforeach; ?>
			</ul>
		<?php endif; ?>

		<div class="section-head">
			<h2>Needs a look</h2>
			<div class="actions"><a href="<?= e(url('/parts')) ?>">Parts</a></div>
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

		<?php if ($recent): ?>
			<div class="section-head">
				<h2>Recent changes</h2>
				<div class="actions"><a href="<?= e(url('/settings/history')) ?>">Change log</a></div>
			</div>
			<ul class="plain activity">
				<?php foreach ($recent as $a): ?>
					<li><span class="muted small"><?= e(fmt_dt($a['created_at'], null, 'M j g:i A')) ?></span>
						<?= e($a['user_name'] ?? 'System') ?> <?= e(\RaceWorks\Controllers\SettingsController::describe($a)) ?></li>
				<?php endforeach; ?>
			</ul>
		<?php endif; ?>
	</div>
</div>
