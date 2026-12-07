<h1><?= e($title) ?></h1>
<?php if ($pending): ?>
	<p class="lead">A new version of RaceWorks was deployed and the database needs updating before it can be used.</p>
	<ul class="plain mono">
		<?php foreach ($pending as $version): ?><li><?= e($version) ?></li><?php endforeach; ?>
	</ul>
	<?php if ($canRun): ?>
		<p>Back up the database first (cPanel → Backup, or phpMyAdmin → Export) if it holds data you care about.</p>
		<form method="post" action="<?= e(url('/setup/migrate')) ?>" data-rw-native>
			<?= csrf_field() ?>
			<button type="submit" class="btn btn-primary">Apply updates</button>
		</form>
	<?php else: ?>
		<p>Ask a team owner or admin to sign in and apply the update.</p>
	<?php endif; ?>
<?php else: ?>
	<p class="lead">The database is up to date.</p>
	<p><a href="<?= e(url('/')) ?>">Back to RaceWorks</a></p>
<?php endif; ?>
<?php if (!empty($applied)): ?>
	<h2>Applied</h2>
	<ul class="plain mono"><?php foreach ($applied as $version): ?><li><?= e($version) ?></li><?php endforeach; ?></ul>
<?php endif; ?>
