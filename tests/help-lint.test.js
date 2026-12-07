'use strict';
// A window explains itself behind a ⓘ (public/js/rw-help.js): no explanatory paragraph over LIMIT characters sits in a
// window's markup or in the text its script builds, unless it is inside a help block. Short status lines
// ("No live timing", "Pit lane: empty") and empty states (class "empty") stay visible and are not counted.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const LIMIT = 120;
const ROOT = path.join(__dirname, '..');
// Paragraphs that are status or the thing to do next rather than an explanation, by element id or class.
const STATUS = /class="[^"]*\b(empty|tm-lane|ft-status)\b|id="timing-status"/;

let passed = 0;
function test(name, fn) {
	try { fn(); passed += 1; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

function walk(dir, ext, out) {
	fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
		const p = path.join(dir, d.name);
		if (d.isDirectory()) { walk(p, ext, out); } else if (p.endsWith(ext)) { out.push(p); }
	});
	return out;
}

/** The paragraphs of a PHP template outside help_begin() … help_end(), as [line, visible text length]. */
function longParagraphs(src) {
	const bare = src.replace(/<\?php\s+help_begin\(\);\s*\?>[\s\S]*?<\?php\s+help_end\([^)]*\);\s*\?>/g, (m) => m.replace(/[^\n]/g, ' '));
	const found = [];
	const re = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
	let m;
	while ((m = re.exec(bare))) {
		if (STATUS.test('<p ' + m[1] + '>')) { continue; }
		const text = m[2].replace(/<\?[\s\S]*?\?>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
		if (text.length > LIMIT) { found.push([bare.slice(0, m.index).split('\n').length, text.length, text.slice(0, 50)]); }
	}
	return found;
}

/** Paragraph elements a script builds with more than LIMIT characters of its own text, outside RWHelp.text/create. */
function longBuilt(src) {
	const found = [];
	const re = /\b(?:el|cell)\(\s*'p'/g;
	let m;
	while ((m = re.exec(src))) {
		let depth = 0, i = m.index + m[0].indexOf('(');
		let end = i;
		for (; end < src.length; end++) {
			const c = src[end];
			if (c === '\'') { end++; while (src[end] !== '\'') { end += src[end] === '\\' ? 2 : 1; } continue; }
			if (c === '(') { depth++; } else if (c === ')') { depth--; if (depth === 0) { break; } }
		}
		const call = src.slice(i, end);
		const lits = (call.match(/'(?:[^'\\]|\\.)*'/g) || []).map((x) => x.slice(1, -1));
		if (lits.some((l) => /^(empty|sp-lead|sp-warn|tm-lane|ft-status)\b/.test(l))) { continue; }
		const len = lits.filter((l) => l.length > 12 || /\s/.test(l)).join('').length;
		if (len > LIMIT) { found.push([src.slice(0, m.index).split('\n').length, len, lits[1] ? lits[1].slice(0, 50) : '']); }
	}
	return found;
}

const templates = walk(path.join(ROOT, 'templates', 'strategy'), '.php', []);
const scripts = ['strategy-panel.js', 'strategy-rivals.js', 'field-timing.js', 'strategy.js', 'track-map.js']
	.map((f) => path.join(ROOT, 'public', 'js', f))
	.concat(walk(path.join(ROOT, 'public', 'js', 'windows'), '.js', []))
	.filter((f) => fs.existsSync(f));

test('no window template has an explanatory paragraph over the limit outside a help block', () => {
	const bad = [];
	templates.forEach((f) => longParagraphs(fs.readFileSync(f, 'utf8')).forEach((p) => bad.push(path.relative(ROOT, f) + ':' + p[0] + ' (' + p[1] + ' chars) ' + p[2])));
	assert.deepStrictEqual(bad, []);
});

test('no window script builds an explanatory paragraph over the limit outside a help block', () => {
	const bad = [];
	scripts.forEach((f) => longBuilt(fs.readFileSync(f, 'utf8')).forEach((p) => bad.push(path.relative(ROOT, f) + ':' + p[0] + ' (' + p[1] + ' chars) ' + p[2])));
	assert.deepStrictEqual(bad, []);
});

test('the lint sees a long paragraph, in markup and in a script, and lets help blocks and empty states through', () => {
	const long = 'x '.repeat(80);
	assert.strictEqual(longParagraphs('<p class="hint">' + long + '</p>').length, 1);
	assert.strictEqual(longParagraphs('<?php help_begin(); ?><p class="hint">' + long + '</p><?php help_end(\'a\'); ?>').length, 0);
	assert.strictEqual(longParagraphs('<p class="empty">' + long + '</p>').length, 0);
	assert.strictEqual(longParagraphs('<p class="hint">Short.</p>').length, 0);
	assert.strictEqual(longBuilt('node.appendChild(el(\'p\', \'hint\', \'' + long + '\'));').length, 1);
	assert.strictEqual(longBuilt('node.appendChild(window.RWHelp.text(\'id\', \'' + long + '\'));').length, 0);
	assert.strictEqual(longBuilt('node.appendChild(el(\'p\', \'empty\', \'' + long + '\'));').length, 0);
	assert.strictEqual(longBuilt('node.appendChild(el(\'p\', \'muted small\', \'No live timing.\'));').length, 0);
});

console.log(passed + ' help lint tests passed');
