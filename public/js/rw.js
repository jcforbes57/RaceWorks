/*
 * rw.js — small behaviours used across the app. No framework, no build step.
 *
 *   data-confirm="..."   on a <form>: ask before submitting (Delete buttons)
 *   data-autosubmit      on a <select> or a checkbox: submit its form when changed
 *   data-select-all      on an element: select its text when clicked
 *   details.user-menu    the top bar's menu: closes on a click outside it or Esc
 *   (every POST form)    links lose their "https://" before sending (stripSchemes)
 *   (every POST form)    sent with fetch, so an action that comes back to the
 *                        same page reloads it in place instead of adding a
 *                        history entry (see "Forms without history" below)
 *   data-rw-native       on a <form>: leave it to the browser
 *   data-rw-stay         on a <form>: wherever it redirects, replace this page
 *
 * Also exposes window.RW with helpers other scripts use (uuid, postJSON, getJSON,
 * send, follow, submit). Tested by `node tests/rw.test.js`.
 */
(function () {
	'use strict';

	function meta(name) {
		var el = document.querySelector('meta[name="' + name + '"]');
		return el ? el.getAttribute('content') : '';
	}

	// UUIDv7: same layout as src/Core/Uuid.php. Lets the browser create ids
	// itself (needed for laps typed while offline).
	function uuid() {
		var bytes = new Uint8Array(16);
		crypto.getRandomValues(bytes);
		var ms = Date.now();
		for (var i = 5; i >= 0; i--) {
			bytes[i] = ms % 256;
			ms = Math.floor(ms / 256);
		}
		bytes[6] = (bytes[6] & 0x0f) | 0x70;
		bytes[8] = (bytes[8] & 0x3f) | 0x80;
		var hex = Array.prototype.map.call(bytes, function (b) {
			return (b < 16 ? '0' : '') + b.toString(16);
		}).join('');
		return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
	}

	function url(path) {
		return (meta('rw-base') || '') + path;
	}

	// A request that has not answered in this long rejects, so a link that
	// stalls (Wi-Fi up, nothing coming back) reads as offline, not as waiting.
	// A caller sending a lot (the lap outbox) may allow longer (opts.timeoutMs).
	var TIMEOUT_MS = 20000;

	/** fetch() and read(res) of its reply, rejecting with err.timeout if both take longer than ms. */
	function fetchTimed(path, init, read, ms) {
		var abort = typeof AbortController === 'function' ? new AbortController() : null;
		if (abort) { init.signal = abort.signal; }
		var timer = null;
		var late = new Promise(function (resolve, reject) {
			timer = setTimeout(function () {
				if (abort) { abort.abort(); }
				var err = new Error('No answer in ' + (ms / 1000) + ' s');
				err.timeout = true;
				reject(err);
			}, ms);
		});
		var done = function () { clearTimeout(timer); };
		return Promise.race([fetch(url(path), init).then(read), late]).then(function (v) { done(); return v; }, function (err) { done(); throw err; });
	}

	// Why a postJSON/getJSON call failed, in words for the person: no
	// connection, an expired page, or what the server said.
	function errorText(err) {
		if (err && err.status && err.data && err.data.error) { return err.data.error + ' Reload the page and try again.'; }
		return window.RWNav.problemFor(err && err.status ? err.status : 0).text;
	}

	// POST JSON with the form token in a header (the server checks it like a
	// hidden form field). Resolves with the parsed reply; rejects on network
	// errors, timeouts and non-2xx replies so callers can retry.
	// opts.timeoutMs: how long to wait for the answer (TIMEOUT_MS when not given).
	function postJSON(path, body, opts) {
		return fetchTimed(path, {
			method: 'POST',
			credentials: 'same-origin',
			headers: {
				'Content-Type': 'application/json',
				'Accept': 'application/json',
				'X-CSRF-Token': meta('csrf-token')
			},
			body: JSON.stringify(body || {})
		}, function (res) {
			return res.json().catch(function () { return {}; }).then(function (data) {
				if (!res.ok) {
					var err = new Error(data.error || ('HTTP ' + res.status));
					err.status = res.status;
					err.data = data;
					throw err;
				}
				return data;
			});
		}, (opts && opts.timeoutMs) || TIMEOUT_MS);
	}

	function getJSON(path) {
		return fetchTimed(path, {
			credentials: 'same-origin',
			headers: { 'Accept': 'application/json' },
			cache: 'no-store'
		}, function (res) {
			if (!res.ok) {
				var err = new Error('HTTP ' + res.status);
				err.status = res.status;
				throw err;
			}
			return res.json();
		}, TIMEOUT_MS);
	}

	// ── Forms without history ───────────────────────────────────────────────
	//
	// Ticking a job used to post, redirect back to the same page, and leave
	// one more copy of the page in the history, so Back walked through the
	// list N times. Here the form goes by fetch with X-RW-Nav: 1; the server
	// answers a redirect with 204 + X-RW-Location (Response::forScript), and
	// public/js/nav-core.js decides: the same page reloads in place (scroll
	// and focus kept), another page is a normal navigation. Without fetch
	// the browser posts as before.

	var RESTORE_KEY = 'rw-nav-restore';

	function busy(form, on) {
		if (on) {
			form.setAttribute('aria-busy', 'true');
		} else {
			form.removeAttribute('aria-busy');
		}
		Array.prototype.forEach.call(form.querySelectorAll('button[type=submit], button:not([type]), input[type=submit]'), function (b) {
			if (on) {
				b.setAttribute('data-rw-was-disabled', b.disabled ? '1' : '');
				b.disabled = true;
			} else if (b.hasAttribute('data-rw-was-disabled')) {
				b.disabled = b.getAttribute('data-rw-was-disabled') === '1';
				b.removeAttribute('data-rw-was-disabled');
			}
		});
	}

	// The form's fields as the browser would send them, including the button
	// that was pressed. A form with no file field goes url-encoded, like a
	// plain browser post.
	function body(form, submitter) {
		var data = new FormData(form);
		// Added by hand: FormData's own submitter argument is missing from
		// browsers this still has to serve (Safari before 16.4 ignores it).
		if (submitter && submitter.name && !submitter.disabled) { data.append(submitter.name, submitter.value); }
		if ((form.getAttribute('enctype') || '').toLowerCase() === 'multipart/form-data') { return data; }
		var params = new URLSearchParams();
		data.forEach(function (value, key) { params.append(key, typeof value === 'string' ? value : value.name); });
		return params;
	}

	/**
	 * Send a POST form the way the submit handler does and say what to do
	 * next, without doing it: resolves {kind, url, status, html} (kinds in
	 * nav-core.js). Rejects when the request never got an answer.
	 */
	function send(form, submitter) {
		// getAttribute: a field named "action" shadows form.action.
		var action = new URL(form.getAttribute('action') || location.href, location.href).href;
		return fetch(action, {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'X-RW-Nav': '1', 'Accept': 'text/html' },
			body: body(form, submitter)
		}).then(function (res) {
			return res.text().then(function (text) {
				var result = window.RWNav.classify(location.href, {
					status: res.status,
					location: res.headers.get('X-RW-Location'),
					redirected: res.redirected,
					url: res.url,
					contentType: res.headers.get('Content-Type'),
					disposition: res.headers.get('Content-Disposition'),
					stay: form.hasAttribute('data-rw-stay'),
					empty: text.trim() === ''
				});
				result.status = res.status;
				result.html = text;
				return result;
			});
		});
	}

	// Something to find the focused control by after the reload: its id, or
	// its form's action plus its name.
	function focusKey() {
		var el = document.activeElement;
		if (!el || el === document.body) { return null; }
		if (el.id) { return { id: el.id }; }
		var form = el.form || (el.closest && el.closest('form'));
		return form ? { action: form.getAttribute('action') || '', name: el.getAttribute('name') || '', tag: el.tagName } : null;
	}

	function findFocus(key) {
		if (key.id) { return document.getElementById(key.id); }
		var forms = document.querySelectorAll('form');
		for (var i = 0; i < forms.length; i++) {
			if ((forms[i].getAttribute('action') || '') !== key.action) { continue; }
			var all = forms[i].querySelectorAll(key.tag || '*');
			for (var j = 0; j < all.length; j++) {
				if ((all[j].getAttribute('name') || '') === key.name) { return all[j]; }
			}
		}
		return null;
	}

	// The element a reload keeps in place on the screen, so rows don't move
	// under a finger when a flash comes or goes above them: the nearest form
	// on screen above the one that was sent (the sent one may itself move:
	// a ticked job goes to the bottom), else the sent one. Found again after
	// the reload by its action and its place among forms with that action.
	// A form that isn't on the page (lists.js's bulk form): the first form
	// on screen.
	function formsWith(action) {
		return Array.prototype.filter.call(document.querySelectorAll('form'), function (f) { return (f.getAttribute('action') || '') === action; });
	}
	function shown(el) {
		while (el && el !== document.body && !el.getClientRects().length) { el = el.parentElement; }
		return el && el !== document.body ? el : null;
	}
	function findAnchor(key) {
		if (key.list !== undefined) { return document.querySelectorAll('[data-list]')[key.list] || null; }
		return shown(formsWith(key.action)[key.n] || null);
	}
	/**
	 * Whether el moves when the page's content does. A form in a closed <details> still has a box in Chrome, and one
	 * in a fixed or sticky bar stays put while the content under it moves: neither shows where the content went.
	 */
	function movesWithContent(el) {
		if (el.closest('details:not([open])')) { return false; }
		for (var n = el; n && n !== document.body; n = n.parentElement) {
			var pos = window.getComputedStyle(n).position;
			if (pos === 'fixed' || pos === 'sticky') { return false; }
		}
		return true;
	}
	/** Something on screen near form and where it is now, to keep it there after the page changes. */
	function anchorOf(form) {
		var sent = form && form.getAttribute && document.body.contains(form) ? shown(form) : null;
		var sentTop = sent ? sent.getBoundingClientRect().top : Infinity;
		var best = null, bestTop = 0;
		Array.prototype.forEach.call(document.querySelectorAll('form[action]'), function (f) {
			if (f === form || !f.getClientRects().length || !movesWithContent(f)) { return; }
			var top = f.getBoundingClientRect().top;
			if (top < 0 || top >= sentTop) { return; }
			if (!best || (sent ? top > bestTop : top < bestTop)) { best = f; bestTop = top; }
		});
		if (!best) {
			if (!sent) { return null; }
			best = form;
			bestTop = sentTop;
		}
		var action = best.getAttribute('action') || '';
		return { key: { action: action, n: Math.max(0, formsWith(action).indexOf(best)) }, top: bestTop };
	}
	/** Scroll so the anchor (anchorOf) sits where it was; without one, to y. */
	function keepAnchor(anchor, y) {
		window.scrollTo(0, y);
		var el = anchor && findAnchor(anchor.key);
		var target = window.RWNav.anchoredScroll(window.scrollY, anchor ? anchor.top : null, el ? el.getBoundingClientRect().top : null);
		if (target !== window.scrollY) { window.scrollTo(0, target); }
	}

	/**
	 * Act on what send() resolved with: the default for every form. focus:
	 * focusKey() from before the send (the pressed button is disabled while
	 * sending, which takes the focus away from it).
	 */
	function follow(result, form, focus) {
		if (result.kind === 'replace') {
			try {
				sessionStorage.setItem(RESTORE_KEY, JSON.stringify({ href: result.url, y: window.scrollY, anchor: anchorOf(form), focus: focus === undefined ? focusKey() : focus, t: Date.now() }));
			} catch (e) { /* private mode: the browser's own reload scroll still applies */ }
			history.replaceState(history.state, '', result.url);
			location.reload();
		} else if (result.kind === 'assign') {
			location.assign(result.url);
		} else if (result.kind === 'document') {
			// Form errors: show the page the server sent, at this address,
			// with no new history entry.
			document.open();
			document.write(result.html);
			document.close();
		} else {
			// An error status, an empty reply, or nothing to show: this page
			// stays, and the banner says why.
			if (form) { busy(form, false); }
			problem(window.RWNav.problemFor(result.status));
		}
	}

	/**
	 * The banner for an action that didn't go through: fixed at the bottom
	 * of the screen, so it shows wherever the page is scrolled. p: {text,
	 * reload} (RWNav.problemFor), or a message.
	 */
	function problem(p) {
		if (typeof p === 'string') { p = { text: p, reload: false }; }
		var old = document.querySelector('.flash-float');
		if (old) { old.remove(); }
		var box = document.createElement('div');
		box.className = 'flash flash-error flash-float';
		box.setAttribute('role', 'alert');
		var text = document.createElement('span');
		text.textContent = p.text;
		box.appendChild(text);
		var button = function (label, fn) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'linkish';
			b.textContent = label;
			b.addEventListener('click', fn);
			box.appendChild(b);
		};
		if (p.reload) { button('Reload', function () { location.reload(); }); }
		button('Dismiss', function () { box.remove(); });
		// Above a bar fixed at the bottom (a list's select bar), not over it.
		var under = document.querySelector('[data-bottom-bar]');
		if (under) { box.style.bottom = (under.offsetHeight + 8) + 'px'; }
		document.body.appendChild(box);
	}

	// On window, so it runs after every other submit handler (data-confirm
	// below, the run sheet's own forms) and leaves alone what they took.
	window.addEventListener('submit', function (e) {
		var form = e.target;
		if (!window.RWNav || !window.fetch || !window.FormData || !window.URLSearchParams || !form.getAttribute) { return; }
		var take = window.RWNav.shouldIntercept({
			method: form.getAttribute('method') || 'get',
			target: form.getAttribute('target') || '',
			native: form.hasAttribute('data-rw-native'),
			defaultPrevented: e.defaultPrevented,
			busy: form.hasAttribute('aria-busy')
		});
		if (!take) {
			if (form.hasAttribute('aria-busy')) { e.preventDefault(); }   // a second tap while sending
			return;
		}
		e.preventDefault();
		submit(form, e.submitter || null);
	});

	/**
	 * Send a form and act on the reply: busy while sending, the no-connection
	 * line on failure. replace(result, focus, anchor): what to do when the
	 * reply is this same page (default: follow(), the in-place reload);
	 * lists.js swaps the list instead. anchor: what to keep in place on the
	 * screen (default anchorOf(form) from before the send).
	 */
	function submit(form, submitter, replace, anchor) {
		var focus = focusKey();
		anchor = anchor || anchorOf(form);
		// send() reads the fields now, before busy() disables the buttons.
		// The form stays busy while the page reloads or changes (follow() frees
		// it when nothing happens), so a second tap can't send it twice.
		var sent = send(form, submitter).then(function (result) {
			if (result.kind === 'replace' && replace) {
				return Promise.resolve(replace(result, focus, anchor)).then(function () { busy(form, false); });
			}
			follow(result, form, focus);
		}, function () {
			busy(form, false);
			problem(window.RWNav.problemFor(0));
		});
		busy(form, true);
		return sent;
	}

	// Back to a page kept in the browser's memory: forms sent from it are
	// not busy any more.
	window.addEventListener('pageshow', function (e) {
		if (!e.persisted) { return; }
		Array.prototype.forEach.call(document.querySelectorAll('form[aria-busy]'), function (f) { busy(f, false); });
	});

	// After an in-place reload: put the scroll and focus back.
	(function restore() {
		var saved = null;
		try {
			saved = JSON.parse(sessionStorage.getItem(RESTORE_KEY) || 'null');
			sessionStorage.removeItem(RESTORE_KEY);
		} catch (e) { return; }
		var state = window.RWNav && window.RWNav.restoreState(saved, Date.now(), location.href);
		if (!state) { return; }
		var apply = function () { keepAnchor(state.anchor, state.scrollY); };
		apply();
		window.addEventListener('load', apply);
		if (state.focus) {
			var el = findFocus(state.focus);
			if (el && el.focus) { el.focus({ preventScroll: true }); }
		}
	})();

	/**
	 * Whether every named global exists. When one is missing, logs one timestamped warning naming it, so a page
	 * script that gives up for want of a dependency says which (the script list is templates/strategy/_scripts.php).
	 */
	var warned = {};
	function needs(script, names) {
		var missing = names.filter(function (n) { return !window[n]; });
		if (missing.length && !warned[script]) {
			warned[script] = true;
			console.warn(new Date().toISOString() + ' ' + script + ' not started: missing ' + missing.join(', '));
		}
		return !missing.length;
	}

	window.RW = { uuid: uuid, needs: needs, url: url, postJSON: postJSON, getJSON: getJSON, meta: meta, send: send, follow: follow,
		submit: submit, problem: problem, focusKey: focusKey, findFocus: findFocus, errorText: errorText,
		anchorOf: anchorOf, keepAnchor: keepAnchor, TIMEOUT_MS: TIMEOUT_MS };

	document.addEventListener('submit', function (e) {
		var form = e.target;
		var message = form.getAttribute && form.getAttribute('data-confirm');
		if (message && !window.confirm(message)) {
			e.preventDefault();
			return;
		}
		stripSchemes(form);
	});

	// The web host's firewall (ModSecurity on HostGator) refuses a form post
	// whose value starts with "http://" or "https://" ("Not Acceptable!"),
	// since attackers use pasted links to make a server fetch their code. So
	// a pasted link goes without its scheme: "www.race-monitor.com/Live/
	// Race/162619". The server puts "https://" back (Form 'url' fields; the
	// Race Monitor field reads the number). Single-line boxes only: notes
	// keep their text as typed.
	function stripSchemes(form) {
		if (!form.elements || (form.method || '').toLowerCase() !== 'post') { return; }
		Array.prototype.forEach.call(form.elements, function (el) {
			if (el.tagName === 'INPUT' && /^(text|url|search)$/.test(el.type) && /^\s*https?:\/\//i.test(el.value)) {
				el.value = el.value.replace(/^\s*https?:\/\//i, '');
			}
		});
	}

	document.addEventListener('change', function (e) {
		if (e.target.matches && e.target.matches('select[data-autosubmit], input[type=checkbox][data-autosubmit]')) {
			// requestSubmit runs the submit handlers (confirm, no-history send);
			// submit() would skip them.
			var form = e.target.form;
			if (form.requestSubmit) { form.requestSubmit(); } else { form.submit(); }
		}
	});

	// The top bar's menu is a <details>, which only closes from its own summary: close it
	// from anywhere else too, and with Esc (focus back on the summary).
	document.addEventListener('click', function (e) {
		document.querySelectorAll('details.user-menu[open]').forEach(function (menu) {
			if (!menu.contains(e.target)) { menu.open = false; }
		});
	});
	document.addEventListener('keydown', function (e) {
		if (e.key !== 'Escape') { return; }
		document.querySelectorAll('details.user-menu[open]').forEach(function (menu) {
			menu.open = false;
			menu.querySelector('summary').focus();
		});
	});

	document.addEventListener('click', function (e) {
		var el = e.target.closest && e.target.closest('[data-select-all]');
		if (el) {
			var range = document.createRange();
			range.selectNodeContents(el);
			var sel = window.getSelection();
			sel.removeAllRanges();
			sel.addRange(range);
		}
	});
})();
