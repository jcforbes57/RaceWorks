<?php
/**
 * The check() harness shared by tests/run.php and tests/php/unit/*.php.
 * check() counts and prints "FAIL: label" for each check that does not hold.
 */

declare(strict_types=1);

$passed = 0;
$failed = 0;
function check(bool $ok, string $label): void {
	global $passed, $failed;
	if ($ok) {
		$passed++;
	} else {
		$failed++;
		echo "FAIL: {$label}\n";
	}
}
function throws(callable $fn): bool {
	try {
		$fn();
	} catch (Throwable) {
		return true;
	}
	return false;
}
