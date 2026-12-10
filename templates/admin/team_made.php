<?php
/** RaceWorks admin: what to pass on to a new team's owner, shown once (AdminController::newTeam). */
?>
<?= page_head($made['team_name'], [['Teams', '/admin']], ['eyebrow' => 'Team created']) ?>
<?php if ($made['password'] !== null): ?>
	<div class="notice notice-ok">
		<p>Give the owner this sign-in. They must choose their own password when they first sign in.</p>
		<p><strong><?= e($made['email']) ?></strong> · temporary password <code data-select-all><?= e($made['password']) ?></code></p>
		<p class="small">This is shown once. It isn't stored anywhere you can read it again.</p>
	</div>
<?php else: ?>
	<div class="notice notice-ok">
		<p><strong><?= e($made['email']) ?></strong> already had an account, so it signs in as before. The new team is in its team switcher.</p>
	</div>
<?php endif; ?>
<p><a class="btn" href="<?= e(url('/admin')) ?>">All teams</a> <a class="btn" href="<?= e(url('/admin/teams/new')) ?>">Another team</a></p>
