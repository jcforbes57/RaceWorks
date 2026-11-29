/*
 * checklist.js — one checklist, worked by several people at once.
 *
 * Each item saves on its own: pressing OK / NOT OK / N/A (press again to
 * clear), or changing a value or comment (after a short pause). The server
 * records who and when on every save. Every few seconds the page fetches
 * everyone's checks and redraws any item nobody is typing in here.
 *
 * Fuel is entered in the team's fuel unit or by weight (either fills the
 * other); pressures in the team's pressure unit. They're sent as litres and
 * kPa, which is what the run sheets store.
 */
(function () {
	'use strict';

	var RW = window.RW;
	var boot = JSON.parse(document.getElementById('checklist-boot').textContent);
	var U = boot.units;
	var TI = boot.tires || { positions: ['FL', 'FR', 'RL', 'RR'], sets: [], tires: [] };
	var items = boot.items;
	var root = document.getElementById('checklist-root');
	var progress = document.getElementById('checklist-progress');
	var notes = {};       // item id → "Saved to …" after a linked save
	var timers = {};
	var STATUS = [['ok', 'OK'], ['not_ok', 'NOT OK'], ['na', 'N/A']];

	function el(tag, cls, text) {
		var n = document.createElement(tag);
		if (cls) { n.className = cls; }
		if (text !== undefined && text !== null) { n.textContent = text; }
		return n;
	}
	function num(text) {
		var t = String(text || '').trim().replace(',', '.');
		if (t === '') { return null; }
		var v = Number(t);
		return isFinite(v) ? v : NaN;
	}
	function fuelOut(l) { return l === null || l === undefined ? '' : (l / U.litresPerUnit).toFixed(2); }
	function weightOut(l) { return l === null || l === undefined ? '' : (l * boot.density / U.kgPerUnit).toFixed(2); }
	function pOut(kpa) { return kpa === null || kpa === undefined ? '' : (kpa / U.kpaPerUnit).toFixed(U.pressure === 'bar' ? 3 : U.pressure === 'kPa' ? 1 : 2); }
	function input(value, label, cls) {
		var i = el('input', cls || '');
		i.inputMode = 'decimal';
		i.value = value === null || value === undefined ? '' : value;
		i.disabled = !boot.canCheck;
		if (label) { i.setAttribute('aria-label', label); }
		return i;
	}
	function labelled(text, control) {
		var l = el('label', 'ck-field');
		l.appendChild(el('span', '', text));
		l.appendChild(control);
		return l;
	}
	function setSelect(value) {
		var s = el('select');
		s.disabled = !boot.canCheck;
		var o = el('option', '', '—');
		o.value = '';
		s.appendChild(o);
		TI.sets.forEach(function (st) { var x = el('option', '', st.name); x.value = st.id; s.appendChild(x); });
		s.value = value || '';
		return s;
	}

	// The value controls for an item, by its spec. Returns {node, read()} where
	// read() gives the value to save (or NaN when something isn't a number).
	function valueControls(item, onChange) {
		var spec = item.spec || {};
		var v = item.value || {};
		var box = el('div', 'ck-values');
		var read = function () { return null; };
		var link = spec.link;
		if (link === 'pumpout' || link === 'fuel_next') {
			var l = input(fuelOut(v.l), U.fuel);
			var w = input(weightOut(v.l), U.weight);
			l.addEventListener('input', function () { var x = num(l.value); w.value = x === null || isNaN(x) ? '' : weightOut(x * U.litresPerUnit); onChange(); });
			w.addEventListener('input', function () { var x = num(w.value); l.value = x === null || isNaN(x) ? '' : fuelOut(x * U.kgPerUnit / boot.density); onChange(); });
			box.appendChild(labelled(U.fuel, l));
			box.appendChild(labelled(U.weight, w));
			read = function () { var x = num(l.value); return isNaN(x) ? NaN : (x === null ? null : { l: x * U.litresPerUnit }); };
		} else if (link === 'tires_next' || link === 'pitlane' || link === 'pressures_next') {
			var sel = null;
			var ps = {};
			if (link !== 'pressures_next') {
				sel = setSelect(v.set_id);
				sel.addEventListener('change', onChange);
				box.appendChild(labelled('Set', sel));
			}
			if (link !== 'tires_next') {
				TI.positions.forEach(function (pos) {
					ps[pos] = input(pOut(v.kpa && v.kpa[pos]), pos + ' ' + U.pressure);
					ps[pos].addEventListener('input', onChange);
					box.appendChild(labelled(pos + ' ' + U.pressure, ps[pos]));
				});
			}
			read = function () {
				var out = {};
				if (sel && sel.value) { out.set_id = sel.value; }
				var bad = false;
				Object.keys(ps).forEach(function (pos) {
					var x = num(ps[pos].value);
					if (isNaN(x)) { bad = true; } else if (x !== null) { (out.kpa = out.kpa || {})[pos] = x * U.kpaPerUnit; }
				});
				return bad ? NaN : (Object.keys(out).length ? out : null);
			};
		} else if (spec.fields && spec.fields.length) {
			var fs = {};
			spec.fields.forEach(function (name) {
				fs[name] = input(v.f && v.f[name], name + ' ' + (spec.input || ''));
				fs[name].addEventListener('input', onChange);
				box.appendChild(labelled(name, fs[name]));
			});
			if (spec.input) { box.appendChild(el('span', 'ck-unit', spec.input)); }
			read = function () {
				var f = {};
				var bad = false;
				Object.keys(fs).forEach(function (name) { var x = num(fs[name].value); if (isNaN(x)) { bad = true; } else if (x !== null) { f[name] = x; } });
				return bad ? NaN : (Object.keys(f).length ? { f: f } : null);
			};
		} else if (spec.input) {
			var isFuel = spec.input === 'L';
			var one = input(isFuel ? fuelOut(v.n) : v.n, item.label);
			one.addEventListener('input', onChange);
			box.appendChild(labelled(isFuel ? U.fuel : spec.input, one));
			read = function () { var x = num(one.value); return isNaN(x) ? NaN : (x === null ? null : { n: isFuel ? x * U.litresPerUnit : x }); };
		} else if (spec.text) {
			var ta = el('textarea');
			ta.rows = 3;
			ta.value = v.t || '';
			ta.disabled = !boot.canCheck;
			ta.addEventListener('input', onChange);
			box.appendChild(ta);
			read = function () { return ta.value.trim() ? { t: ta.value } : null; };
		} else if (spec.choice && spec.choice.length) {
			var group = el('div', 'ck-choice');
			var chosen = v.c || null;
			spec.choice.forEach(function (c) {
				var b = el('button', 'btn btn-small', c);
				b.type = 'button';
				b.disabled = !boot.canCheck;
				b.setAttribute('aria-pressed', chosen === c ? 'true' : 'false');
				b.addEventListener('click', function () {
					chosen = chosen === c ? null : c;
					group.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', x.textContent === chosen ? 'true' : 'false'); });
					onChange(true);
				});
				group.appendChild(b);
			});
			box.appendChild(group);
			read = function () { return chosen ? { c: chosen } : null; };
		}
		return { node: box.childElementCount ? box : null, read: read };
	}

	function renderItem(item) {
		var wrap = el('div', 'ck-item' + (item.status ? ' is-' + item.status : ''));
		wrap.dataset.id = item.id;
		var main = el('div', 'ck-main');
		main.appendChild(el('div', 'ck-label', item.label));
		if (item.spec && item.spec.note) { main.appendChild(el('div', 'ck-note', item.spec.note)); }
		var controls = valueControls(item, function (now) { schedule(item, wrap, controls, now); });
		if (controls.node) { main.appendChild(controls.node); }
		wrap.appendChild(main);

		var buttons = el('div', 'ck-buttons');
		STATUS.forEach(function (s) {
			var b = el('button', 'ck-btn ck-' + s[0], s[1]);
			b.type = 'button';
			b.disabled = !boot.canCheck;
			b.setAttribute('aria-pressed', item.status === s[0] ? 'true' : 'false');
			b.addEventListener('click', function () {
				save(item, wrap, controls, item.status === s[0] ? null : s[0]);
			});
			buttons.appendChild(b);
		});
		wrap.appendChild(buttons);

		var meta = el('div', 'ck-meta');
		if (item.by) {
			var word = { ok: 'OK', not_ok: 'NOT OK', na: 'N/A' }[item.status] || 'Updated';
			meta.appendChild(el('span', 'ck-who', word + ' · ' + item.by + ' · ' + item.at));
		}
		var comment = input(item.comment || '', 'Comment', 'ck-comment');
		comment.inputMode = 'text';
		comment.placeholder = item.status === 'not_ok' ? 'What\'s wrong?' : 'Comment';
		comment.addEventListener('input', function () { schedule(item, wrap, controls); });
		wrap._comment = comment;
		meta.appendChild(comment);
		var job = jobControl(item);
		if (job) { meta.appendChild(job); }
		if (notes[item.id]) { meta.appendChild(el('span', 'ck-linked', notes[item.id])); }
		wrap.appendChild(meta);
		return wrap;
	}

	// NOT OK items can become a job on the event's "checklist issues" list.
	function jobControl(item) {
		if (item.status !== 'not_ok' || !boot.canCheck) { return null; }
		if (item.job_id) { return el('span', 'ck-job', 'Job made'); }
		var jb = el('button', 'btn btn-small ck-job-btn', 'Make a job');
		jb.type = 'button';
		jb.addEventListener('click', function () {
			jb.disabled = true;
			RW.postJSON('/checklists/' + boot.id + '/items/' + item.id + '/job', {})
				.then(function () {
					item.job_id = true;
					jb.replaceWith(el('span', 'ck-job', 'Job made'));
					refresh();
				})
				.catch(function () { jb.disabled = false; });
		});
		return jb;
	}

	// Values and comments save a moment after typing stops; choices at once.
	function schedule(item, wrap, controls, now) {
		clearTimeout(timers[item.id]);
		timers[item.id] = setTimeout(function () { save(item, wrap, controls, item.status); }, now ? 0 : 900);
	}

	function save(item, wrap, controls, status) {
		clearTimeout(timers[item.id]);
		var value = controls.read();
		if (typeof value === 'number' && isNaN(value)) {
			wrap.classList.add('has-error');
			return;
		}
		wrap.classList.remove('has-error');
		wrap.classList.add('saving');
		RW.postJSON('/checklists/' + boot.id + '/items/' + item.id, { status: status, value: value, comment: wrap._comment.value })
			.then(function (res) {
				if (res.linked) { notes[item.id] = res.linked; }
				replaceItem(res.item, true);
			})
			.catch(function () {
				wrap.classList.remove('saving');
				wrap.classList.add('has-error');
			});
	}

	// Redraw an item with fresh data from the server. While someone is typing
	// in it, never redraw (that would wipe what they typed since the save):
	// after our own save, just update its status and who/when; after a poll,
	// leave it for the next poll.
	function replaceItem(fresh, ownSave) {
		var old = root.querySelector('.ck-item[data-id="' + fresh.id + '"]');
		if (!old) { return; }
		var a = document.activeElement;
		var typing = old.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
		if (typing && !ownSave) { return; }
		for (var i = 0; i < items.length; i++) {
			if (items[i].id === fresh.id) { items[i] = fresh; }
		}
		if (typing) {
			old.classList.remove('saving', 'is-ok', 'is-not_ok', 'is-na');
			if (fresh.status) { old.classList.add('is-' + fresh.status); }
			old.querySelectorAll('.ck-btn').forEach(function (b) {
				b.setAttribute('aria-pressed', b.classList.contains('ck-' + fresh.status) ? 'true' : 'false');
			});
			var who = old.querySelector('.ck-who');
			var word = { ok: 'OK', not_ok: 'NOT OK', na: 'N/A' }[fresh.status] || 'Updated';
			if (!who) { who = el('span', 'ck-who'); old.querySelector('.ck-meta').insertBefore(who, old.querySelector('.ck-meta').firstChild); }
			who.textContent = word + ' · ' + fresh.by + ' · ' + fresh.at;
			var meta = old.querySelector('.ck-meta');
			var oldJob = meta.querySelector('.ck-job, .ck-job-btn');
			var newJob = jobControl(fresh);
			if (oldJob && !newJob) { oldJob.remove(); }
			if (!oldJob && newJob) { meta.insertBefore(newJob, old.querySelector('.ck-comment').nextSibling); }
		} else {
			old.parentNode.replaceChild(renderItem(fresh), old);
		}
		renderProgress();
	}

	function renderProgress() {
		var done = items.filter(function (i) { return i.status; }).length;
		var bad = items.filter(function (i) { return i.status === 'not_ok'; }).length;
		progress.textContent = '';
		var bar = el('div', 'ck-bar');
		var fill = el('div', 'ck-bar-fill');
		fill.style.width = (items.length ? done / items.length * 100 : 0) + '%';
		bar.appendChild(fill);
		progress.appendChild(bar);
		progress.appendChild(el('span', '', done + ' of ' + items.length + ' done' + (bad ? ' · ' + bad + ' not OK' : '')));
	}

	function renderAll() {
		root.textContent = '';
		var section = null;
		var group = null;
		items.forEach(function (item) {
			if (!group || item.section !== section) {
				section = item.section;
				group = el('section', 'ck-section');
				if (section) { group.appendChild(el('h2', '', section)); }
				root.appendChild(group);
			}
			group.appendChild(renderItem(item));
		});
		renderProgress();
	}

	function refresh() {
		RW.getJSON('/checklists/' + boot.id + '/state').then(function (res) {
			res.items.forEach(function (fresh) {
				var mine = items.filter(function (i) { return i.id === fresh.id; })[0];
				if (!mine || JSON.stringify(mine) !== JSON.stringify(fresh)) { replaceItem(fresh, false); }
			});
		}).catch(function () { /* offline: try again next time */ });
	}

	renderAll();
	setInterval(refresh, 6000);
})();
