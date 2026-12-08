<?php
/**
 * The run sheet pages' script list (templates/strategy/_scripts.php): what each page and each flag loads. No database.
 */

declare(strict_types=1);

$scList = function (array $data): array {
	preg_match_all('#<script src="[^"]*/js/([a-z0-9-]+)\.js#', partial('strategy/_scripts', $data + ['part' => 'body']), $m);
	return $m[1];
};
$flags = [[], ['stream' => true], ['fieldTiming' => ['race' => 'x']], ['mode' => 'practice'], ['stream' => true, 'fieldTiming' => ['race' => 'x'], 'mode' => 'race']];

$scBad = [];
foreach (['sheet', 'screen', 'map'] as $scPage) {
	foreach ($flags as $f) {
		$names = $scList(['page' => $scPage] + $f);
		if (count($names) !== count(array_unique($names))) {
			$scBad[] = $scPage . ' ' . json_encode($f);
		}
	}
}
check($scBad === [], 'scripts: no file is listed twice for any page and flags: ' . implode('; ', $scBad));

$sheet = $scList(['page' => 'sheet', 'mode' => 'race']);
check(!in_array('stream', $sheet, true) && !in_array('rmonitor', $sheet, true) && in_array('strategy-panel', $sheet, true), 'scripts: the run sheet loads the stream scripts only with a stream, Race Monitor\'s only with live timing, the race panels in a race');
check(in_array('stream', $scList(['page' => 'sheet', 'stream' => true]), true) && in_array('rmonitor', $scList(['page' => 'sheet', 'fieldTiming' => ['race' => 'x']]), true), 'scripts: a stream and live timing each add their scripts');
check(!in_array('strategy-panel', $scList(['page' => 'sheet', 'mode' => 'practice']), true), 'scripts: the race panels stay out of a practice sheet');

// A file's reader comes before the file that uses it, on every page that loads both.
$order = $scList(['page' => 'sheet', 'mode' => 'race', 'stream' => true, 'fieldTiming' => ['race' => 'x']]);
$before = fn (string $a, string $b) => array_search($a, $order, true) < array_search($b, $order, true);
check($before('track-map-core', 'track-map') && $before('track-map-draw', 'track-map') && $before('rmonitor', 'field-timing') && $before('stream-core', 'stream') && $before('strategy-model', 'strategy-panel') && $before('strategy-engine', 'strategy'), 'scripts: each file loads after the files it reads');

// The flag table loads before every reader of it, on both pages, with its data block ahead of the scripts.
$flOrder = $scList(['page' => 'sheet', 'mode' => 'race', 'fieldTiming' => ['race' => 'x']]);
check(array_reduce(['strategy-engine', 'track-map', 'field-timing', 'strategy', 'strategy-panel'], fn ($ok, $f) => $ok && array_search('rw-flags', $flOrder, true) < array_search($f, $flOrder, true), true), 'scripts: rw-flags loads before every reader of the flag table');
$flBody = partial('strategy/_scripts', ['part' => 'body', 'page' => 'map']);
check(strpos($flBody, 'id="rw-flags-table"') !== false && strpos($flBody, 'id="rw-flags-table"') < strpos($flBody, 'rw-flags.js'), 'scripts: the flag table\'s data block comes before the script that reads it');

// The map page: the map and, with live timing, the field reader; none of the sheet's.
$map = $scList(['page' => 'map']);
check($map === ['rw-flags', 'map-feed', 'track-map-core', 'track-map-draw', 'map-anim-core', 'map-anim', 'track-map'], 'scripts: the map page without live timing loads just the map: ' . implode(', ', $map));
$mapT = $scList(['page' => 'map', 'fieldTiming' => ['race' => 'x']]);
check(array_diff(['strategy-engine', 'rmonitor', 'field-timing'], $mapT) === [] && !in_array('strategy', $mapT, true), 'scripts: the map page with live timing adds the field reader');

// Stylesheets go to the head, and only the head part prints them.
$head = partial('strategy/_scripts', ['part' => 'head']);
check(str_contains($head, 'css/track-map.css') && !str_contains($head, '<script') && !str_contains(partial('strategy/_scripts', ['part' => 'body']), '<link'), 'scripts: the head part is the stylesheets, the body part the scripts');
