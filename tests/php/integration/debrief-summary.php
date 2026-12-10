<?php
/**
 * The event debrief shows the run sheet's own figures (PlanSummary): the summary the sheet sends for
 * tests/fixtures/debrief-summary.json (tests/strategy-engine.test.js checks the sheet works it out),
 * with a note when the sheet changed since and when no sheet has sent any. Required from tests/run.php:
 * uses its $a, $tsCall and $tsEngineer.
 */

declare(strict_types=1);

$dsFx = json_decode((string) file_get_contents(__DIR__ . '/../../fixtures/debrief-summary.json'), true);
$dsEvent = $a->insert('events', ['name' => 'DS event', 'start_date' => '2026-12-01', 'end_date' => '2026-12-02']);
$dsPeople = ['ann' => $a->insert('people', ['first_name' => 'Ann', 'last_name' => 'Debrief']), 'bob' => $a->insert('people', ['first_name' => 'Bob', 'last_name' => 'Debrief'])];
$dsPlan = $a->insert('strategy_plans', ['event_id' => $dsEvent, 'name' => 'DS race', 'race_start_at' => '2026-12-01 15:00:00'] + $dsFx['plan']);
foreach ($dsFx['laps'] as $l) {
	$a->insert('strategy_laps', ['plan_id' => $dsPlan, 'seq' => $l['seq'], 'flag' => $l['flag'], 'lap_ms' => $l['lap_ms'],
		'driver_person_id' => $l['driver'] === null ? null : $dsPeople[$l['driver']], 'excluded' => $l['excluded'] ?? 0, 'notes' => $l['notes'] ?? null]);
}
$dsOther = $a->insert('strategy_plans', ['event_id' => $dsEvent, 'name' => 'DS practice', 'race_start_at' => '2026-12-01 18:00:00'] + $dsFx['plan']);

// The summary as the sheet sends it, its driver keys as the people's ids.
$dsSent = $dsFx['summary'];
$dsSent['best_driver'] = $dsPeople[$dsSent['best_driver']];
$dsSent['drivers'] = array_map(fn ($d) => ['id' => $dsPeople[$d['id']]] + $d, $dsSent['drivers']);
$dsRev = fn () => (int) $a->value('SELECT revision FROM strategy_plans WHERE team_id = :team_id AND id = :id', ['id' => $dsPlan]);
$dsKept = $tsCall('POST', '/strategy/' . $dsPlan . '/summary', $tsEngineer, null, json_encode(['summary' => $dsSent, 'rev' => $dsRev()]));
check($dsKept->status === 200 && (json_decode($dsKept->body, true)['kept'] ?? null) === true, 'debrief figures: the sheet\'s summary is kept');

// The page's driver table rows, and its session blocks' text, as shown.
$dsPage = fn () => (string) $tsCall('GET', '/events/' . $dsEvent . '/debrief', $tsEngineer)->body;
$dsRows = function (string $html): array {
	preg_match('#<table class="grid debrief-drivers">.*?</table>#s', $html, $t);
	preg_match_all('#<tr>(.*?)</tr>#s', $t[0] ?? '', $trs);
	return array_values(array_filter(array_map(fn ($tr) => (preg_match_all('#<td[^>]*>(.*?)</td>#s', $tr, $m) ? array_map(fn ($c) => trim(html_entity_decode(strip_tags($c))), $m[1]) : []), $trs[1])));   // the header row has no td
};
$dsBlock = fn (string $html, string $plan) => preg_match('#<section class="debrief-block debrief-session" id="s-' . preg_quote($plan, '#') . '">(.*?)</section>#s', $html, $m) ? $m[1] : '';
$dsHtml = $dsPage();
$dsWant = array_map(fn ($d) => [['ann' => 'Ann Debrief', 'bob' => 'Bob Debrief'][$d['id']], (string) $d['laps'], fmt_ms($d['best_ms']), (string) $d['best_lap'], fmt_ms($d['avg_green_ms']), fmt_ms($d['drive_ms'], true, 0)], $dsFx['summary']['drivers']);
check($dsRows($dsBlock($dsHtml, $dsPlan)) === $dsWant, 'debrief figures: each driver\'s laps, best, best lap, average green and drive time are the sheet\'s (got ' . json_encode($dsRows($dsBlock($dsHtml, $dsPlan))) . ')');
check(str_contains($dsBlock($dsHtml, $dsPlan), fmt_ms(98000)) && str_contains($dsBlock($dsHtml, $dsPlan), 'lap 5, Bob Debrief') && !str_contains($dsBlock($dsHtml, $dsPlan), 'debrief-figures-note'),
	'debrief figures: the session\'s best lap, its lap and driver, and no note while they are current');
check(str_contains($dsBlock($dsHtml, $dsOther), 'No figures yet'), 'debrief figures: a sheet that never sent any says to open it');

\RaceWorks\Plans::touch($a, $dsPlan);
$dsStale = $dsBlock($dsPage(), $dsPlan);
check(str_contains($dsStale, 'from before the sheet\'s last change') && $dsRows($dsStale) === $dsWant, 'debrief figures: after the sheet changes they still show, with a note to open it');
