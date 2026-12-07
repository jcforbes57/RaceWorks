/*
 * rw.js — small behaviours used across the app. No framework, no build step.
 *
 *   data-confirm="..."   on a <form>: ask before submitting (Delete buttons)
 *   data-autosubmit      on a <select>: submit its form when changed
 *   data-select-all      on an element: select its text when clicked
 *   (every POST form)    links lose their "https://" before sending (stripSchemes)
 *
 * Also exposes window.RW with helpers other scripts use (uuid, postJSON,
 * getJSON). Tested by `node tests/rw.test.js`.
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

	window.RW = { uuid: uuid, url: url, postJSON: postJSON, getJSON: getJSON, meta: meta, TIMEOUT_MS: TIMEOUT_MS };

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
		if (e.target.matches && e.target.matches('select[data-autosubmit]')) {
			e.target.form.submit();
		}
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
