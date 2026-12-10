/*
 * The flag table (config/flags.json) and everything that reads it, against the golden vectors in
 * tests/fixtures/flag-vectors.json (tests/run.php runs the same file through the PHP readers).
 *
 *     node tests/flags.test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const F = require('../public/js/rw-flags.js');
const S = require('../public/js/strategy-engine.js');
const Kit = require('../public/js/sheet-kit.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/flag-vectors.json'), 'utf8'));

let passed = 0;
function test(name, fn) {
	try {
		fn();
		passed++;
	} catch (e) {
		console.error('FAIL: ' + name);
		console.error(e.message);
		process.exitCode = 1;
	}
}

/** overlay-common.js in a page with only what it reads at load. */
function loadOverlay() {
	const win = { RWFlags: F };
	win.window = win;
	const sandbox = { window: win, URLSearchParams, location: { search: '' }, document: { getElementById: () => ({ textContent: '{}' }) } };
	vm.createContext(sandbox);
	vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/overlay-common.js'), 'utf8'), sandbox);
	return win.RWOverlay;
}
const O = loadOverlay();

test('every name in the vectors has its kind, caution, neutral and level', () => {
	V.names.forEach((v) => {
		assert.strictEqual(F.kind(v.name), v.kind, String(v.name));
		assert.strictEqual(F.isCaution(v.name), v.caution, String(v.name));
		assert.strictEqual(F.prop(F.kind(v.name), 'neutral') === true, v.neutral, String(v.name));
		assert.strictEqual(F.prop(F.kind(v.name), 'level'), v.level, String(v.name));
	});
});

test('the engine reads caution and band from the table', () => {
	V.names.forEach((v) => {
		assert.strictEqual(S.isCautionFlagText(v.name), v.caution, String(v.name));
		assert.strictEqual(S.liveFlagBand(v.name), v.kind === 'red' ? 'red' : v.caution ? 'yellow' : null, String(v.name));
	});
});

test('Red Mist\'s flag codes read through the table: their kind, and the engine\'s caution test (tests/fixtures/flag-vectors.json)', () => {
	V.redmist.forEach((v) => {
		assert.strictEqual(F.kind(F.redMist(v.code)), v.kind, 'code ' + v.code);
		assert.strictEqual(S.trackFlagKind(v.code), v.kind, 'code ' + v.code);
		assert.strictEqual(S.isCautionFlag(v.code), v.caution, 'code ' + v.code);
	});
});

test('precedence: every decide vector', () => {
	V.decide.forEach((v) => {
		const d = F.decide({ official: v.official, ft200: v.ft200, code35: v.code35, officialFresh: v.officialFresh, carNo: v.carNo });
		assert.deepStrictEqual([d.kind, d.source], [v.kind, v.source], v.why);
	});
});

test('the overlay shows what the table decides: label, short and loud from the kind', () => {
	V.decide.forEach((v) => {
		const s = O.flagState({ flag: { official: v.official, track: v.ft200, code35: v.code35, official_fresh: v.officialFresh }, car: { number: v.carNo } });
		assert.strictEqual(s.kind, v.kind === null ? 'none' : v.kind, v.why);
		assert.strictEqual(s.loud, v.kind !== null && F.prop(v.kind, 'loud') === true, v.why);
	});
	const fin = O.flagState({ flag: { official: 'Checkered' } });
	assert.deepStrictEqual([fin.kind, fin.label, fin.short, fin.loud], ['checkered', 'CHECKERED', 'FINISH', false]);
	const c60 = O.flagState({ flag: { official: 'Code 60' } });
	assert.deepStrictEqual([c60.kind, c60.label, c60.loud, c60.color], ['code60', 'CODE 60', true, F.prop('code60', 'color')]);
	assert.strictEqual(O.flagState({ flag: { official: 'Yellow', track: 'Yellow' } }).label, 'FULL COURSE YELLOW');
});

