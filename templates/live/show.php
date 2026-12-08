<?php
/**
 * The public live page (LiveController::page): the car's YouTube stream and the
 * same data as the overlay JSON, in RaceWorks' look. No sign-in; the data is
 * filled in by public/js/live-data.js and live.js from /api/live/{key}.json.
 *
 * Variables: $title, $car (public-safe columns only are used), $key.
 */
use RaceWorks\Live;

$embed = Live::embedUrl($car['live_youtube_url']);
$boot = ['dataUrl' => url('/api/live/' . $key . '.json'), 'everyMs' => 3000];
?>
<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<meta name="robots" content="noindex, nofollow">
	<title><?= e($title) ?> · RaceWorks</title>
	<link rel="icon" href="<?= e(asset('img/favicon.svg')) ?>" type="image/svg+xml">
	<link rel="stylesheet" href="<?= e(asset('css/rw.css')) ?>">
</head>
<body class="live-body">
<main class="live">
	<header class="live-head">
		<div>
			<div class="live-team"><?= e($car['team_name']) ?></div>
			<h1>#<span data-bind="car.number"><?= e($car['default_number'] ?: '') ?></span> <small data-bind="car.class" data-hide-null="car.class" data-empty=""></small></h1>
		</div>
		<div class="live-flag" data-class-from="flag.official_kind"><span data-bind="flag.official" data-empty="No flag"></span></div>
	</header>

	<section class="live-video">
		<?php if ($embed): ?>
			<iframe src="<?= e($embed) ?>" title="Live stream" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
		<?php else: ?>
			<p class="empty">No stream is set for this car right now.</p>
		<?php endif; ?>
	</section>

	<section class="live-grid">
		<div class="live-card live-pos">
			<div class="lbl">Overall</div>
			<div class="big">P<span data-bind="position.overall"></span><small> of <span data-bind="position.overall_of"></span></small></div>
			<div class="lbl">In class</div>
			<div class="big">P<span data-bind="position.class"></span><small> of <span data-bind="position.class_of"></span></small></div>
		</div>
		<div class="live-card">
			<div class="lbl">Lap <span data-bind="lap.number"></span></div>
			<table class="live-table">
				<tr><th>Last</th><td class="mono" data-bind="lap.last_ms" data-fmt="lap"></td></tr>
				<tr><th>Best</th><td class="mono" data-bind="lap.best_ms" data-fmt="lap"></td></tr>
				<tr><th>Class best</th><td class="mono"><span data-bind="lap.class_best_ms" data-fmt="lap"></span> <small class="muted">#<span data-bind="lap.class_best_car"></span></small></td></tr>
			</table>
		</div>
		<div class="live-card">
			<div class="lbl">Gap in class</div>
			<table class="live-table">
				<tr><th>Ahead <small class="muted">#<span data-bind="gap.ahead.car"></span></small></th><td class="mono" data-bind="gap.ahead.ms" data-fmt="gap"></td></tr>
				<tr><th>Behind <small class="muted">#<span data-bind="gap.behind.car"></span></small></th><td class="mono" data-bind="gap.behind.ms" data-fmt="gap"></td></tr>
			</table>
			<div class="lbl">Time left</div>
			<div class="big mono" data-bind="session.time_left_s" data-fmt="clock"></div>
		</div>
		<div class="live-card">
			<div class="lbl">Driver</div>
			<div class="big" data-bind="driver"></div>
			<div class="lbl">Speed · RPM</div>
			<div class="big mono"><span data-bind="telemetry.speed_mph" data-fmt="mph"></span><small> mph</small> · <span data-bind="telemetry.rpm" data-fmt="int"></span></div>
			<div class="live-code35" data-show="flag.code35"><span class="fchip fchip-purple">Code 35</span></div>
		</div>
		<div class="live-card live-map">
			<div class="lbl">Track</div>
			<svg data-map viewBox="0 0 1000 1000" role="img" aria-label="Track map"></svg>
		</div>
	</section>
	<footer class="live-foot">
		<span data-bind="session.name" data-empty=""></span>
		<span id="live-status" class="muted">Loading…</span>
		<span class="muted">RaceWorks</span>
	</footer>
</main>
<script type="application/json" id="live-boot"><?= json_encode($boot, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES) ?></script>
<script src="<?= e(asset('js/rw-time.js')) ?>"></script>
<script src="<?= e(asset('js/live-data.js')) ?>"></script>
<script src="<?= e(asset('js/live.js')) ?>"></script>
</body>
</html>
