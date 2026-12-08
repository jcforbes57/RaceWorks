<?php
/**
 * The run sheet pages' stylesheets and scripts, in load order: the one list.
 *
 * $part   'head' (stylesheets, for the layout's <head>) or 'body' (scripts, after the page)
 * $page   'sheet' (the run sheet) or 'map' (the track map's own page)
 * $mode   the plan's mode; the race-only panels load for 'race'
 * $stream the sheet has a stream light (Stream::forPlan)
 * $fieldTiming  the live timing boot, or empty: Race Monitor's reader and the field table load with it
 *
 * Adding a module is one line in $scripts. A file's pages and its condition sit on that line;
 * the order of the list is the load order.
 */
$part = $part ?? 'body';
$page = $page ?? 'sheet';
$flags = ['always' => true, 'stream' => !empty($stream), 'timing' => !empty($fieldTiming), 'race' => ($mode ?? 'race') === 'race'];
// [file, pages, condition]. The map page needs the engine only for the field table.
$scripts = [
	['rw-flags', ['sheet', 'map'], 'always'],
	['fuel-anchor', ['sheet'], 'always'],
	['strategy-engine', ['sheet', 'map'], $page === 'sheet' ? 'always' : 'timing'],
	['strategy-rivals', ['sheet'], 'always'],
	['inline-edit', ['sheet'], 'always'],
	['sheet-layout', ['sheet'], 'always'],
	['map-feed', ['sheet', 'map'], 'always'],
	['track-map-core', ['sheet', 'map'], 'always'],
	['track-map-draw', ['sheet', 'map'], 'always'],
	['track-map', ['sheet', 'map'], 'always'],
	['lap-sectors-core', ['sheet'], 'always'],
	['lap-sectors', ['sheet'], 'always'],
	['stream-core', ['sheet'], 'stream'],
	['stream', ['sheet'], 'stream'],
	['strategy', ['sheet'], 'always'],
	['run-weather', ['sheet'], 'always'],
	['race-control', ['sheet'], 'always'],
	['rmonitor', ['sheet', 'map'], 'timing'],
	['msgpack', ['sheet', 'map'], 'timing'],
	['redmist', ['sheet', 'map'], 'timing'],
	['timing-source', ['sheet', 'map'], 'timing'],
	['field-timing', ['sheet', 'map'], 'timing'],
	['strategy-model', ['sheet'], 'race'],
	['strategy-panel', ['sheet'], 'race'],
];
$styles = ['track-map'];   // loaded in the head on both pages: the map panel is on both
if ($part === 'head') {
	foreach ($styles as $css) {
		echo '<link rel="stylesheet" href="' . e(asset('css/' . $css . '.css')) . '">' . "\n";
	}
	return;
}
echo flags_table_tag();
foreach ($scripts as [$file, $pages, $when]) {
	if (in_array($page, $pages, true) && $flags[$when]) {
		echo '<script src="' . e(asset('js/' . $file . '.js')) . '" defer></script>' . "\n";
	}
}
