<?php
/**
 * Sub-jobs on a job's edit page (the jobs resource's "below"): tick them,
 * open one, or add more one per line, like the list's own "Add jobs".
 * Sub-jobs can't have their own, so a sub-job shows nothing here.
 */
if ($job['parent_id']) {
	return;
}
$subs = scope()->all(
	'SELECT j.*, u.name AS done_by_name FROM jobs j LEFT JOIN users u ON u.id = j.done_by
	 WHERE j.team_id = :team_id AND j.parent_id = :id ORDER BY j.sort_order, j.created_at',
	['id' => $job['id']],
);
$back = '/jobs/' . $job['id'] . '/edit';
?>
<section class="subjobs">
	<h2>Sub-jobs</h2>
	<?php if (!$subs): ?>
		<p class="hint">Break this job into steps. It ticks itself when they're all done.</p>
	<?php else: ?>
		<ul class="plain job-list"<?= list_attrs('jobs', ['done', 'undone', 'delete'], $back) ?>>
			<?php foreach ($subs as $sj): ?>
				<li class="job<?= $sj['status'] === 'done' ? ' is-done' : '' ?>"<?= row_attrs($sj['id'], $sj['title'], [$sj['status'] === 'done' ? 'undone' : 'done', 'delete'], '/jobs/' . $sj['id'] . '/edit') ?>>
					<?= job_tick($sj, $back) ?>
					<span class="job-text"><span class="job-title"><?= e($sj['title']) ?></span>
						<?php if ($sj['status'] === 'done' && $sj['done_at']): ?><span class="sub">done <?= e(fmt_dt($sj['done_at'], null, 'M j g:i A')) ?><?= $sj['done_by_name'] ? ' by ' . e($sj['done_by_name']) : '' ?></span><?php endif; ?></span>
					<a class="small job-edit" href="<?= e(url('/jobs/' . $sj['id'] . '/edit')) ?>">edit</a>
				</li>
			<?php endforeach; ?>
		</ul>
	<?php endif; ?>
	<?= partial('jobs/_quick_add', ['listId' => $job['list_id'], 'id' => 'sub-title', 'label' => 'Add sub-jobs', 'placeholder' => 'One per line', 'parentId' => $job['id'], 'back' => $back]) ?>
</section>
