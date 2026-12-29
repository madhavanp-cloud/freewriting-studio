/* The ink circle: one stroke of many bristles, drawn in a single breath and never corrected.
   Enso(canvas, seed, rhythm, { size }).to(p) paints it as far as p, from 0 to 1.
   rhythm is a list of numbers, 0 to 1, for how fast the words came at each point. Fast writing loads the brush;
   a stall leaves it thin and dry. Without a rhythm the stroke is an even one.
   Options: guide draws the hairline path; upto brushes off the end of an unfinished stroke. */
(function () {
  'use strict';
  function rng(seed) { return function () { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }
  function Enso(canvas, seed, rhythm, opts) {
    opts = opts || {};
    var css = opts.size || canvas.clientWidth || 300, dpr = Math.min(2, window.devicePixelRatio || 1), S = css * dpr;
    canvas.width = canvas.height = S;
    var c = canvas.getContext('2d'), r = rng(seed * 7919 + 13), R = S * .385, STEPS = Math.round(Math.max(240, Math.min(1000, css * 1.6)));
    var TURN = Math.PI * 2 * (.955 + r() * .03), N = Math.round(Math.max(30, Math.min(150, css / 4)));
    var from = 1.95 + (r() - .5) * .5, squash = .955 + r() * .05, lean = r() * 6, spiral = -.035 - r() * .06, cx = S / 2, cy = S / 2;
    // paper grain: smooth noise, stretched along the stroke so gaps open as long streaks
    var GW = 97, GH = 31, grid = []; for (var g = 0; g < GW * GH; g++) grid.push(r());
    function noise(x, y) {
      var xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
      function at(a, b) { return grid[((b % GH + GH) % GH) * GW + (a % GW + GW) % GW]; }
      var a = at(xi, yi), b = at(xi + 1, yi), d = at(xi, yi + 1), e = at(xi + 1, yi + 1);
      return (a + (b - a) * fx) * (1 - fy) + (d + (e - d) * fx) * fy;
    }
    var hairs = []; for (var i = 0; i < N; i++) { var u = (i + .5) / N * 2 - 1, k = Math.abs(u); hairs.push({ u: u, k: k, begin: (.004 + r() * .012) * (1 + k * k * 2.2), end: 1 - r() * r() * .13 - k * k * .03, w: .75 + r() * .6, lag: r() * r() * .15 }); }
    // An unfinished stroke that is only being shown ends like a lifted brush
    if (opts.upto && opts.upto < 1) hairs.forEach(function (h) { h.end = Math.min(h.end, opts.upto * (1 - r() * r() * .22)); });
    if (opts.guide) {   // a hairline for the ink to follow
      c.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--hair').trim(); c.lineWidth = dpr;
      c.beginPath(); c.ellipse(cx, cy, R * (1 + spiral / 2), R * (1 + spiral / 2) * squash, 0, 0, 7); c.stroke();
    }
    var at = 0, last = null, drops = css > 120 ? 5 : 0;
    function wet(t) {
      if (!rhythm || !rhythm.length) return .8 + .2 * Math.sin(t * 6.5 + .6);
      var x = t * (rhythm.length - 1), k = Math.floor(x), f = x - k, a = rhythm[k], b = rhythm[Math.min(k + 1, rhythm.length - 1)];
      return a + (b - a) * f * f * (3 - 2 * f);
    }
    this.to = function (p) {
      var goal = Math.round(Math.max(0, Math.min(1, p)) * STEPS), colour = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
      c.strokeStyle = c.fillStyle = colour; c.lineCap = 'round';
      for (; at <= goal; at++) {
        var t = at / STEPS, w = wet(t), a = from + t * TURN;
        var th = R * (.045 + .13 * w) * (.62 + .38 * Math.min(1, t * 16)) * (1 - .34 * t) * (1 + .13 * (noise(t * 7, 3) - .5) * 2);
        if (t > .9) th *= 1 - (t - .9) * 3.4;
        var rad = R * (1 + spiral * t + .014 * Math.sin(a * 2 + lean) + .009 * Math.sin(a * 3 + lean * 2)), ink = 1.16 - .62 * Math.pow(t, 1.5) - .62 * Math.pow(1 - w, 1.6), now = [];
        for (var i = 0; i < N; i++) {
          var h = hairs[i], off = rad + (h.u + .06 * (noise(i * .31, t * 9) - .5)) * th, b = a - h.lag, q = [cx + Math.cos(b) * off, cy + Math.sin(b) * off * squash]; now.push(q);   // each bristle trails a little, so the tip is ragged
          if (!last || t < h.begin || t > h.end) continue;
          var gap = .62 * noise(i * .83, t * 5.5) + .38 * noise(i * .19 + 40, t * 3.2 + 9) + .1 * h.k * h.k;
          if (gap > ink) continue;
          c.lineWidth = Math.max(.55 * dpr, th * 2 / N * h.w * (1.3 + .85 * Math.max(0, Math.min(1, (ink - .72) / .42))));
          c.beginPath(); c.moveTo(last[i][0], last[i][1]); c.lineTo(q[0], q[1]); c.stroke();
        }
        if (drops && at > STEPS * .04 && r() < .014 * w) {   // a fleck or two thrown off a loaded brush
          drops--; var da = a - .05 + r() * .1, dr = rad + (r() < .7 ? 1 : -1) * th * (1.25 + r() * .7);
          c.beginPath(); c.ellipse(cx + Math.cos(da) * dr, cy + Math.sin(da) * dr * squash, S * (.0016 + r() * .003), S * (.001 + r() * .0016), da, 0, 7); c.fill();
        }
        last = now;
      }
    };
  }
  window.Enso = Enso;
})();
