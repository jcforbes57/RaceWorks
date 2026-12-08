<?php
/**
 * Stream overlay, look B (TV broadcast): a transparent 1920x1080 page for OBS's browser source.
 * Markup only; the look is public/css/overlay-b.css and public/js/overlay-b.js, which
 * fill these blocks from /api/live/{token}.json once a second (public/js/overlay-common.js).
 *
 * Variables: $title, $boot (dataUrl, everyMs, layout: the car's saved placements).
 */
?>
<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="robots" content="noindex, nofollow">
	<title><?= e($title) ?></title>
	<link rel="stylesheet" href="<?= e(asset('css/overlay-fonts.css')) ?>">
	<link rel="stylesheet" href="<?= e(asset('css/overlay-b.css')) ?>">
</head>
<body>
<div id="clock"></div>
<div id="band"></div>
<div id="tower"></div>
<div id="lower"><div id="pred"></div><div id="l3"></div></div>
<div id="mapp"></div>
<script type="application/json" id="overlay-boot"><?= json_encode($boot, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES) ?></script>
<?= flags_table_tag() ?>
<script src="<?= e(asset('js/rw-flags.js')) ?>"></script>
<script src="<?= e(asset('js/rw-time.js')) ?>"></script>
<?php foreach (['track-map-core', 'map-anim-core', 'map-anim', 'overlay-map', 'overlay-common'] as $js): ?>
<script src="<?= e(asset('js/' . $js . '.js')) ?>"></script>
<?php endforeach; ?>
<script src="<?= e(asset('js/overlay-b.js')) ?>"></script>
</body>
</html>
