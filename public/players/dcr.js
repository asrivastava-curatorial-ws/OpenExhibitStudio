// Plays one Shockwave (Director) movie with dirplayer-rs, scaled to fit the window. Used by
// OpenExhibit's Shockwave layers: ?src=<file url>&w=<stage width>&h=<stage height>&bg=#rrggbb
// The page answers { oex: 'player', cmd: 'restart' } messages.
(function () {
  'use strict';
  var q = new URLSearchParams(location.search);
  var src = q.get('src') || '';
  var w = Math.max(16, Number(q.get('w')) || 640);
  var h = Math.max(16, Number(q.get('h')) || 480);
  var stage = document.getElementById('stage');
  var msg = document.getElementById('msg');
  if (q.get('bg')) document.body.style.background = q.get('bg');
  function report(kind, text) {
    try { parent.postMessage({ oex: 'player-status', kind: kind, text: text || '' }, '*'); } catch (e) { /* no parent */ }
  }
  if (!src) { msg.textContent = 'No Shockwave file chosen'; msg.style.display = 'grid'; return; }
  var embed = document.createElement('embed');
  embed.setAttribute('src', src);
  embed.setAttribute('type', 'application/x-director');
  embed.setAttribute('width', String(w));
  embed.setAttribute('height', String(h));
  stage.appendChild(embed);
  // The movie's own size, once the player has made its element.
  function size() {
    var el = stage.firstElementChild;
    var r = el ? el.getBoundingClientRect() : null;
    var cw = r && r.width ? r.width / (currentScale || 1) : w, ch = r && r.height ? r.height / (currentScale || 1) : h;
    return [cw, ch];
  }
  var currentScale = 1;
  function fit() {
    var s = size();
    currentScale = Math.min(innerWidth / s[0], innerHeight / s[1]);
    stage.style.transform = 'translate(' + (innerWidth - s[0] * currentScale) / 2 + 'px,' + (innerHeight - s[1] * currentScale) / 2 + 'px) scale(' + currentScale + ')';
  }
  addEventListener('resize', fit);
  new MutationObserver(fit).observe(stage, { childList: true, subtree: true });
  fit();
  var script = document.createElement('script');
  script.src = '/vendor/dirplayer/dirplayer-polyfill.js';
  script.onload = function () { report('ready'); setTimeout(fit, 500); };
  script.onerror = function () { msg.textContent = 'The Shockwave player is missing from this build'; msg.style.display = 'grid'; report('error', 'player missing'); };
  document.body.appendChild(script);
  window.oexCanvas = function () {
    var c = document.querySelector('canvas');
    if (c) return c;
    var hosts = document.querySelectorAll('*');
    for (var i = 0; i < hosts.length; i++) if (hosts[i].shadowRoot) { c = hosts[i].shadowRoot.querySelector('canvas'); if (c) return c; }
    return null;
  };
  window.addEventListener('message', function (e) {
    var m = e.data || {};
    if (m.oex === 'player' && m.cmd === 'restart') location.reload();
  });
})();
