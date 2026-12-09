<?php
/** Minimal frame for sign-in, setup and error pages (no navigation). */
use RaceWorks\Core\Flash;

$flashMessage = Flash::take();
?>
<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<meta name="theme-color" content="#000000">
	<meta name="robots" content="noindex">
	<title><?= e($title ?? 'RaceWorks') ?> · RaceWorks</title>
	<link rel="icon" href="<?= e(asset('img/favicon.svg')) ?>" type="image/svg+xml">
	<link rel="stylesheet" href="<?= e(asset('css/rw.css')) ?>">
	<script src="<?= e(asset('js/nav-core.js')) ?>" defer></script>
	<script src="<?= e(asset('js/rw.js')) ?>" defer></script>
	<script src="<?= e(asset('js/rw-time.js')) ?>" defer></script>
	<script src="<?= e(asset('js/rw-dom.js')) ?>" defer></script>
</head>
<body class="bare">
<?= partial('_demo_bar') ?>
<main class="bare-main">
	<div class="bare-brand">
		<span class="wordmark">RACE<b>WORKS</b></span>
		<div class="stripe"></div>
	</div>
	<?php if ($flashMessage): ?>
		<p class="notice notice-<?= e($flashMessage['type']) ?>"><?= e($flashMessage['message']) ?></p>
	<?php endif; ?>
	<?= $content ?>
	<p class="bare-foot">RaceWorks v<?= e(RW_VERSION) ?></p>
</main>
</body>
</html>
