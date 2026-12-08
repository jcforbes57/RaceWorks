<?php
/**
 * Core\Time's duration text and parser against tests/fixtures/durations.json, the file public/js/rw-time.js is tested with.
 * No database.
 */

declare(strict_types=1);

use RaceWorks\Core\Time;

$duFixture = json_decode((string) file_get_contents(__DIR__ . '/../../fixtures/durations.json'), true);
$duBad = [];
foreach ($duFixture['duration'] as $c) {
	$got = Time::duration($c['ms'], $c['withHours'], $c['decimals']);
	if ($got !== $c['text']) {
		$duBad[] = "{$c['ms']} ms, {$c['decimals']} decimals: {$got} want {$c['text']}";
	}
}
foreach ($duFixture['parse'] as $c) {
	$got = Time::parseDuration($c['text']);
	if ($got !== $c['ms']) {
		$duBad[] = 'parse ' . json_encode($c['text']) . ': ' . json_encode($got) . ' want ' . json_encode($c['ms']);
	}
}
check($duBad === [], 'durations: Core\Time gives every answer in tests/fixtures/durations.json: ' . implode('; ', $duBad));
