<?php
/**
 * Time zones, units, durations, ids and encryption. No database.
 */

declare(strict_types=1);

use RaceWorks\Core\Crypto;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Core\Uuid;

// ── Encryption ───────────────────────────────────────────────────────────────
$secret = Crypto::encrypt('TT1274B76');
check(str_starts_with((string) $secret, 'v1:') && !str_contains((string) $secret, 'TT1274'), 'encrypted value hides the plain text');
check(Crypto::decrypt($secret) === 'TT1274B76', 'decrypts back to the original');
$tampered = substr((string) $secret, 0, -2) . (substr((string) $secret, -2) === 'AA' ? 'BB' : 'AA');
check(Crypto::decrypt($tampered) === null, 'a tampered value fails to decrypt instead of returning garbage');
check(Crypto::mask('TT1274B76') === '••••B76', 'masking shows only the tail');

// ── Time, units, durations ───────────────────────────────────────────────────
check(Time::toUtc('2026-12-05T10:00', 'America/Chicago') === '2026-12-05 16:00:00', 'track local time → UTC (CST)');
check(Time::toUtc('2026-07-05T10:00', 'America/Chicago') === '2026-07-05 15:00:00', 'track local time → UTC (CDT)');
check(Time::inputValue('2026-12-05 16:00:00', 'America/Chicago') === '2026-12-05T10:00', 'UTC → form value in track time');
check(Time::parseDuration('1:35.5') === 95500 && Time::parseDuration('2:00:00') === 7200000, 'durations parse');
check(Time::duration(95500) === '1:35.500' && Time::duration(7200000, true, 0) === '2:00:00', 'durations format');
check(abs(Units::toKm(2.279, 'mi') - 3.66766) < 0.0001, 'miles → km');
check(abs(Units::mmTo(Units::toMm(10.0, '32nds'), '32nds') - 10.0) < 1e-9, 'tread 32nds round-trip');
check(Uuid::valid(Uuid::v7()) && Uuid::v7() !== Uuid::v7(), 'UUIDv7 ids are valid and unique');

// ── Typing times on a phone number pad ───────────────────────────────────────
check(Time::parseDuration('1.35.500') === 95500 && Time::parseDuration('1,35,5') === 95500
	&& Time::parseDuration('95,5') === 95500 && Time::parseDuration('0.30.00') === 30000 && Time::parseDuration('0.30.00.0') === 1800000, 'times: dots and commas stand in for colons (two or more), the last is always the decimal point');
