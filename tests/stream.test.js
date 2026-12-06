// Tests for public/js/stream-core.js: what the run sheet's Stream light and the Stream page say about a car's stream.
// Run: node tests/stream.test.js
const assert = require('assert');
const C = require('../public/js/stream-core.js');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const NOW = Date.parse('2026-12-07T13:00:00Z');
const iso = (s) => new Date(NOW - s * 1000).toISOString();
function stream(over, status) {
	return Object.assign({
		host: 'zeus', car: '#979 · 979', live_url: 'https://www.youtube.com/live/abc', mode: 'hold', seq: 3, arm_at_utc: null, set_by: 'Preston Brown',
		zone: 'America/Chicago', status_age_s: 2,
		status: Object.assign({ applied_seq: 3, mode: 'hold', mode_set_by: 'raceworks seq 3 (Preston Brown)',
			broadcast: { state: 'off', since_utc: null, arm_at_utc: null, arm_expires_utc: null },
			car_feed: { up: false, last_frame_utc: null }, youtube: { connected: false, fps: null, kbps: null }, program_feed: { enabled: null, readers: null } }, status),
	}, over);
}

test('duration: h:mm:ss over an hour, m:ss under', () => {
	assert.strictEqual(C.duration(4985), '1:23:05');
	assert.strictEqual(C.duration(65), '1:05');
	assert.strictEqual(C.duration(-4), '0:00');
});

test('light: hold is grey and hollow', () => {
	const l = C.light(stream(), 0, NOW);
	assert.deepStrictEqual([l.state, l.on, l.word, l.pending], ['idle', false, 'hold', false]);
});

test('light: armed is blue', () => {
	const l = C.light(stream({ mode: 'arm' }, { mode: 'armed' }), 0, NOW);
	assert.deepStrictEqual([l.state, l.on, l.word], ['armed', true, 'ARMED']);
});

test('light: standby is amber', () => {
	const l = C.light(stream({}, { mode: 'armed', broadcast: { state: 'standby' } }), 0, NOW);
	assert.deepStrictEqual([l.state, l.on, l.word], ['wait', true, 'STANDBY']);
});

test('light: live is red and counts how long it has been live', () => {
	const l = C.light(stream({}, { mode: 'live', broadcast: { state: 'live', since_utc: iso(4985) } }), 0, NOW);
	assert.deepStrictEqual([l.state, l.on, l.word], ['bad', true, 'LIVE 1:23:05']);
});

test('light: no report yet, or one older than 15 s, is dim', () => {
	assert.strictEqual(C.light(stream({ status: null, status_age_s: null }), 0, NOW).state, 'stale');
	assert.strictEqual(C.light(stream({ status: null, status_age_s: null }), 0, NOW).word, 'no host');
	assert.strictEqual(C.light(stream({ status_age_s: 30 }), 0, NOW).state, 'idle');
	assert.strictEqual(C.light(stream({ status_age_s: 31 }), 0, NOW).state, 'stale');
	assert.strictEqual(C.light(stream({ status_age_s: 31 }), 0, NOW).word, 'stale');
});

test('light: the status ages on the page between polls', () => {
	const s = stream({ status_age_s: 25 });
	assert.strictEqual(C.light(s, 4, NOW).state, 'idle');
	assert.strictEqual(C.light(s, 6, NOW).state, 'stale');
});

test('light: the editor\'s worst case (a 5 s old report, a 10 s poll, slow round trips) is not stale', () => {
	assert.strictEqual(C.light(stream({ status_age_s: 5 }), 10 + 2, NOW).state, 'idle');
});

test('light: the limit is the one the server sends', () => {
	const s = stream({ status_age_s: 20, stale_s: 45 });
	assert.strictEqual(C.staleS(s), 45);
	assert.strictEqual(C.light(s, 20, NOW).state, 'idle');
	assert.strictEqual(C.light(s, 26, NOW).state, 'stale');
	assert.strictEqual(C.staleS(stream()), 30);
});

test('light: a live broadcast the host stopped reporting is dim, not red', () => {
	const l = C.light(stream({ status_age_s: 40 }, { broadcast: { state: 'live', since_utc: iso(100) } }), 0, NOW);
	assert.strictEqual(l.state, 'stale');
	assert.strictEqual(l.on, false);
});

