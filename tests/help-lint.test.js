'use strict';
// A window explains itself behind a ⓘ (public/js/rw-help.js): no explanatory paragraph over LIMIT characters sits in a
// window's markup or in the text its script builds, unless it is inside a help block. Short status lines
// ("No live timing", "Pit lane: empty") and empty states (class "empty") stay visible and are not counted.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const LIMIT = 120;
// Inside a help block: a paragraph is the one-line lead (or a short note), a bullet one fact.
const HELP_P = 200;
const HELP_LI = 120;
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

/** The text between the parentheses of the call whose "(" is at src[open]. */
function callText(src, open) {
	let depth = 0, end = open;
	for (; end < src.length; end++) {
		const c = src[end];
		if (c === '\'') { end++; while (src[end] !== '\'') { end += src[end] === '\\' ? 2 : 1; } continue; }
		if (c === '(') { depth++; } else if (c === ')') { depth--; if (depth === 0) { break; } }
	}
	return src.slice(open, end);
}
const literalsOf = (call) => (call.match(/'(?:[^'\\]|\\.)*'/g) || []).map((x) => x.slice(1, -1));
const textOf = (html) => html.replace(/<\?[\s\S]*?\?>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/** The help blocks of a PHP template: paragraphs over HELP_P and bullets over HELP_LI, as [line, length, start of text]. */
function longHelpMarkup(src) {
	const found = [];
	const block = /<\?php\s+help_begin\(\);\s*\?>([\s\S]*?)<\?php\s+help_end\(/g;
	let b;
	while ((b = block.exec(src))) {
		const at = b.index + b[0].indexOf(b[1]);
		const re = /<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/g;
		let m;
		while ((m = re.exec(b[1]))) {
			const text = textOf(m[2]);
			if (text.length > (m[1] === 'p' ? HELP_P : HELP_LI)) { found.push([src.slice(0, at + m.index).split('\n').length, text.length, text.slice(0, 50)]); }
		}
	}
	return found;
}

/**
 * The help a script builds, by the text literals of its calls: RWHelp.rich / helpRich (lead, then bullets), RWHelp.text and
 * foot (one paragraph). A literal over its limit is found; bullets built from several literals are each checked on their own.
 */
function longHelpBuilt(src) {
	const found = [];
	const re = /\b(?:RWHelp\.rich|helpRich|RWHelp\.text|helpText|foot|footRich)\(/g;
	let m;
	while ((m = re.exec(src))) {
		const open = m.index + m[0].length - 1;
		if (/function\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index))) { continue; }
		const lits = literalsOf(callText(src, open)).slice(1);   // the first is the block's id
		const rich = /rich|Rich/.test(m[0]);
		lits.forEach((l, i) => {
			const limit = rich && i > 0 ? HELP_LI : HELP_P;
			if (l.length > limit) { found.push([src.slice(0, m.index).split('\n').length, l.length, l.slice(0, 50)]); }
		});
	}
	return found;
}

const templates = walk(path.join(ROOT, 'templates', 'strategy'), '.php', []);
const scripts = ['strategy-panel.js', 'strategy-rivals.js', 'field-timing.js', 'strategy.js', 'track-map.js']
	.map((f) => path.join(ROOT, 'public', 'js', f))
	.concat(walk(path.join(ROOT, 'public', 'js', 'windows'), '.js', []))
	// The run sheet's parts (tests/lint/sheet-parts.test.js), wherever they sit.
	.concat(walk(path.join(ROOT, 'public', 'js'), '.js', []).filter((f) => /RWSheetParts\.[A-Za-z]+ = function/.test(fs.readFileSync(f, 'utf8'))))
	.filter((f, i, all) => fs.existsSync(f) && all.indexOf(f) === i);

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

test('no help block in a template has a paragraph over ' + HELP_P + ' characters or a bullet over ' + HELP_LI, () => {
	const bad = [];
	templates.forEach((f) => longHelpMarkup(fs.readFileSync(f, 'utf8')).forEach((p) => bad.push(path.relative(ROOT, f) + ':' + p[0] + ' (' + p[1] + ' chars) ' + p[2])));
	assert.deepStrictEqual(bad, []);
});

test('no help block a script builds has a paragraph over ' + HELP_P + ' characters or a bullet over ' + HELP_LI, () => {
	const bad = [];
	scripts.forEach((f) => longHelpBuilt(fs.readFileSync(f, 'utf8')).forEach((p) => bad.push(path.relative(ROOT, f) + ':' + p[0] + ' (' + p[1] + ' chars) ' + p[2])));
	assert.deepStrictEqual(bad, []);
});

test('the help limits see a long paragraph or bullet, in markup and in a script', () => {
	const p = 'word '.repeat(45), li = 'word '.repeat(26);
	assert.strictEqual(longHelpMarkup('<?php help_begin(); ?><p class="hint">' + p + '</p><?php help_end(\'a\'); ?>').length, 1);
	assert.strictEqual(longHelpMarkup('<?php help_begin(); ?><p>Short.</p><ul><li>' + li + '</li></ul><?php help_end(\'a\'); ?>').length, 1);
	assert.strictEqual(longHelpMarkup('<?php help_begin(); ?><p>Short.</p><ul><li>Short too.</li></ul><?php help_end(\'a\'); ?>').length, 0);
	assert.strictEqual(longHelpBuilt('RWHelp.rich(\'id\', \'' + p + '\', [\'ok\']);').length, 1);
	assert.strictEqual(longHelpBuilt('RWHelp.rich(\'id\', \'Lead.\', [\'' + li + '\', \'ok\']);').length, 1);
	assert.strictEqual(longHelpBuilt('RWHelp.rich(\'id\', \'Lead.\', [\'one fact\', x ? \'two\' : \'\']);').length, 0);
	assert.strictEqual(longHelpBuilt('foot(body, \'id\', \'' + p + '\');').length, 1);
	assert.strictEqual(longHelpBuilt('RWHelp.text(\'id\', \'' + li + '\');').length, 0);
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
