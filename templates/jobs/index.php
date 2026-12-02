<?php
$active = array_filter($lists, fn ($l) => !$l['is_template'] && !$l['archived_at']);
$templates = array_filter($lists, fn ($l) => $l['is_template']);
$archived = array_filter($lists, fn ($l) => !$l['is_template'] && $l['archived_at']);
$row = function (array $l) {
	$pct = $l['total'] ? round($l['done'] / $l['total'] * 100) : 0;
	ob_start(); ?>
	<tr>
		<td><a href="<?= e(url('/job-lists/' . $l['id'])) ?>"><?= e($l['title']) ?></a>
			<span class="sub"><?= e(implode(' · ', array_filter([$l['event_name'], $l['nickname']]))) ?></span></td>
		<td class="num nowrap"><?= e($l['done']) ?> / <?= e($l['total']) ?>
			<?php if ($l['total']): ?><span class="pct-bar"><span style="width:<?= e($pct) ?>%"></span></span><?php endif; ?></td>
	</tr>
	<?php return ob_get_clean();
};
?>
<div class="page-head">
	<div>
		<h1>Jobs</h1>
		<div class="meta">Prep lists, between-session work, teardown</div>
	</div>
	<div class="actions">
		<a class="btn" href="<?= e(url('/checklists')) ?>">Checklists</a>
		<?php if (can('jobs.edit')): ?>
			<a class="btn" href="<?= e(url('/job-lists/new', ['template' => 1])) ?>">New template</a>
			<a class="btn btn-primary" href="<?= e(url('/job-lists/new')) ?>">New list</a>
		<?php endif; ?>
	</div>
</div>

<div class="cols-main">
	<div>
		<h2>Open lists</h2>
		<?php if (!$active): ?>
			<p class="empty">No open lists. Start one, or use a template below.</p>
		<?php else: ?>
			<table class="grid"><tbody><?php foreach ($active as $l) { echo $row($l); } ?></tbody></table>
		<?php endif; ?>

		<h2>Templates</h2>
		<?php if (!$templates): ?>
			<p class="empty">Templates are lists you reuse every event, like "Pre-race prep" or "Post-race teardown".</p>
		<?php else: ?>
			<table class="grid"><tbody><?php foreach ($templates as $l) { echo $row($l); } ?></tbody></table>
		<?php endif; ?>

		<?php if ($archived): ?>
			<details class="plan-details">
				<summary>Archived (<?= e(count($archived)) ?>)</summary>
				<table class="grid"><tbody><?php foreach ($archived as $l) { echo $row($l); } ?></tbody></table>
			</details>
		<?php endif; ?>
	</div>
	<div>
		<h2>My jobs</h2>
		<?php if (!$hasPerson): ?>
			<p class="empty">Your login isn't linked to a person record yet, so jobs can't be assigned to you. An admin can link it under Settings → Members.</p>
		<?php elseif (!$mine): ?>
			<p class="empty">Nothing assigned to you.</p>
		<?php else: ?>
			<ul class="plain job-list">
				<?php foreach ($mine as $j): ?>
					<li class="job">
						<?php if (can('jobs.edit')): ?>
							<form method="post" action="<?= e(url('/jobs/' . $j['id'] . '/toggle')) ?>" class="inline-form">
								<?= csrf_field() ?><input type="hidden" name="back" value="/jobs">
								<button type="submit" class="tick" aria-label="Mark done"></button>
							</form>
						<?php endif; ?>
						<span><?= e($j['title']) ?><span class="sub"><?= e($j['list_title']) ?><?= $j['parent_title'] ? ' › ' . e($j['parent_title']) : '' ?><?= $j['due_date'] ? ' · due ' . e(fmt_date($j['due_date'], 'M j')) : '' ?></span></span>
					</li>
				<?php endforeach; ?>
			</ul>
		<?php endif; ?>
	</div>
</div>
