/*
 * save-button.js — the one way a form or window on the run sheet and the control screen saves.
 *
 * Every primary save is a `.rw-save` button at the bottom right of its form (row() lays the row out: status,
 * then secondary actions, then the save). wire() gives it its states:
 *   clean   nothing changed since the last save: disabled
 *   dirty   something in `watch` changed: enabled
 *   saving  disabled, "Saving…" beside it
 *   saved   "Saved" on the button for SAVED_MS, kept across a redraw that builds a new button under the same key
 *   error   enabled again, the reason beside it
 * A plain form post (no save function) shows "Saving…" while the page reloads and "Saved" after it; a server-drawn
 * form's button[data-save-key] is wired on load.
 * The lap form's Add lap and Sentinel's Apply take the class and the place but keep their own enabling: a lap can be
 * added with nothing typed (a telemetry row), and Apply is enabled by Sentinel differing from what is wanted.
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) { module.exports = factory(); } else { root.RWSave = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	var SAVED_MS = 2000;
	/** How long after a plain form post the reloaded page still counts it as just saved. */
	var POSTED_MS = 15000;
	var savedAt = {};

	function stored(key) {
		try { return Number(window.sessionStorage.getItem('rw-saved:' + key)) || 0; } catch (e) { return 0; }
	}
	function store(key, at) {
		try { if (at) { window.sessionStorage.setItem('rw-saved:' + key, String(at)); } else { window.sessionStorage.removeItem('rw-saved:' + key); } } catch (e) { /* private mode: no Saved after the reload */ }
	}

	/**
	 * The row a save sits in: { status, then each of secondary, then save }, right-aligned. status is made when not
	 * given. Returns the row element.
	 */
	function row(doc, save, secondary, status) {
		var r = doc.createElement('div');
		r.className = 'form-actions rw-save-row';
		r.appendChild(status || statusFor(doc));
		(secondary || []).forEach(function (b) { r.appendChild(b); });
		r.appendChild(save);
		return r;
	}
	function statusFor(doc) {
		var s = doc.createElement('span');
		s.className = 'rw-save-status';
		s.setAttribute('role', 'status');
		return s;
	}

	/**
	 * Give btn its states. o: { key (keeps "Saved" across a redraw), watch (an element whose input and change events
	 * make it dirty; none: always enabled), dirty (starts dirty: a draft kept over a redraw), save (() → Promise;
	 * none: the button submits its form), done (result → after a save, once "Saved" is kept for the key: where a
	 * caller redraws), error (err → the words to show), status (the element for "Saving…" and errors; default: the
	 * row's) }. Returns { dirty(), clean() } for a caller whose fields change by script, and run(fn): another save
 * (fn → Promise) through the same states, as a conflict's "Use mine" sends one.
	 */
	function wire(btn, o) {
		o = o || {};
		var doc = btn.ownerDocument;
		btn.classList.add('rw-save');
		var label = btn.getAttribute('data-label') || btn.textContent;
		btn.setAttribute('data-label', label);
		var status = o.status || (btn.parentNode && btn.parentNode.querySelector('.rw-save-status')) || null;
		if (!status) {
			status = statusFor(doc);
			if (btn.parentNode) { btn.parentNode.insertBefore(status, btn); }
		}
		var dirty = !o.watch || !!o.dirty;
		var timer = null;

		function paint(state, text) {
			btn.setAttribute('data-state', state);
			btn.textContent = state === 'saved' ? 'Saved' : label;
			btn.disabled = state === 'saving' || state === 'saved' || (state === 'clean' && !!o.watch);
			if (text !== undefined) {
				status.textContent = text;
				status.classList.toggle('rw-save-error', state === 'error');
			}
		}
		function settle() { paint(dirty ? 'dirty' : 'clean'); }
		function showSaved(left, text) {
			paint('saved', text);
			clearTimeout(timer);
			timer = setTimeout(settle, left);
		}

		if (o.watch) {
			var mark = function () {
				dirty = true;
				if (btn.getAttribute('data-state') !== 'saving') { paint('dirty', btn.getAttribute('data-state') === 'error' ? undefined : ''); }
			};
			o.watch.addEventListener('input', mark);
			o.watch.addEventListener('change', mark);
		}

		var since = o.key ? Date.now() - Math.max(savedAt[o.key] || 0, 0) : Infinity;
		var posted = o.key && !o.save ? Date.now() - stored(o.key) : Infinity;
		if (posted < POSTED_MS) {
			store(o.key, 0);
			// The page the post came back to says whether it went in: an error flash means it did not.
			if (!doc.querySelector('.flash-error')) { since = 0; }
		}
		if (since < SAVED_MS) { showSaved(SAVED_MS - since); } else { settle(); }

		// One save through the button's states: Saving…, then Saved (and done) or the error.
		function run(fn) {
			paint('saving', 'Saving…');
			return Promise.resolve().then(fn).then(function (res) {
				dirty = false;
				if (o.key) { savedAt[o.key] = Date.now(); }
				showSaved(SAVED_MS, '');
				if (o.done) { o.done(res); }
			}, function (err) {
				paint('error', o.error ? o.error(err) : 'Could not save. Check the connection.');
			});
		}

		if (o.save) {
			btn.addEventListener('click', function (e) {
				e.preventDefault();
				if (btn.disabled) { return; }
				run(o.save);
			});
		} else if (btn.form) {
			btn.form.addEventListener('submit', function () {
				if (o.key) { store(o.key, Date.now()); }
				// The browser posts the form after this; disabling the button first would drop it from the post.
				setTimeout(function () { paint('saving', 'Saving…'); }, 0);
			});
		}
		return {
			dirty: function () { dirty = true; settle(); },
			clean: function () { dirty = false; settle(); },
			run: run
		};
	}

	/** A server-drawn form's save (button[data-save-key], a submit button) gets its states once the page is read. */
	function wireForms(doc) {
		Array.prototype.forEach.call(doc.querySelectorAll('button.rw-save[data-save-key]'), function (b) {
			if (b.form && !b.__rwSave) { b.__rwSave = wire(b, { key: b.getAttribute('data-save-key'), watch: b.form }); }
		});
	}
	if (typeof document !== 'undefined') {
		if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', function () { wireForms(document); }); } else { wireForms(document); }
	}

	return { SAVED_MS: SAVED_MS, row: row, wire: wire, wireForms: wireForms };
}));