test('pending: a mode asked for that the host has not applied yet', () => {
	assert.strictEqual(C.pending(stream()), false);
	assert.strictEqual(C.pending(stream({ seq: 4 })), true);
	assert.strictEqual(C.pending(stream({ seq: 0 }, { applied_seq: null })), false);
	assert.strictEqual(C.pending(stream({ seq: 1 }, { applied_seq: null })), true);
	assert.strictEqual(C.light(stream({ seq: 4, mode: 'auto' }), 0, NOW).word, 'hold …');
});

test('rows: a host that never reported', () => {
	const r = C.rows(stream({ status: null, status_age_s: null }), 0, NOW);
	assert.strictEqual(r[0][1], 'zeus: no report yet');
	assert.strictEqual(r[1][1], 'asked for: hold by Preston Brown');
});

test('rows: before anyone has asked for anything', () => {
	const r = C.rows(stream({ seq: 0 }), 0, NOW);
	assert.ok(r[1][1].indexOf('nothing asked for yet') < 0, 'a host that reported shows its own mode: ' + r[1][1]);
	assert.strictEqual(C.rows(stream({ seq: 0, status: null, status_age_s: null }), 0, NOW)[1][1], 'nothing asked for yet');
});

test('rows: feed, YouTube rate and the pull feed', () => {
	const s = stream({}, { mode: 'live', broadcast: { state: 'live', since_utc: iso(60) },
		car_feed: { up: true, last_frame_utc: iso(1) }, youtube: { connected: true, fps: 29.9, kbps: 4600 }, program_feed: { enabled: true, readers: 1 } });
	const r = Object.fromEntries(C.rows(s, 0, NOW).map((x) => [x[0], x]));
	assert.strictEqual(r['Car feed'][1], 'up, last frame 1 s ago');
	assert.strictEqual(r['Car feed'][2], 'ok');
	assert.strictEqual(r['YouTube'][1], 'up, 4.6 Mb 30 fps');
	assert.strictEqual(r['Hand-made feed'][1], 'on, 1 reader');
	assert.strictEqual(r['Broadcast'][1], 'live for 1:00');
	assert.strictEqual(r['Broadcast'][2], 'bad');
});

test('rows: pull feed readers unknown show a dash; a zero bitrate is not shown', () => {
	const r = Object.fromEntries(C.rows(stream({}, { youtube: { connected: false, fps: null, kbps: 0 }, program_feed: { enabled: true, readers: null } }), 0, NOW).map((x) => [x[0], x]));
	assert.strictEqual(r['Hand-made feed'][1], 'on, \u2013 readers');
	assert.strictEqual(r['YouTube'][1], 'down');
});

test('rows: unreported fields say unknown and the pull feed row is left out', () => {
	const s = stream({}, { car_feed: { up: null }, youtube: { connected: null }, program_feed: { enabled: null } });
	const r = Object.fromEntries(C.rows(s, 0, NOW).map((x) => [x[0], x]));
	assert.strictEqual(r['Car feed'][1], 'unknown');
	assert.strictEqual(r['YouTube'][1], 'unknown');
	assert.strictEqual(r['Hand-made feed'], undefined);
});

test('rows: a stale host says so, and a mode not applied yet shows what was asked for', () => {
	const stale = C.rows(stream({ status_age_s: 70 }), 0, NOW);
	assert.strictEqual(stale[0][1], 'zeus: no report for 1:10 (stale)');
	assert.strictEqual(stale[0][2], 'bad');
	const arm = C.rows(stream({ seq: 4, mode: 'arm', arm_at_utc: '2026-12-07T13:00:00Z' }), 0, NOW, () => '7:00 AM');
	assert.ok(arm[1][1].indexOf('asked for: arm at 7:00 AM by Preston Brown, not applied yet') >= 0, arm[1][1]);
});

test('liveConfirm names the car and the YouTube URL, or says there is none', () => {
	assert.ok(C.liveConfirm(stream()).indexOf('#979 · 979') >= 0 && C.liveConfirm(stream()).indexOf('https://www.youtube.com/live/abc') >= 0);
	assert.ok(C.liveConfirm(stream({ live_url: null })).indexOf('No YouTube watch link') >= 0);
});

