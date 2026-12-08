/*
 * Shared by the public live page and the stream overlay: fetch the car's JSON on
 * an interval, and put it into the page.
 *
 * A template says where each value goes with attributes, so a look is markup and
 * CSS only:
 *   data-bind="position.overall"   the value at that path in the JSON
 *   data-fmt="lap|gap|clock|mph|int|text"   how to show it (default text)
 *   data-show="flag.code35"        element is hidden unless the value is truthy
 *   data-hide-null="lap.best_ms"   element is hidden while the value is null
 *   data-class-from="flag.official_kind"   value (lowercased) added as class "v-<value>"
 *   data-map                       an <svg> that gets the track outline and the car
 * Missing values show as the element's data-empty text, else an en dash.
 */
(function (root) {
	'use strict';

	function get(obj, path) {
		var v = obj;
		path.split('.').forEach(function (k) { v = v === null || v === undefined ? null : v[k]; });
		return v === undefined ? null : v;
	}

	function pad(n, w) { return ('00' + n).slice(-w); }

	var fmt = {
		text: function (v) { return String(v); },
		int: function (v) { return String(Math.round(v)); },
		mph: function (v) { return String(Math.round(v)); },
		// 146203 -> 2:26.203
		lap: function (v) {
			var m = Math.floor(v / 60000), s = (v % 60000) / 1000;
			return m + ':' + (s < 10 ? '0' : '') + s.toFixed(3);
		},
		// 2300 -> 2.3, 75200 -> 1:15.2
		gap: function (v) {
			var s = v / 1000;
			return s < 60 ? s.toFixed(1) : Math.floor(s / 60) + ':' + pad(Math.floor(s % 60), 2) + '.' + Math.floor((s * 10) % 10);
		},
		// seconds -> 7:53:50
		clock: function (v) {
			v = Math.max(0, Math.round(v));
			return Math.floor(v / 3600) + ':' + pad(Math.floor(v % 3600 / 60), 2) + ':' + pad(v % 60, 2);
		}
	};

	function bind(scope, data) {
		scope.querySelectorAll('[data-bind]').forEach(function (el) {
			var v = get(data, el.getAttribute('data-bind'));
			var f = fmt[el.getAttribute('data-fmt') || 'text'] || fmt.text;
			el.textContent = v === null ? (el.getAttribute('data-empty') || '–') : f(v);
		});
		scope.querySelectorAll('[data-show]').forEach(function (el) { el.hidden = !get(data, el.getAttribute('data-show')); });
		scope.querySelectorAll('[data-hide-null]').forEach(function (el) { el.hidden = get(data, el.getAttribute('data-hide-null')) === null; });
		scope.querySelectorAll('[data-class-from]').forEach(function (el) {
			var v = get(data, el.getAttribute('data-class-from'));
			el.className = el.className.replace(/\bv-\S+/g, '').trim() + (v === null ? '' : ' v-' + String(v).toLowerCase().replace(/[^a-z0-9]+/g, '-'));
		});
		scope.querySelectorAll('svg[data-map]').forEach(function (svg) { drawMap(svg, data.map); });
	}

	// The outline as one path in the svg's own box; the car as a dot on it. The
	// outline is fitted once (it only changes with the track), the dot moves.
	function drawMap(svg, map) {
		var ns = 'http://www.w3.org/2000/svg';
		if (!map || !map.outline || !map.outline.length) {
			svg.setAttribute('data-empty', '1');
			return;
		}
		svg.removeAttribute('data-empty');
		var key = map.track + ':' + map.outline.length;
		if (svg.getAttribute('data-fit-key') !== key) {
			var lat0 = map.outline[0][0], k = Math.cos(lat0 * Math.PI / 180);
			var pts = map.outline.map(function (p) { return [p[1] * k, -p[0]]; });
			var minX = Math.min.apply(null, pts.map(function (p) { return p[0]; })), maxX = Math.max.apply(null, pts.map(function (p) { return p[0]; }));
			var minY = Math.min.apply(null, pts.map(function (p) { return p[1]; })), maxY = Math.max.apply(null, pts.map(function (p) { return p[1]; }));
			var size = 1000, pad = 40, scale = (size - 2 * pad) / Math.max(maxX - minX, maxY - minY, 1e-9);
			var offX = pad + ((size - 2 * pad) - (maxX - minX) * scale) / 2, offY = pad + ((size - 2 * pad) - (maxY - minY) * scale) / 2;
			svg._fit = { k: k, minX: minX, minY: minY, scale: scale, offX: offX, offY: offY };
			svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
			svg.textContent = '';
			var path = document.createElementNS(ns, 'path');
			path.setAttribute('class', 'map-outline');
			path.setAttribute('d', 'M' + pts.map(function (p) { return ((p[0] - minX) * scale + offX).toFixed(1) + ' ' + ((p[1] - minY) * scale + offY).toFixed(1); }).join('L') + 'Z');
			svg.appendChild(path);
			var dot = document.createElementNS(ns, 'circle');
			dot.setAttribute('class', 'map-car');
			dot.setAttribute('r', '22');
			svg.appendChild(dot);
			svg.setAttribute('data-fit-key', key);
		}
		var dotEl = svg.querySelector('.map-car'), fit = svg._fit;
		if (map.car && fit) {
			dotEl.setAttribute('cx', ((map.car.lon * fit.k - fit.minX) * fit.scale + fit.offX).toFixed(1));
			dotEl.setAttribute('cy', ((-map.car.lat - fit.minY) * fit.scale + fit.offY).toFixed(1));
			dotEl.removeAttribute('hidden');
		} else {
			dotEl.setAttribute('hidden', '');
		}
	}

	// Fetch now and every `everyMs`; a failed fetch keeps what is shown and calls onError.
	function poll(url, everyMs, onData, onError) {
		var busy = false;
		function tick() {
			if (busy) { return; }
			busy = true;
			fetch(url, { cache: 'no-store' }).then(function (r) {
				if (!r.ok) { throw new Error('HTTP ' + r.status); }
				return r.json();
			}).then(function (d) { busy = false; onData(d); }).catch(function (e) { busy = false; if (onError) { onError(e); } });
		}
		tick();
		return setInterval(tick, everyMs);
	}

	root.RWLive = { get: get, fmt: fmt, bind: bind, drawMap: drawMap, poll: poll };
})(window);
