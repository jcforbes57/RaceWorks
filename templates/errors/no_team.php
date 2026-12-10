<?= page_head('No team yet') ?>
<p class="lead">Your account isn't part of a team. Ask a team owner to add you under Settings → Members.</p>
<?php if (\RaceWorks\Core\Auth::isSiteAdmin()): ?>
	<p>As a RaceWorks admin you can <a href="<?= e(url('/admin')) ?>">see every team and create one</a>.</p>
<?php endif; ?>
