<?php
/**
 * Main page frame: top bar, navigation, flash message, footer.
 * Pages render into $content. Set $nav to highlight a menu item.
 */
use RaceWorks\Core\Auth;
use RaceWorks\Core\Flash;

$user = Auth::user();
$currentTeam = Auth::team();
$memberships = Auth::memberships();
$nav = $nav ?? '';
$flashMessage = Flash::take();
$menu = [
	'dashboard' => ['/', 'Dashboard'],
	'events' => ['/events', 'Events'],
	'strategy' => ['/strategy', 'Run Sheets'],
	'garage' => ['/garage', 'Garage'],
	'parts' => ['/parts', 'Parts'],
	'setups' => ['/setups', 'Setups'],
	'jobs' => ['/jobs', 'Jobs'],
	'people' => ['/people', 'People'],
	'tracks' => ['/tracks', 'Tracks'],
];
?>
<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<meta name="theme-color" content="#000000">
	<meta name="csrf-token" content="<?= e(csrf_token()) ?>">
	<meta name="rw-base" content="<?= e(base_path()) ?>">
	<meta name="rw-redmist-api" content="<?= e(\RaceWorks\RedMistApi::base()) ?>">
	<title><?= e($title ?? 'RaceWorks') ?> · RaceWorks</title>
	<link rel="icon" href="<?= e(asset('img/favicon.svg')) ?>" type="image/svg+xml">
	<link rel="stylesheet" href="<?= e(asset('css/rw.css')) ?>">
	<script src="<?= e(asset('js/nav-core.js')) ?>" defer></script>
	<script src="<?= e(asset('js/rw.js')) ?>" defer></script>
	<script src="<?= e(asset('js/rw-time.js')) ?>" defer></script>
	<script src="<?= e(asset('js/rw-dom.js')) ?>" defer></script>
	<script src="<?= e(asset('js/list-core.js')) ?>" defer></script>
	<script src="<?= e(asset('js/lists.js')) ?>" defer></script>
	<?= $head ?? '' ?>
</head>
<body class="<?= e($bodyClass ?? '') ?>">
<?= partial('_demo_bar') ?>
<header class="topbar">
	<div class="topbar-inner">
		<a class="wordmark" href="<?= e(url('/')) ?>" aria-label="RaceWorks home">RACE<b>WORKS</b></a>
		<nav class="mainnav" aria-label="Main">
			<?php foreach ($menu as $key => [$href, $label]): ?>
				<a href="<?= e(url($href)) ?>"<?= $nav === $key ? ' class="active" aria-current="page"' : '' ?>><?= e($label) ?></a>
			<?php endforeach; ?>
		</nav>
		<div class="topbar-user">
			<?php if (count($memberships) > 1): ?>
				<form method="post" action="<?= e(url('/team/switch')) ?>" class="team-switch">
					<?= csrf_field() ?>
					<label class="visually-hidden" for="team-switch">Team</label>
					<select id="team-switch" name="team_id" data-autosubmit>
						<?php foreach ($memberships as $m): ?>
							<option value="<?= e($m['id']) ?>"<?= $m['id'] === ($currentTeam['id'] ?? '') ? ' selected' : '' ?>><?= e($m['short_name'] ?: $m['name']) ?></option>
						<?php endforeach; ?>
					</select>
				</form>
			<?php elseif ($currentTeam): ?>
				<span class="team-name"><?= e($currentTeam['short_name'] ?: $currentTeam['name']) ?></span>
			<?php endif; ?>
			<?php if ($user): ?>
				<?php // A <details> menu: opens and closes without script; rw.js closes it on a click elsewhere or Esc. ?>
				<details class="user-menu">
					<summary class="user-link"><?= e($user['name']) ?></summary>
					<div class="user-menu-panel">
						<a href="<?= e(url('/account')) ?>">Account</a>
						<?php if ($currentTeam && can('team.manage')): ?><a href="<?= e(url('/settings')) ?>">Team settings</a><?php endif; ?>
						<?php if (Auth::isSiteAdmin()): ?><a href="<?= e(url('/admin')) ?>"<?= $nav === 'admin' ? ' aria-current="page"' : '' ?>>RaceWorks admin</a><?php endif; ?>
						<form method="post" action="<?= e(url('/logout')) ?>">
							<?= csrf_field() ?>
							<button type="submit">Sign out</button>
						</form>
					</div>
				</details>
			<?php endif; ?>
		</div>
	</div>
</header>
<?php if ($flashMessage): ?>
	<div class="flash flash-<?= e($flashMessage['type']) ?>" role="status"><div class="wrap"><?= e($flashMessage['message']) ?><?php if (!empty($flashMessage['undo'])): ?> <?= post_button($flashMessage['undo']['action'], 'Undo', 'linkish flash-undo', null, $flashMessage['undo']['fields']) ?><?php endif; ?></div></div>
<?php endif; ?>
<main class="wrap<?= !empty($wide) ? ' wrap-wide' : '' ?>" id="main">
<?= $content ?>
</main>
<footer class="footer">
	<div class="wrap">
		<span>RaceWorks v<?= e(RW_VERSION) ?></span>
		<?php if ($currentTeam): ?>
			<a href="<?= e(url('/settings/history')) ?>">Change log</a>
			<?php if (can('import.run')): ?><a href="<?= e(url('/import')) ?>">Import</a><?php endif; ?>
			<?php if (can('logistics.edit')): ?><a href="<?= e(url('/settings/blocks')) ?>">Doc text</a><?php endif; ?>
			<?php if (can('team.manage')): ?><a href="<?= e(url('/settings')) ?>">Settings</a><?php endif; ?>
		<?php endif; ?>
	</div>
</footer>
</body>
</html>