test('the overlay: a flag station\'s local flag is not the track\'s, and an official flag gone quiet gives way', () => {
	assert.strictEqual(O.flagState({ flag: { official: null, local: 'Yellow', track: null } }).kind, 'none', 'a local yellow alone says nothing');
	assert.strictEqual(O.flagState({ flag: { official: null, local: null, track: 'Yellow' } }).kind, 'yellow', 'the FT200\'s track flag is the fallback');
	// An official green from the bridge that died 3 minutes ago, and the track now yellow.
	const quiet = O.flagState({ flag: { official: 'Green', official_fresh: false, track: 'Yellow' } });
	assert.deepStrictEqual([quiet.kind, quiet.loud], ['yellow', true]);
	assert.strictEqual(O.flagState({ flag: { official: 'Green', official_fresh: true, track: 'Yellow' } }).kind, 'green');
	assert.strictEqual(O.flagState({ flag: { official: 'Green', track: 'Yellow' } }).kind, 'green', 'a payload without the field counts as fresh');
	assert.strictEqual(O.flagState({ flag: { official: 'Yellow', code35: true } }).label, 'CODE 35', 'Code 35 over an official yellow');
});

test('the run sheet\'s live flag letter: Code 60 and Purple are Y, red is R, the finish and black have none', () => {
	const L = (official, ft200) => F.letter({ official: official, ft200: ft200, code35: ft200 === 'purple' });
	assert.deepStrictEqual(['Code 60', 'Purple', 'Yellow', 'Code 35'].map((w) => L(w)), ['Y', 'Y', 'Y', 'Y']);
	assert.deepStrictEqual([L('Red'), L('Green'), L('Checkered'), L('Black'), L(null)], ['R', 'G', null, null, null]);
	assert.strictEqual(L(null, 'purple'), 'Y', 'the FT200\'s purple track flag with no official flag');
	assert.strictEqual(L('Green', 'purple'), 'Y', 'Code 35 over an official green');
	assert.strictEqual(L('Red', 'black'), 'R', 'red outranks black');
	assert.strictEqual(L('Black', 'red'), 'R', 'an official black gives way to a red');
	assert.strictEqual(L('White', 'yellow'), 'Y', 'a white says nothing about the lap: the FT200\'s yellow decides');
	assert.strictEqual(L('Checkered', 'yellow'), 'Y', 'so does a flag with no letter');
	assert.strictEqual(L('Black', 'yellow'), 'Y', 'black has no letter');
	assert.strictEqual(L('Black', null), null);
	assert.strictEqual(L('Yellow', 'purple'), 'Y', 'Code 35 over an official yellow is still a yellow lap');
});

test('red is a stopped field, not a cheap-stop caution; debris and meatball are local, never a caution', () => {
	['Debris', 'Meatball #979'].forEach((w) => assert.deepStrictEqual([F.isCaution(w), F.prop(F.kind(w), 'neutral'), F.prop(F.kind(w), 'lapCaution'), F.prop(F.kind(w), 'lapGreen'), F.prop(F.kind(w), 'local')], [false, null, null, null, true], w));
	assert.strictEqual(F.isCaution('Red'), false);
	assert.strictEqual(F.prop('red', 'neutral'), true);
	assert.strictEqual(S.isCautionFlagText('Red Flag'), false);
	assert.strictEqual(S.liveFlagBand('Red'), 'red', 'the band still says red');
	assert.deepStrictEqual(['Debris', 'Meatball'].map(F.kind), ['debris', 'meatball']);
});

test('the chip class: the kind, Code 35 and 60 as yellow, no kind as none', () => {
	assert.deepStrictEqual(['Green', 'Code 35', 'Code 60', 'FCY', 'Red Flag', 'Black', 'White', 'Finish', 'Chequered', 'Cleared', ''].map(F.chipClass),
		['green', 'yellow', 'yellow', 'yellow', 'red', 'black', 'white', 'checkered', 'checkered', 'none', 'none']);
});

/** rw-flags.js as a browser loads it: with a #rw-flags-table tag or without. */
function loadInPage(tagText, noDocument) {
	const warnings = [];
	const bar = { appended: false };
	const body = { appendChild(el) { bar.appended = el; } };
	const document = {
		body,
		getElementById: (id) => (id === 'rw-flags-table' && tagText !== null ? { textContent: tagText } : null),
		createElement: () => ({ setAttribute() {}, className: '' })
	};
	const win = {};
	win.self = win;
	const sandbox = { window: win, self: win, ...(noDocument ? {} : { document }), console: { error: (m) => warnings.push(String(m)), warn: (m) => warnings.push(String(m)) } };
	vm.createContext(sandbox);
	vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/rw-flags.js'), 'utf8'), sandbox);
	return { win, warnings, bar };
}

