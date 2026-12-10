<?php
/**
 * Shared plumbing: IN lists, database times, tokens and role rank. No database.
 */

declare(strict_types=1);

use RaceWorks\Core\Db;
use RaceWorks\Core\Perm;
use RaceWorks\Core\Time;
use RaceWorks\Core\Token;

// ── IN lists ─────────────────────────────────────────────────────────────────
check(Db::inList(['a', 'b', 'a'], 'k') === [':k0, :k1', ['k0' => 'a', 'k1' => 'b']], 'IN list: one named param per distinct value, under the prefix');
check(Db::inList([]) === ['NULL', []], 'IN list: an empty list is NULL, which matches nothing and is valid SQL');

// ── Database times (DATETIME and DATETIME(3), UTC) ───────────────────────────
check(Time::dbMs('2026-12-05 16:00:00.250') === 1796486400250, 'db time: a DATETIME(3) is its epoch ms');
check(Time::dbMs('2026-12-05 16:00:00') === 1796486400000 && Time::dbMs('2026-12-05 16:00:00.5') === 1796486400500, 'db time: no fraction is .000, a short one is tenths');
check(Time::dbMs('2026-12-05') === 1796428800000, 'db time: a date alone is its midnight UTC');
check(Time::dbDt(1796486400007) === '2026-12-05 16:00:00.007' && Time::dbMs(Time::dbDt(1796486400007)) === 1796486400007, 'db time: ms → DATETIME(3) and back');

// ── Share tokens ─────────────────────────────────────────────────────────────
$tok = Token::mint();
check(Token::valid($tok) && Token::mint() !== $tok, 'token: a minted token is valid and new each time');
check(!Token::valid(strtoupper($tok)) && !Token::valid(substr($tok, 1)) && !Token::valid($tok . '0') && !Token::valid('../' . substr($tok, 3)), 'token: upper case, short, long or a path is no token');

// ── Role rank ────────────────────────────────────────────────────────────────
check(array_map([Perm::class, 'rank'], ['viewer', 'crew', 'engineer', 'manager', 'admin', 'owner']) === [0, 1, 2, 3, 4, 5], 'role rank: viewer lowest, owner highest');
check(Perm::rank('root') === null && Perm::rank(null) === null, 'role rank: a name that is no role has none');

// ── Request values: one of a list, a yes/no switch ──────────────────────────
$rqReq = new \RaceWorks\Core\Request('GET', '/x', ['show' => 'open', 'kind' => ' tech ', 'bad' => 'drop table', 'on' => '1', 'off' => 'yes'], ['p' => '1']);
check($rqReq->oneOf('show', ['open', 'all'], 'all') === 'open' && $rqReq->oneOf('kind', ['setup', 'tech'], 'setup') === 'tech', 'request: oneOf gives an allowed value, trimmed');
check($rqReq->oneOf('bad', ['open', 'all'], 'all') === 'all' && $rqReq->oneOf('missing', ['open'], '') === '', 'request: oneOf gives the default for anything else or nothing');
check($rqReq->flag('on') && $rqReq->flag('p') && !$rqReq->flag('off') && !$rqReq->flag('missing'), 'request: flag is true only for 1, from the form or the query string');
