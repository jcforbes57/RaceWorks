'use strict';
// Every primary save on the run sheet and the control screen is a .rw-save button (public/js/save-button.js): a submit
// button in their templates, and a button their scripts build whose label starts with "Save". The pages are the long
// sheet (templates/strategy/show.php) and the control screen (screen.php); their scripts are the ones those pages load.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PAGES = ['templates/strategy/show.php', 'templates/strategy/screen.php'];

let passed = 0;
function test(name, fn) {
	try { fn(); passed += 1; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const lineOf = (src, at) => src.slice(0, at).split('\n').length;

/** The templates a page draws: itself, and each partial it names (strategy/...), followed through. */
function templates() {
	const seen = new Set();
	const visit = (rel) => {
		if (seen.has(rel) || !fs.existsSync(path.join(ROOT, rel))) { return; }
		seen.add(rel);
		const src = read(rel);
		for (const m of src.matchAll(/partial\('(strategy\/[a-z_\/-]+)'/g)) { visit('templates/' + m[1] + '.php'); }
		for (const m of src.matchAll(/'strategy\/windows\/' \. \$id/g)) {
			void m;
			fs.readdirSync(path.join(ROOT, 'templates/strategy/windows')).forEach((f) => visit('templates/strategy/windows/' + f));
		}
	};
	PAGES.forEach(visit);
	return [...seen];
}

/** The scripts the pages load from public/js. */
function scripts() {
	const out = new Set();
	PAGES.forEach((p) => { for (const m of read(p).matchAll(/asset\('(js\/[^']+\.js)'\)/g)) { out.add('public/' + m[1]); } });
	// The pages' scripts are listed in templates/strategy/_scripts.php: [file, pages, condition].
	for (const m of read('templates/strategy/_scripts.php').matchAll(/^\t\['([a-z0-9\/-]+)', /gm)) { out.add('public/js/' + m[1] + '.js'); }
	return [...out].filter((f) => fs.existsSync(path.join(ROOT, f)) && !f.includes('/vendor/'));
}

/** Submit buttons without the class: [file:line]. */
function bareSubmits(rel) {
	const src = read(rel);
	const out = [];
	for (const m of src.matchAll(/<button\b[^>]*>/g)) {
		if (/type="submit"/.test(m[0]) && !/class="[^"]*\brw-save\b/.test(m[0])) { out.push(rel + ':' + lineOf(src, m.index)); }
	}
	return out;
}

/** Buttons a script builds whose label starts with "Save", without the class in the same call: [file:line]. */
function bareSaves(rel) {
	const src = read(rel);
	const out = [];
	for (const m of src.matchAll(/\(\s*'button'\s*,\s*([^;\n]*)/g)) {
		if (/^'Save\b/.test(m[1]) && !/\brw-save\b/.test(m[1])) { out.push(rel + ':' + lineOf(src, m.index)); }
		if (/^'[^']*'\s*,\s*'Save\b/.test(m[1]) && !/\brw-save\b/.test(m[1])) { out.push(rel + ':' + lineOf(src, m.index)); }
	}
	return out;
}

test('the pages and their scripts are found', () => {
	const t = templates();
	assert.ok(t.includes('templates/strategy/windows/driver-rates.php') && t.includes('templates/strategy/windows/laps.php'), t.join(', '));
	assert.ok(scripts().includes('public/js/strategy.js') && scripts().includes('public/js/save-button.js'), scripts().join(', '));
});

test('every submit button on the run sheet and the control screen is a .rw-save', () => {
	assert.deepStrictEqual(templates().flatMap(bareSubmits), []);
});

test('every Save button their scripts build is a .rw-save', () => {
	assert.deepStrictEqual(scripts().flatMap(bareSaves), []);
});

test('the lint sees what it looks for', () => {
	const tmp = path.join(ROOT, 'tests/.save-lint-probe.' + process.pid);
	fs.writeFileSync(tmp + '.php', '<form>\n<button type="submit" class="btn">Go</button>\n<button type="submit" class="btn rw-save">Ok</button>\n</form>\n');
	fs.writeFileSync(tmp + '.js', "var a = cell('button', 'Save it', 'btn');\nvar b = el('button', 'btn', 'Save that');\nvar c = cell('button', 'Save x', 'btn rw-save');\nvar d = cell('button', 'Cancel', 'btn');\n");
	try {
		const rel = path.relative(ROOT, tmp);
		assert.deepStrictEqual(bareSubmits(rel + '.php'), [rel + '.php:2']);
		assert.deepStrictEqual(bareSaves(rel + '.js'), [rel + '.js:1', rel + '.js:2']);
	} finally {
		fs.unlinkSync(tmp + '.php');
		fs.unlinkSync(tmp + '.js');
	}
});

console.log(passed + ' passed');
