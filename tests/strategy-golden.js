// Golden outputs of the strategy engine (public/js/strategy-engine.js), for a change that must not change a number
// (moving its functions between files). It runs the engine over real sheets and writes every result as JSON; a run
// on the changed tree, compared with a run on the base tree, must be byte for byte the same.
//
//   node tests/strategy-golden.js <out.json> <boot.json>... [--baseline <earlier out.json>]
//
// A boot.json is a run sheet's boot block (the page's <script id="strategy-boot">): its plan and laps are the input.
// The output holds:
//   api     every RWStrategy name: a value's JSON, a function's source (so a moved function is the same text)
//   sheets  per boot: compute, forecast and stats; fuelPlan at each lap run; stopTime and sessionState over a grid of
//           flags and clock times after the last lap; and the per-row helpers (stopKind, pitSplit, greenLap, flags)
'use strict';
const fs = require('fs');
const S = require('../public/js/strategy-engine.js');

const args = process.argv.slice(2);
const bi = args.indexOf('--baseline');
const baseline = bi >= 0 ? args.splice(bi, 2)[1] : null;
const [out, ...boots] = args;
if (!out || !boots.length) { console.error('FAIL usage: node tests/strategy-golden.js <out.json> <boot.json>... [--baseline <file>]'); process.exit(1); }

// The value itself where JSON can hold it; what JSON drops (undefined, NaN, Infinity) spelled out.
const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x === undefined ? '<undefined>' : typeof x === 'number' && !isFinite(x) ? String(x) : x)));
const run = (f) => { try { return plain(f()); } catch (e) { return { threw: e.message }; } };

const api = {};
Object.keys(S).sort().forEach((k) => { api[k] = typeof S[k] === 'function' ? S[k].toString() : plain(S[k]); });

function sheet(file) {
	const boot = JSON.parse(fs.readFileSync(file, 'utf8'));
	const plan = boot.plan;
	const laps = boot.laps;
	const res = { file: file.split('/').pop() };
	res.compute = run(() => S.compute(plan, laps));
	const fc = S.forecast(plan, laps);
	res.forecast = run(() => fc);
	res.stats = run(() => S.stats(plan, laps));
	const p = S.normalisePlan(plan);
	const n = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
	// The plan's own fuel inputs, and the same with a stint's measurements filled in (a sheet may have none yet).
	const fuelIn = {
		sessionMs: n(plan.race_length_ms), lapMs: n(plan.target_lap_ms), rate: n(plan.fuel_per_lap_l), reserve: n(plan.reserve_l),
		transit: n(plan.transit_fuel_l), intendedLaps: n(plan.intended_laps), capacity: n(plan.tank_capacity_l),
		installed: n(plan.start_fuel_l), pumpout: n(plan.pumpout_l), dashStart: n(plan.dash_start_l), dashEnd: n(plan.dash_end_l)
	};
	const measured = { intendedLaps: 30, installed: 80, pumpout: 12.5, dashStart: 86, dashEnd: 9 };
	res.fuelPlan = [0, 1, 20, 64, 200].map((lapsRun) => [fuelIn, Object.assign({}, fuelIn, measured)].map((inp) => run(() => S.fuelPlan(Object.assign({ lapsRun }, inp)))));
	const rows = fc.rows;
	const real = rows.filter((r) => !r.predicted);
	const s = fc.summary;
	const last = real.length ? real[real.length - 1] : null;
	const lastMs = last ? last.elapsedMs : 0;
	const after = [0, 30000, 150000, 600000, 3600000];
	res.stopTime = [];
	res.sessionState = [];
	['', 'G', 'Y', 'R', 'C'].forEach((flag) => after.forEach((dt) => {
		res.stopTime.push(run(() => S.stopTime({
			rows, windows: s.windows || [], lap: s.lap, fuelLeft: s.fuelLeft, reserve: p.reserve, burnRate: s.burnRate,
			paceMs: s.paceMs, timeLeftMs: s.timeLeftMs, nowMs: lastMs + dt, lastCrossingMs: last ? lastMs : null,
			liveFlag: flag ? { live: true, stale: false, flag } : null,
			cautionRateKnown: p.cautionExplicit !== null, cautionRateL: p.cautionExplicit,
			lapFactor: p.cautionLapFactor, fuelFactor: p.cautionFuelFactor, cautionLaps: p.cautionLaps
		})));
		res.sessionState.push(run(() => S.sessionState({
			flag, checkeredAtMs: flag === 'C' ? lastMs + 1000 : null, lastCrossingMs: last ? lastMs : null, endMs: null,
			timeLeftMs: s.timeLeftMs, nowMs: lastMs + dt, expectedLapMs: s.paceMs, scheduledEndMs: n(plan.race_length_ms),
			minStopMs: plan.min_stop_ms, redStoppedMs: 0, redFlag: flag === 'R', retired: null
		})));
	}));
	res.rows = run(() => rows.map((r) => ({
		stopKind: S.stopKind(r), pitSplit: S.pitSplit(r), greenLap: S.greenLap(r), flagKind: S.flagKind(r.flag), flagBand: S.flagBand(r.flag)
	})));
	res.lapEndsMs = run(() => S.lapEndsMs(rows, s.paceMs));
	res.flagSpans = run(() => S.flagSpans(rows));
	res.driveStretches = run(() => S.driveStretches(rows, s.paceMs));
	return res;
}

const text = JSON.stringify({ api, sheets: boots.map(sheet) }, null, 1) + '\n';
fs.writeFileSync(out, text);
console.log(out + ' ' + text.length + ' bytes');
if (baseline) {
	const want = fs.readFileSync(baseline, 'utf8');
	if (want !== text) {
		const a = want.split('\n'), b = text.split('\n');
		let i = 0;
		while (i < a.length && a[i] === b[i]) { i++; }
		console.error('FAIL line ' + (i + 1) + ' differs from ' + baseline + '\n  baseline: ' + String(a[i]).slice(0, 300) + '\n  now:      ' + String(b[i]).slice(0, 300));
		process.exit(1);
	}
	console.log('ok the same as ' + baseline);
}
