<?php
/**
 * The run sheet pages' stylesheets and scripts, in load order: the one list.
 *
 * $part   'head' (stylesheets, for the layout's <head>) or 'body' (scripts, after the page)
 * $page   'sheet' (the run sheet), 'screen' (the control screen) or 'map' (the track map's own page)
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
$S = ['sheet', 'screen'];
$ALL = ['sheet', 'screen', 'map'];
// [file, pages, condition]. The map page needs the engine only for the field table.
$scripts = [
	['rw-flags', $ALL, 'always'],
	['fuel-anchor', $S, 'always'],
	['strategy-engine', $ALL, $page === 'map' ? 'timing' : 'always'],
	['strategy-rivals', $S, 'always'],
	['inline-edit', $S, 'always'],
	['rw-menu', $S, 'always'],
	['rw-help', $S, 'always'],
	['scroll-keep', $S, 'always'],
	['sheet-layout', $S, 'always'],
	['map-feed', $ALL, 'always'],
	['track-map-core', $ALL, 'always'],
	['track-map-draw', $ALL, 'always'],
	['map-anim-core', $ALL, 'always'],
	['map-anim', $ALL, 'always'],
	['track-map', $ALL, 'always'],
	['lap-sectors-core', $S, 'always'],
	['lap-sectors', $S, 'always'],
	['sheet-hub', $S, 'always'],
	['sheet-windows', $S, 'always'],
	['sheet-kit', $S, 'always'],
	['sheet-outbox', $S, 'always'],
	['conflict-core', $S, 'always'],
	['conflict-ui', $S, 'always'],
	['presence-core', $S, 'always'],
	['fuel-press', $S, 'always'],
	['save-button', $S, 'always'],
	['stream-core', $S, 'stream'],
	['stream', $S, 'stream'],
	['tire-car-outline', $S, 'always'],
	['fuel-cmd', $S, 'always'],
	['window-goto', $S, 'always'],
	['card-links-core', $S, 'always'],
	['sheet-columns', $S, 'always'],
	['sheet-race-core', $S, 'always'],
	['sheet-race', $S, 'always'],
	['sheet-figures-core', $S, 'always'],
	['sheet-figures', $S, 'always'],
	['windows/summary', $S, 'always'],
	['sheet-pinned', $S, 'always'],
	['windows/tires', $S, 'always'],
	['windows/timeline', $S, 'always'],
	['sheet-run-records', $S, 'always'],
	['windows/runs', $S, 'always'],
	['windows/fuel-plan', $S, 'always'],
	['windows/pressures', $S, 'always'],
	['windows/lap-clock', $S, 'always'],
	['sheet-flags', $S, 'always'],
	['sheet-bar', $S, 'always'],
	['sheet-inline', $S, 'always'],
	['lap-entry', $S, 'always'],
	['sheet-sync', $S, 'always'],
	['windows/laps', $S, 'always'],
	['strategy', $S, 'always'],
	['stop-records-core', $S, 'always'],
	['plan-inputs-core', $S, 'always'],
	['windows/sheet-panels', $S, 'always'],
	['run-weather', $S, 'always'],
	['race-control', $S, 'always'],
	['keep-view', ['screen'], 'always'],
	['extra-picks', ['screen'], 'always'],
	['rmonitor', $ALL, 'timing'],
	['msgpack', $ALL, 'timing'],
	['redmist', $ALL, 'timing'],
	['timing-source', $ALL, 'timing'],
	['keep-view', ['sheet'], 'timing'],
	['field-timing', $ALL, 'timing'],
	['strategy-model', $S, 'race'],
	['strategy-panel', $S, 'race'],
	['windows/adapters', $S, 'always'],
	['sheet-page', ['sheet'], 'always'],
	['screen-focus', ['screen'], 'always'],
	['window-vs', ['screen'], 'always'],
	['field-race', ['screen'], 'race'],
	['pit-ghost-core', ['screen'], 'race'],
	['windows/competitors', ['screen'], 'race'],
	['vendor/dockview/dockview-core.min', ['screen'], 'always'],
	['screen-layouts', ['screen'], 'always'],
	['screen-alerts', ['screen'], 'always'],
	['screen-drag', ['screen'], 'always'],
	['screen', ['screen'], 'always'],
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
		echo '<script src="' . e(asset((str_starts_with($file, 'vendor/') ? '' : 'js/') . $file . '.js')) . '" defer></script>' . "\n";
	}
}
