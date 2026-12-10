<?php
/** RaceWorks admin: every team on this install (AdminController::teams). */
use RaceWorks\Core\Perm;
?>
<?= page_head('Teams', [], [
	'eyebrow' => 'RaceWorks admin',
	'meta' => e(plural(count($teams), 'team')),
	'actions' => '<a class="btn btn-primary" href="' . e(url('/admin/teams/new')) . '">New team</a>',
]) ?>
<p class="hint">Every team on this RaceWorks. A team's owner runs it from Settings: members, roles and team settings. Being a RaceWorks admin doesn't let you into a team; you see a team's data only where you're a member.</p>

<div class="table-scroll">
<table class="grid">
	<thead><tr><th>Team</th><th>Owners</th><th class="num">Members</th><th class="hide-sm">Last used</th><th class="hide-sm">Created</th><th>You</th></tr></thead>
	<tbody>
	<?php foreach ($teams as $t): ?>
		<tr>
			<td><?= e($t['name']) ?><?= $t['short_name'] ? ' <span class="muted">(' . e($t['short_name']) . ')</span>' : '' ?></td>
			<td><?= $t['owners'] !== null ? e($t['owners']) : '<span class="tbd">No owner</span>' ?></td>
			<td class="num"><?= e($t['member_count']) ?></td>
			<td class="hide-sm nowrap small muted"><?= e($t['last_seen_at'] ? fmt_dt($t['last_seen_at'], null, 'M j, Y') : 'Never') ?></td>
			<td class="hide-sm nowrap small muted"><?= e(fmt_dt($t['created_at'], null, 'M j, Y')) ?></td>
			<td class="small"><?= $t['my_role'] ? e(Perm::ROLES[$t['my_role']] ?? $t['my_role']) : '<span class="muted">Not a member</span>' ?></td>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
</div>