test('a page with the table gets RWFlags; a page without it gets none, an error and a banner', () => {
	const ok = loadInPage(JSON.stringify(F.table));
	assert.strictEqual(ok.win.RWFlags.kind('Code 60'), 'code60');
	assert.deepStrictEqual(ok.warnings, []);
	const missing = loadInPage(null);
	assert.strictEqual(missing.win.RWFlags, undefined, 'RW.needs then reports it');
	assert.strictEqual(missing.warnings.length, 1);
	assert.match(missing.warnings[0], /^\d{4}-\d\d-\d\dT.*no #rw-flags-table/);
	assert.strictEqual(missing.bar.appended.className, 'rw-flags-missing');
	assert.throws(() => loadInPage('{not json'), 'a malformed table throws');
	const noDoc = loadInPage(null, true);
	assert.deepStrictEqual([noDoc.win.RWFlags, noDoc.warnings.length], [undefined, 1], 'outside a page: the error, no banner, no throw');
});

test('the overlay refuses to guess without the flag table', () => {
	const win = {}; win.window = win;
	const sb = { window: win, URLSearchParams, location: { search: '' }, document: { getElementById: () => ({ textContent: '{}' }) } };
	vm.createContext(sb);
	vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/overlay-common.js'), 'utf8'), sb);
	assert.throws(() => win.RWOverlay.flagState({ flag: { official: 'Green' } }), /rw-flags\.js did not load/);
});

// ── The run sheet's readers, extracted from strategy.js, strategy-panel.js (their pages have no harness) ──

test('the flag receiver is stale once telemetry has been quiet over FLAG_STALE_S, by the millisecond', () => {
	const NOW = Date.parse('2026-12-06T14:01:00.400Z');
	const at = (utc) => ({ last_seen_at: utc });
	assert.strictEqual(Kit.FLAG_STALE_S, 60);
	assert.deepStrictEqual([Kit.flagsFresh(at('2026-12-06 14:00:00.400'), NOW), Kit.flagsStale(at('2026-12-06 14:00:00.400'), NOW)], [true, false], 'exactly 60 s');
	assert.deepStrictEqual([Kit.flagsFresh(at('2026-12-06 14:00:00'), NOW), Kit.flagsStale(at('2026-12-06 14:00:00'), NOW)], [false, true], '60.4 s is over the minute');
	assert.strictEqual(Kit.flagsStale(at('2026-12-06 14:00:00Z'), NOW), true, 'a time that carries its zone reads the same');
	assert.strictEqual(Kit.flagsStale(at('2026-12-06T09:00:30-05:00'), NOW), false, '30.4 s, written in another zone');
	assert.deepStrictEqual([Kit.flagsFresh({}, NOW), Kit.flagsStale({}, NOW), Kit.flagsFresh(null, NOW)], [false, false, false], 'never seen: neither');
});

test('the live flag letter: Race Monitor while live and fresh, else the receiver while fresh; Code 35 over a green', () => {
	const NOW = Date.parse('2026-12-06T14:00:00Z');
	const seenAgo = (s) => ({ last_seen_at: new Date(NOW - s * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, '') });
	const L = (o) => {
		const t = o.ageS === undefined ? seenAgo(5) : (o.ageS === null ? {} : seenAgo(o.ageS));
		return S.liveFlagLetter(Object.assign({ official: null, track: null, trackFresh: Kit.flagsFresh(t, NOW) }, o));
	};
	const live = (flag, extra) => Object.assign({ live: true, stale: false, flag }, extra);
	assert.strictEqual(L({ official: live('Green') }), 'G');
	assert.strictEqual(L({ official: live('Green'), track: 'purple' }), 'Y', 'Code 35 is the receiver\'s purple');
	assert.strictEqual(L({ official: live('Green'), track: 'yellow' }), 'G', 'a yellow track flag does not beat a fresh official green');
	assert.strictEqual(L({ official: live('Green', { stale: true }), track: 'yellow' }), 'Y', 'a stale official flag is ignored');
	assert.strictEqual(L({ official: { live: false, stale: false, flag: 'Green' }, track: 'yellow' }), 'Y', 'official timing not live is ignored');
	assert.strictEqual(L({ track: 'red' }), 'R');
	assert.strictEqual(L({ track: 'red', ageS: 61 }), null, 'a receiver quiet for over a minute is ignored');
	assert.strictEqual(L({ track: 'red', ageS: 60 }), 'R', 'exactly at the limit still counts');
	assert.strictEqual(L({ track: 'red', ageS: null }), null, 'no telemetry time: ignored');
	assert.strictEqual(L({ official: live('White'), track: 'yellow' }), 'Y');
	assert.strictEqual(L({}), null);
});

test('the flag banner: a track flag other than green while it lasts; green only just after a caution ends', () => {
	const t = (flags, extra) => Object.assign({ flags, incidents: [], car: '979' }, extra);
	const track = (level) => ({ level, label: level, start_ms: 1000 });
	assert.deepStrictEqual(S.flagBannerItems(t({ track: track('yellow') }), 5000, 30000).map((i) => i.kind + ':' + i.level), ['track:yellow']);
	assert.deepStrictEqual(S.flagBannerItems(t({ track: track('red') }), 5000, 30000).map((i) => i.level), ['red']);
	assert.deepStrictEqual(S.flagBannerItems(t({ track: track('none') }), 5000, 30000), [], 'an unknown level is no banner');
	assert.deepStrictEqual(S.flagBannerItems(t({ track: track('green') }), 5000, 30000), [], 'green with no caution just ended shows nothing');
	const ended = t({ track: track('green') }, { incidents: [{ scope: 'track', end_ms: 1000 }] });
	assert.deepStrictEqual(S.flagBannerItems(ended, 5000, 30000).map((i) => i.label), ['Green']);
	const other = t({ track: track('green') }, { incidents: [{ scope: 'local', end_ms: 1000 }, { scope: 'track', end_ms: 999 }] });
	assert.deepStrictEqual(S.flagBannerItems(other, 5000, 30000), [], 'only the track caution that ended with this green counts');
	assert.deepStrictEqual(S.flagBannerItems(ended, 31000, 30000), [], 'green is shown for 30 s only');
	assert.deepStrictEqual(S.flagBannerItems(ended, 30999, 30000).length, 1);
	assert.deepStrictEqual(S.flagBannerItems(null, 5000, 30000), []);
	const car = S.flagBannerItems(t({ car: { level: 'black', label: 'Black', start_ms: 1, state: 'black' } }), 5000, 30000);
	assert.deepStrictEqual(car.map((i) => i.label), ['Black · 979']);
	assert.deepStrictEqual(S.flagBannerItems(t({ car: { level: 'info', label: 'x', start_ms: 1 } }), 5000, 30000), []);
	const st = S.flagBannerItems(t({ local: { level: 'yellow', label: 'Yellow', start_ms: 1 } }), 5000, 30000);
	assert.deepStrictEqual(st.map((i) => i.label), ['Yellow · flag station']);
	assert.deepStrictEqual(S.flagBannerItems(t({ local: { level: 'green', label: 'Green', start_ms: 1 } }), 5000, 30000), [], 'a green flag station is no banner');
	assert.deepStrictEqual(S.flagBannerItems(t({ device: { level: 'warn', label: 'No signal', start_ms: 1 } }), 5000, 30000).map((i) => i.kind), ['device']);
});

test('what Race Monitor has shown: the end of its clock, and when the flag first turned checkered', () => {
	const live = (flag, extra) => Object.assign({ live: true, stale: false, flag }, extra);
	assert.strictEqual(S.raceEndSeen({ session: 'a', endMs: 1, checkeredAtMs: 2 }, { live: false }, 'a', 1000, 100), null, 'not live: forgotten');
	assert.strictEqual(S.raceEndSeen(null, null, 'a', null, 100), null);
	const first = S.raceEndSeen(null, live('Green'), 'a', 5000, 100);
	assert.deepStrictEqual(first, { session: 'a', endMs: 5100, checkeredAtMs: null });
	const chk = S.raceEndSeen(first, live('Checkered'), 'a', 4000, 200);
	assert.deepStrictEqual(chk, { session: 'a', endMs: 4200, checkeredAtMs: 200 });
	assert.strictEqual(S.raceEndSeen(chk, live('Finish'), 'a', 3000, 300).checkeredAtMs, 200, 'the first sight of the finish is kept');
	assert.strictEqual(S.raceEndSeen(chk, live('Green'), 'a', 3000, 300).checkeredAtMs, null, 'back to green: not finished');
	assert.strictEqual(S.raceEndSeen(chk, live('Green', { stale: true }), 'a', 3000, 300).checkeredAtMs, 200, 'a stale line changes nothing');
	assert.deepStrictEqual(S.raceEndSeen(chk, live('Green'), 'b', 0, 300), { session: 'b', endMs: null, checkeredAtMs: null }, 'a new session starts afresh');
});

test('the rival clock: Race Monitor\'s time to go, else the sheet\'s unless the race is finished', () => {
	assert.deepStrictEqual(S.raceClockSource(900, 'Green', 1200), { togo: 900, clock: 'Race Monitor' });
	assert.deepStrictEqual(S.raceClockSource(0, 'Green', 1200), { togo: 1200, clock: 'run sheet' });
	assert.deepStrictEqual(S.raceClockSource(null, 'Green', 1200), { togo: 1200, clock: 'run sheet' });
	assert.deepStrictEqual(S.raceClockSource(0, 'Checkered', 1200), { togo: 0, clock: 'Race Monitor' });
	assert.deepStrictEqual(S.raceClockSource(0, 'Green', 0), { togo: 0, clock: 'Race Monitor' });
});

test('whether a flag concerns our car: a meatball only when it names our number', () => {
	V.forCar.forEach((v) => assert.strictEqual(F.forCar(v.name, v.carNo), v.shown, JSON.stringify(v)));
	assert.deepStrictEqual([F.forCar('Meatball #979'), F.forCar('Meatball #979', ''), F.forCar('Meatball #979', 979)], [null, null, 'Meatball #979'], 'no number, an empty one, a numeric one');
	assert.strictEqual(F.forCar('Meatball #1.5', '1.5'), 'Meatball #1.5', 'a number is matched literally');
	assert.strictEqual(F.forCar('Meatball #125', '1.5'), null);
});

test('the overlay shows a local flag without blanking the predicted lap, and a meatball only for our car', () => {
	const deb = O.flagState({ flag: { official: 'Debris' } });
	assert.deepStrictEqual([deb.kind, deb.label, deb.loud, deb.local], ['debris', 'DEBRIS', false, true]);
	assert.strictEqual(O.flagState({ flag: { official: 'Meatball #12' }, car: { number: '979' } }).kind, 'none');
	assert.strictEqual(O.flagState({ flag: { official: 'Meatball #979' }, car: { number: '979' } }).kind, 'meatball');
	assert.strictEqual(O.flagState({ flag: { official: 'Meatball #979' } }).kind, 'none', 'no car number in the payload: nothing');
});

test('look C\'s HUD word: the short form for a loud flag, the full label otherwise', () => {
	const hud = (official) => O.flagState({ flag: { official } }).hud;
	assert.deepStrictEqual(['Yellow', 'Code 60', 'Code 35', 'Red'].map(hud), ['FCY', 'CODE 60', 'CODE 35', 'RED']);
	assert.deepStrictEqual(['Green', 'White', 'Checkered', 'Debris'].map(hud), ['GREEN', 'WHITE FLAG', 'CHECKERED', 'DEBRIS']);
	assert.strictEqual(hud(null), '');
});

test('the sheet\'s flag chip: text, class, the finish as Checkered, and a meatball only for our car', () => {
	assert.deepStrictEqual(F.chip(' Green ', '979'), { flag: 'Green', text: 'Green', cls: 'green' });
	assert.deepStrictEqual(F.chip('Finish', null), { flag: 'Finish', text: 'Checkered', cls: 'checkered' });
	assert.deepStrictEqual(F.chip('Code 60', null), { flag: 'Code 60', text: 'Code 60', cls: 'yellow' });
	assert.strictEqual(F.chip('Meatball #12', '979'), null);
	assert.deepStrictEqual(F.chip('Meatball #979', '979'), { flag: 'Meatball #979', text: 'Meatball #979', cls: 'meatball' });
	assert.strictEqual(F.chip('', '979'), null);
	assert.strictEqual(F.chip(null, '979'), null);
	assert.deepStrictEqual(F.chip('Cleared', '979'), { flag: 'Cleared', text: 'Cleared', cls: 'none' });
});

test('the table is complete: every kind has a label, a short, a level and words', () => {
	assert.deepStrictEqual(Object.keys(F.table.kinds).sort(), F.table.order.slice().sort());
	F.table.order.forEach((k) => {
		const d = F.table.kinds[k];
		assert.ok(d.label && d.short && d.words.length && (d.level || d.local), k);
	});
});

test('the engine\'s checkered test is the table\'s: no checkered flag is a red flag or a caution', () => {
	['Checkered', 'Local Checkered', 'Finish'].forEach((w) => {
		assert.strictEqual(S.liveFlagBand(w), null, w);
		assert.strictEqual(S.isCautionFlagText(w), false, w);
	});
});

console.log(`${passed} passed`);
