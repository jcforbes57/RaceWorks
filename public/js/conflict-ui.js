/*
 * conflict-ui.js: the panel a window shows when a save of it clashed with
 * someone else's (the decision and the words are conflict-core.js).
 *
 *   RWConflictUI.show(windowId | element, conflict, { format, onMine, onTheirs })
 *   RWConflictUI.save(post, windowId, url, body, { format, done(res), fail(err), theirs(conflict) })
 *
 * save() is how a window saves one record: post it; on a clash show the
 * panel, and "Use mine" posts again (conflict-core's resolve) through the
 * same path, "Keep theirs" calls theirs(conflict) to take the stored value.
 *
 * The panel goes at the top of the window: who changed it and when, each
 * field as theirs and mine, and "Use mine" / "Keep theirs". One panel per
 * record: a newer conflict for the same record replaces it. Either button
 * closes it before calling back. A window that redraws by emptying itself
 * gets the panel back until it is answered.
 */
(function () {
	'use strict';

	function el(doc, tag, cls, txt) {
		var e = doc.createElement(tag);
		if (cls) { e.className = cls; }
		if (txt !== undefined) { e.textContent = txt; }
		return e;
	}

	function rootOf(target) {
		if (target && target.nodeType === 1) { return target; }
		if (window.RWWindows && window.RWWindows.rootOf) { return window.RWWindows.rootOf(target); }
		return document.querySelector('[data-window="' + target + '"]');
	}

	function show(target, c, opts) {
		opts = opts || {};
		// No such window on this page: the panel floats over the page instead.
		var root = rootOf(target);
		var floating = !root;
		if (floating) { root = document.body; }
		var doc = root.ownerDocument;
		var key = (c.record && c.record.type) + ':' + (c.record && c.record.id);
		var old = root.querySelector('.rw-conflict[data-conflict="' + key.replace(/"/g, '') + '"]');
		var t = window.RWConflict.text(c, opts.format);
		var box = el(doc, 'div', 'rw-conflict' + (floating ? ' rw-conflict-float' : ''));
		box.setAttribute('role', 'alert');
		box.setAttribute('data-conflict', key);
		box.appendChild(el(doc, 'p', 'rw-conflict-who', (c.record && c.record.label ? c.record.label + ': ' : '') + t.who + '.'));
		if (t.rows.length) {
			var table = el(doc, 'table', 'rw-conflict-fields');
			var head = el(doc, 'tr');
			['', 'Theirs', 'Mine'].forEach(function (h) { head.appendChild(el(doc, 'th', '', h)); });
			table.appendChild(head);
			t.rows.forEach(function (r) {
				var tr = el(doc, 'tr');
				tr.appendChild(el(doc, 'th', '', r.label));
				tr.appendChild(el(doc, 'td', 'rw-conflict-theirs', r.theirs));
				tr.appendChild(el(doc, 'td', 'rw-conflict-mine', r.mine));
				table.appendChild(tr);
			});
			box.appendChild(table);
		}
		var actions = el(doc, 'div', 'rw-conflict-actions');
		var mine = el(doc, 'button', 'btn btn-small', 'Use mine');
		var theirs = el(doc, 'button', 'btn btn-small', 'Keep theirs');
		mine.type = theirs.type = 'button';
		// Windows redraw by emptying their root: the panel puts itself back until answered.
		var watch = !floating && window.MutationObserver ? new MutationObserver(function () {
			if (!box.parentNode) { place(); }
		}) : null;
		function place() { root.insertBefore(box, root.firstChild && root.firstChild.tagName === 'SUMMARY' ? root.firstChild.nextSibling : root.firstChild); }
		function close() {
			if (watch) { watch.disconnect(); }
			if (box.parentNode) { box.parentNode.removeChild(box); }
		}
		box._rwClose = close;
		mine.addEventListener('click', function () { close(); if (opts.onMine) { opts.onMine(c); } });
		theirs.addEventListener('click', function () { close(); if (opts.onTheirs) { opts.onTheirs(c); } });
		actions.appendChild(mine);
		actions.appendChild(theirs);
		box.appendChild(actions);
		if (old && old._rwClose) { old._rwClose(); }
		place();
		if (watch) { watch.observe(root, { childList: true }); }
		if (root.tagName === 'DETAILS') { root.open = true; }
		return { el: box, close: close };
	}

	/** Close a record's panel (its conflict was settled some other way). */
	function clear(target, type, id) {
		var root = rootOf(target);
		var old = root && root.querySelector('.rw-conflict[data-conflict="' + type + ':' + id + '"]');
		if (old && old._rwClose) { old._rwClose(); }
	}

	/**
	 * A save as a promise, for a save button (save-button.js): resolves with the reply; a clash shows its panel in
	 * target and rejects with { conflict } (RWConflict.heldText words it). opts: { format, theirs(c), retry(send) }.
	 * "Use mine" hands retry a function sending the resolved body (the same way, so a second clash shows again):
	 * the button runs it through its own states (RWSave's run). Without retry it is sent directly.
	 */
	function saving(post, target, url, body, opts) {
		opts = opts || {};
		return window.RWConflict.save(post, url, body, {
			onConflict: function (list, sent) {
				list.forEach(function (c) {
					show(target, c, {
						format: opts.format,
						onMine: function () {
							var again = function () { return saving(post, target, url, window.RWConflict.resolve(c, 'mine', sent), opts); };
							if (opts.retry) { opts.retry(again); } else { again().catch(function () { /* a second clash shows its own panel */ }); }
						},
						onTheirs: function () { if (opts.theirs) { opts.theirs(c); } }
					});
				});
			}
		}).then(function (res) {
			if (res && res.conflict) { throw { conflict: res.conflict }; }
			return res;
		});
	}

	/**
	 * The same for a save with no button of its own: callbacks instead of a promise. opts: { format, done(res),
	 * held(conflicts), theirs(c), fail(err) }.
	 */
	function save(post, target, url, body, opts) {
		opts = opts || {};
		var again = function (send) {
			return send().then(function (res) {
				if (opts.done) { opts.done(res); }
				return res;
			}, function (err) {
				if (err && err.conflict) {
					if (opts.held) { opts.held(err.conflict); }
					return err;
				}
				if (opts.fail) { opts.fail(err); return null; }
				throw err;
			});
		};
		var o = { format: opts.format, theirs: opts.theirs, retry: function (send) { again(send); } };
		return again(function () { return saving(post, target, url, body, o); });
	}

	window.RWConflictUI = { show: show, clear: clear, save: save, saving: saving };
})();
