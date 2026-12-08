// field-timing.js stops its Red Mist feed when Red Mist is no longer wanted. Stopping reports the new
// status to the page, which decides again: that must not re-enter the stop. Run: node tests/field-timing-stop.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');

const src = fs.readFileSync(__dirname + '/../public/js/field-timing.js', 'utf8');

function stubEl() {
	const e = { textContent: '', className: '', hidden: false, style: {}, children: [], attrs: {}, title: '' };
	e.setAttribute = (k, v) => { e.attrs[k] = v; };
	e.appendChild = (c) => { e.children.push(c); return c; };
	e.addEventListener = () => {};
	e.querySelector = () => stubEl();
	e.getAttribute = (k) => e.attrs[k] || '';
	return e;
}

/** The page: field-timing.js run against stubs, with a Feed that reports its status when stopped (as redmist.js's does). */
function page(wanted) {
	const feeds = [];
	const boot = { on: true, redmist: 540, ours: ['979'] };
	class Feed {
		constructor(opts) { this.opts = opts; this.status = { state: 'stopped', text: '' }; this.lastData = 0; this.session = { cars: {}, byNumber: () => null }; this.stops = 0; feeds.push(this); }
		start() { this.status = { state: 'live', text: 'Red Mist' }; }
		stop() { this.stops++; this.status = { state: 'stopped', text: '' }; this.opts.onStatus(this.status); }
		setProbe() {}
	}
	const bootEl = stubEl();
	bootEl.textContent = JSON.stringify(boot);
	const document = {
		getElementById: (id) => (id === 'field-timing-boot' ? bootEl : id === 'light-timing' || id === 'rm-flag' ? null : stubEl()),
		createElement: () => stubEl(), addEventListener: () => {}, dispatchEvent: () => true,
	};
	const timers = [];
	const window = {
		RMonitor: { Session: function () { this.cars = {}; this.byNumber = () => null; } },
		RedMist: { Feed, loadEvents: () => new Promise(() => {}), findEvent: () => null },
		TimingSource: { step: () => ({ source: wanted() ? 'redmist' : null, wantRedMist: wanted(), wantRaceMonitor: false, probe: false, reason: '' }) },
		addEventListener: () => {}, CustomEvent: function () {}, fetch: () => new Promise(() => {}), RW: { needs: () => true }, RWDom: { el: () => stubEl() }, RWTime: {}, RWFlags: {},
	};
	window.fetch.bind = () => window.fetch;
	new Function('window', 'document', 'setInterval', 'fetch', 'CustomEvent', src)(window, document, (fn) => { timers.push(fn); return timers.length; }, window.fetch, window.CustomEvent);
	return { feeds };
}

let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}

test('Red Mist no longer wanted: the feed is stopped once, and deciding again from its status does not stop it again', () => {
	let wanted = true;
	const p = page(() => wanted);
	assert.strictEqual(p.feeds.length, 1, 'the feed starts while wanted');
	wanted = false;
	p.feeds[0].opts.onStatus(p.feeds[0].status);
	assert.strictEqual(p.feeds[0].stops, 1);
});

console.log('field-timing-stop: ' + passed + ' passed');
