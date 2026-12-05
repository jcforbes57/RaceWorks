<?php
/**
 * The stream overlay (LiveController::overlay): a transparent 1920x1080 page for
 * OBS's browser source. A look is this markup plus public/css/overlay.css:
 * public/js/live-data.js fills every [data-bind] from /api/live/{token}.json
 * once a second (see its header for the attributes). Nothing here has to know
 * the data's shape beyond the paths it binds.
 *
 * Variables: $title, $car, $key (the car's public token).
 */
$boot = ['dataUrl' => url('/api/live/' . $key . '.json'), 'everyMs' => 1000];
?>
<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="robots" content="noindex, nofollow">
	<title><?= e($title) ?></title>
	<link rel="stylesheet" href="<?= e(asset('css/overlay.css')) ?>">
</head>
<body class="overlay">
<div class="ov" id="ov" hidden>
	<div class="ov-bar ov-top">
		<div class="ov-car">#<span data-bind="car.number"></span></div>
		<div class="ov-driver" data-bind="driver" data-hide-null="driver"></div>
		<div class="ov-flag" data-class-from="flag.official" data-hide-null="flag.official"><span data-bind="flag.official"></span></div>
		<div class="ov-code35" data-show="flag.code35">CODE 35</div>
		<div class="ov-timeleft" data-hide-null="session.time_left_s"><span data-bind="session.time_left_s" data-fmt="clock"></span></div>
	</div>

	<div class="ov-box ov-timing">
		<div class="ov-row ov-pos"><b>P<span data-bind="position.overall"></span></b>/<span data-bind="position.overall_of"></span>
			<span class="ov-class">Class P<span data-bind="position.class"></span>/<span data-bind="position.class_of"></span></span></div>
		<div class="ov-row">Lap <span data-bind="lap.number"></span></div>
		<div class="ov-row">Last <span class="mono" data-bind="lap.last_ms" data-fmt="lap"></span></div>
		<div class="ov-row">Best <span class="mono" data-bind="lap.best_ms" data-fmt="lap"></span></div>
		<div class="ov-row" data-hide-null="gap.ahead">Ahead #<span data-bind="gap.ahead.car"></span> <span class="mono" data-bind="gap.ahead.ms" data-fmt="gap"></span></div>
		<div class="ov-row" data-hide-null="gap.behind">Behind #<span data-bind="gap.behind.car"></span> <span class="mono" data-bind="gap.behind.ms" data-fmt="gap"></span></div>
	</div>

	<div class="ov-box ov-map"><svg data-map viewBox="0 0 1000 1000"></svg></div>

	<div class="ov-box ov-speed" data-hide-null="telemetry"><span class="mono" data-bind="telemetry.speed_mph" data-fmt="mph"></span> mph
		<span class="mono" data-bind="telemetry.rpm" data-fmt="int"></span> rpm</div>
</div>
<script type="application/json" id="overlay-boot"><?= json_encode($boot, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES) ?></script>
<script src="<?= e(asset('js/live-data.js')) ?>"></script>
<script src="<?= e(asset('js/overlay.js')) ?>"></script>
</body>
</html>
