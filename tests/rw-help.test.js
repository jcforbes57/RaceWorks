'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('../public/js/rw-help.js');

let passed = 0;
function test(name, fn) {
	try { fn(); passed += 1; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

test('a block\'s parts keep the lead and the bullets that apply', () => {
	assert.deepStrictEqual(H.parts('Shows X.', ['a', '', null, ' ', 'b']), { lead: 'Shows X.', items: ['a', 'b'] });
	assert.deepStrictEqual(H.parts('Only a lead.'), { lead: 'Only a lead.', items: [] });
});

test('a block\'s subheading is its id in words', () => {
	assert.strictEqual(H.titleOf('driver-choice-help'), 'Driver choice');
	assert.strictEqual(H.titleOf('tires-now-help'), 'Tires now');
	assert.strictEqual(H.titleOf('track-map-key'), 'Track map key');
});

test('the popover grows leftward from a button at the end of a bar, 420 wide at most, under the bar', () => {
	const p = H.place({ left: 1500, right: 1520, bottom: 40 }, { w: 1600, h: 1000 }, true);
	assert.deepStrictEqual(p, { left: 1100, top: 42, width: 420, maxHeight: 950 });
});

test('the popover grows rightward from a button in a heading, and never leaves the screen', () => {
	assert.strictEqual(H.place({ left: 100, right: 120, bottom: 300 }, { w: 1600, h: 1000 }, false).left, 100);
	assert.strictEqual(H.place({ left: 1590, right: 1600, bottom: 300 }, { w: 1600, h: 1000 }, false).left, 1600 - 420 - 8);
	assert.strictEqual(H.place({ left: 5, right: 25, bottom: 40 }, { w: 1600, h: 1000 }, true).left, 8);
});

test('on a narrow screen the popover is as wide as the screen less its margins, and scrolls when the room under the bar is short', () => {
	const p = H.place({ left: 300, right: 320, bottom: 900 }, { w: 360, h: 1000 }, true);
	assert.strictEqual(p.width, 344);
	assert.strictEqual(p.maxHeight, 120);
});

// No ⓘ pill or inline help <details> is left in the app: a window's explanation opens from its "?".
function walk(dir, out) {
	fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
		const p = path.join(dir, d.name);
		if (d.isDirectory()) { if (d.name !== 'vendor') { walk(p, out); } } else if (/\.(php|js|css)$/.test(p)) { out.push(p); }
	});
	return out;
}
test('no inline help block or ⓘ pill remains in the templates, scripts, styles or sources', () => {
	const root = path.join(__dirname, '..');
	const bad = [];
	['templates', 'public/js', 'public/css', 'src'].forEach((d) => walk(path.join(root, d), []).forEach((f) => {
		fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
			if (/details\.help|<details class="help"|ⓘ|data-help-switch/.test(line)) { bad.push(path.relative(root, f) + ':' + (i + 1) + ' ' + line.trim().slice(0, 80)); }
		});
	}));
	assert.deepStrictEqual(bad, []);
});

console.log(passed + ' rw-help tests passed');
