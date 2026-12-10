// Lint: the app's style sheets take colours and stacking order from the design tokens in rw.css's :root.
//   - a token is used as var(--x), never var(--x, fallback): a fallback is a second copy of the value that drifts;
//   - every var(--x) names a property some sheet defines, or one a script or template sets;
//   - z-index is a var(--z-...) token, or a small number for stacking inside one component (under 10);
//   - no colour literal (hex, or an rgb triple) repeats a colour token, except black and white, which are ink.
// The overlay sheets (overlay-*.css) are their own page with their own palette and are not checked.
// Run: node tests/lint/css-tokens.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let passed = 0;
function test(name, fn) {
	try { fn(); passed++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const ROOT = path.join(__dirname, '../..');
const SHEETS = ['rw.css', 'screen.css', 'track-map.css', 'track-sectors.css'];
const INK = ['0,0,0', '255,255,255'];

/** rw.css's :root block: { start, end } offsets. */
function rootBlock(css) {
	const start = css.indexOf(':root {');
	return start < 0 ? null : { start, end: css.indexOf('}', start) };
}

/** The tokens: { name: value } from rw.css's :root. */
function tokens(rwCss) {
	const b = rootBlock(rwCss);
	const out = {};
	if (!b) { return out; }
	for (const m of rwCss.slice(b.start, b.end).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) { out[m[1]] = m[2].replace(/\/\*.*?\*\//g, '').trim(); }
	return out;
}

/** A colour as "r,g,b", or null: #rgb, #rrggbb, rgb(r, g, b), rgba(r, g, b, a). */
function rgbOf(text) {
	let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
	if (m) {
		const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
		return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',');
	}
	m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(text.trim());
	return m ? [m[1], m[2], m[3]].map(Number).join(',') : null;
}

const lineOf = (css, at) => css.slice(0, at).split('\n').length;

/**
 * The problems in one sheet: [ "file:line what" ]. tok: the tokens; defined: every custom property a sheet defines;
 * setElsewhere(name): whether a script or template sets it. skip: { start, end } of a block not to check (the :root).
 */
function problems(file, text, tok, defined, setElsewhere, skip) {
	const out = [];
	// Comments blanked out (newlines kept, so line numbers hold): a colour named in prose is no literal.
	const css = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
	const inSkip = (at) => skip && at >= skip.start && at <= skip.end;
	for (const m of css.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)) {
		if (m[2] && tok[m[1]] !== undefined) { out.push(file + ':' + lineOf(css, m.index) + ' ' + m[1] + ' has a fallback'); }
		if (!defined.has(m[1]) && !setElsewhere(m[1])) { out.push(file + ':' + lineOf(css, m.index) + ' ' + m[1] + ' is defined nowhere'); }
	}
	for (const m of css.matchAll(/z-index\s*:\s*([^;}\n]+)/g)) {
		const v = m[1].trim();
		if (!/^var\(--z-[\w-]+\)$/.test(v) && !(/^-?\d$/.test(v)) && v !== 'auto') { out.push(file + ':' + lineOf(css, m.index) + ' z-index ' + v); }
	}
	const colours = {};
	Object.keys(tok).forEach((k) => { const c = rgbOf(tok[k]); if (c && !INK.includes(c)) { colours[c] = k; } });
	for (const m of css.matchAll(/#[0-9a-fA-F]{3,6}\b|rgba?\([^)]*\)/g)) {
		if (inSkip(m.index)) { continue; }
		const c = rgbOf(m[0]);
		if (c && colours[c]) { out.push(file + ':' + lineOf(css, m.index) + ' ' + m[0] + ' is ' + colours[c]); }
	}
	return out;
}

function readTree(dir) {
	let out = '';
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) { if (e.name !== 'vendor') { out += readTree(p); } } else if (/\.(js|php)$/.test(e.name)) { out += fs.readFileSync(p, 'utf8'); }
	}
	return out;
}

test('the check finds a fallback, an unknown property, a literal z-index and a token colour written out', () => {
	const tok = { '--orange': '#ff6b35', '--bg': '#000', '--z-pop': '1000' };
	const css = '/* #ff6b35 in prose */ .a { color: var(--orange, #f60); z-index: 1000; background: #FF6B35; border-color: rgba(255, 107, 53, 0.3); }\n' +
		'.b { color: var(--orange); z-index: var(--z-pop); background: #000; height: var(--set-by-js, 0px); width: var(--nowhere); z-index: 2; }';
	const found = problems('t.css', css, tok, new Set(Object.keys(tok)), (n) => n === '--set-by-js', null);
	assert.deepStrictEqual(found, ['t.css:1 --orange has a fallback', 't.css:2 --nowhere is defined nowhere', 't.css:1 z-index 1000',
		't.css:1 #FF6B35 is --orange', 't.css:1 rgba(255, 107, 53, 0.3) is --orange']);
});

test('the app\'s sheets take colours and stacking from the tokens', () => {
	const read = (f) => fs.readFileSync(path.join(ROOT, 'public/css', f), 'utf8');
	const rw = read('rw.css');
	const tok = tokens(rw);
	assert.ok(Object.keys(tok).length > 20, 'tokens read');
	const defined = new Set();
	SHEETS.forEach((f) => { for (const m of read(f).matchAll(/(--[\w-]+)\s*:/g)) { defined.add(m[1]); } });
	const code = readTree(path.join(ROOT, 'public/js')) + readTree(path.join(ROOT, 'templates'));
	const setElsewhere = (name) => code.includes(name);
	const all = [];
	SHEETS.forEach((f) => { const css = read(f); all.push(...problems(f, css, tok, defined, setElsewhere, f === 'rw.css' ? rootBlock(css) : null)); });
	assert.deepStrictEqual(all, []);
});

console.log(passed + ' passed');
