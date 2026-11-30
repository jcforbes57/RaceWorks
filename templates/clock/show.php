<?php
/**
 * Pit clock (ClockController). Standalone page for a TV: no menus. All the
 * numbers are filled in by public/js/clock.js from the data URL.
 */
$logo = $team['logo_url'] ?? null;
$boot = ['dataUrl' => $dataUrl, 'zone' => $zone];
?>
<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<meta name="robots" content="noindex, nofollow">
	<title><?= e($title) ?></title>
	<link rel="stylesheet" href="<?= e(asset('css/rw.css')) ?>">
</head>
<body class="clock-body">
	<main class="clock">
		<div class="clock-now">
			<div class="clock-time" id="clock-time" aria-live="off">--:--:--</div>
			<div class="clock-zone" id="clock-zone"></div>
		</div>
		<div class="clock-logo">
			<?php if ($logo): ?>
				<img src="<?= e($logo) ?>" alt="<?= e($team['name'] ?? '') ?>">
			<?php else: ?>
				<span class="clock-team"><?= e($team['name'] ?? '') ?></span>
			<?php endif; ?>
		</div>
		<div class="clock-cols">
			<section class="clock-col" id="clock-left" aria-label="Sessions"></section>
			<section class="clock-col" id="clock-right" aria-label="Deadlines"></section>
		</div>
		<footer class="clock-foot">
			<span><?= e($event['name']) ?></span>
			<span class="clock-status" id="clock-status"></span>
			<button type="button" class="clock-full" id="clock-full">Full screen</button>
		</footer>
	</main>
	<script type="application/json" id="clock-boot"><?= json_encode($boot, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES) ?></script>
	<script src="<?= e(asset('js/clock.js')) ?>" defer></script>
</body>
</html>
