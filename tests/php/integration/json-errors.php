<?php
/**
 * A JSON error reply's "error" is a sentence for the person: rw.js and the sheet's lights show it as it is.
 * A reply a script acts on also carries a machine "code". Required from tests/run.php after record-locking.php:
 * uses its $rlUrl, $rlP, $rlPost, $rlRunClash and $rlBridged, and run.php's $tsCall, $tsJ and $tsViewer.
 */

declare(strict_types=1);

$jeSentence = fn ($text) => is_string($text) && preg_match('/^\p{Lu}.*[.!?]$/su', $text) === 1;
$jeCheck = function (string $what, $resp, int $status, ?string $code = null) use ($tsJ, $jeSentence): void {
	$j = $tsJ($resp) ?? [];
	check($resp->status === $status && $jeSentence($j['error'] ?? null) && ($j['code'] ?? null) === $code,
		'json errors: ' . $what . ' is ' . $status . ' with a sentence' . ($code !== null ? ' and code ' . $code : '') . ' (got ' . $resp->status . ' ' . $resp->body . ')');
};

$jeCheck('a signed-out call', $tsCall('GET', '/me/prefs/sheet-layout', null), 401, 'signed_out');
$jeCheck('a layout too large to keep', $tsCall('POST', '/me/prefs/sheet-layout', $rlP, null, json_encode(['layout' => ['x' => str_repeat('a', 70000)]])), 413, 'too_large');
$jeCheck('a layout that is no layout', $tsCall('POST', '/me/prefs/sheet-layout', $rlP, null, json_encode(['layout' => 5])), 422, 'invalid');
$jeCheck('a fueling mode that is neither rig nor jugs', $rlPost($rlUrl . '/fueling', $rlP, ['fueling' => 'hose']), 422);
$jeCheck('a viewer saving a run\'s readings', $tsCall('POST', $rlUrl . '/runs', $tsViewer, null, json_encode(['after_lap_id' => null, 'data' => ['start' => [], 'end' => []]])), 403);
$jeCheck('a save refused by a conflict', $rlRunClash, 409, 'conflict');
check(($tsJ($rlRunClash)['conflicts'] ?? []) !== [], 'json errors: a conflict reply still lists the conflicts');
$jeCheck('official laps from a tab that is not the writer', $rlBridged, 409, 'not_writer');
check(($tsJ($rlBridged)['writer']['source'] ?? null) === 'bridge', 'json errors: a not-writer reply still says who the writer is');