const F1 = '0190f0a0-0000-7000-8000-000000000001';
const F2 = '0190f0a0-0000-7000-8000-000000000002';

test('settings: no row before anyone set any', () => {
	assert.strictEqual(C.settings(stream({ config_seq: 0 })), null);
	assert.strictEqual(C.rows(stream({ config_seq: 0 }), 0, NOW).some((r) => r[0] === 'Settings'), false);
});

test('settings: applied once the host reports the latest config_seq, pending before, an error in red', () => {
	assert.deepStrictEqual(C.settings(stream({ config_seq: 4 }, { config: { applied_seq: 4, error: null } })), ['applied', 'ok']);
	assert.deepStrictEqual(C.settings(stream({ config_seq: 5 }, { config: { applied_seq: 4, error: null } })), ['changed here, not applied by the host yet', 'warn']);
	assert.deepStrictEqual(C.settings(stream({ config_seq: 5 })), ['changed here, not applied by the host yet', 'warn']);
	assert.deepStrictEqual(C.settings(stream({ config_seq: 5 }, { config: { applied_seq: 4, error: 'mediamtx reload failed' } })), ['not applied: mediamtx reload failed', 'bad']);
	const r = Object.fromEntries(C.rows(stream({ config_seq: 4 }, { config: { applied_seq: 4 } }), 0, NOW).map((x) => [x[0], x.slice(1)]));
	assert.deepStrictEqual(r.Settings, ['applied', 'ok']);
	assert.strictEqual(r['Pull feeds'], undefined);
	const bad = Object.fromEntries(C.rows(stream({ config_seq: 4, feeds_unreadable: 2 }), 0, NOW).map((x) => [x[0], x.slice(1)]));
	assert.deepStrictEqual(bad['Pull feeds'], ['2 feeds need a new link (the app key changed): Replace link', 'bad']);
});

test('onAir: live or standby on a fresh report only', () => {
	assert.strictEqual(C.onAir(stream({}, { broadcast: { state: 'live' } }), 0), true);
	assert.strictEqual(C.onAir(stream({}, { broadcast: { state: 'standby' } }), 0), true);
	assert.strictEqual(C.onAir(stream({}, { broadcast: { state: 'off' } }), 0), false);
	assert.strictEqual(C.onAir(stream({ status_age_s: 2 }, { broadcast: { state: 'live' } }), 60), false);
	assert.strictEqual(C.onAir(stream({ status: null }), 0), false);
});

test('feedReaders: the host\'s count of that feed, out of the limit', () => {
	const s = stream({}, { pull_feeds: [{ id: F1, up: true, readers: 1 }, { id: F2, up: true, readers: null }] });
	assert.strictEqual(C.feedReaders(s, F1, 0, 2), '1 of 2');
	assert.strictEqual(C.feedReaders(s, F2, 0, 2), '–');
});

test('feedReaders: not on the host yet until it reports the feed; down when it says so; a dash when stale', () => {
	assert.strictEqual(C.feedReaders(stream({}, { pull_feeds: [] }), F1, 0, 2), 'not on the host yet');
	assert.strictEqual(C.feedReaders(stream({}, { pull_feeds: [{ id: F1, up: false, readers: 0 }] }), F1, 0, 2), 'down');
	assert.strictEqual(C.feedReaders(stream({}, { pull_feeds: [{ id: F1, up: true, readers: 1 }] }), F1, 60, 2), '–');
	assert.strictEqual(C.feedReaders(stream({ status: null }), F1, 0, 2), '–');
});

test('legacyFeed: the hand-made feed shows only while the host reports it on', () => {
	assert.deepStrictEqual(C.legacyFeed(stream({}, { program_feed: { enabled: true, readers: 2 } })), { readers: '2' });
	assert.deepStrictEqual(C.legacyFeed(stream({}, { program_feed: { enabled: true, readers: null } })), { readers: '–' });
	assert.strictEqual(C.legacyFeed(stream({}, { program_feed: { enabled: false, readers: null } })), null);
	assert.strictEqual(C.legacyFeed(stream({ status: null })), null);
});

console.log(passed + ' passed');
