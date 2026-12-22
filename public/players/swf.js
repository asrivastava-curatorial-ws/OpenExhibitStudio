// Plays one SWF file with Ruffle, full window. Used by OpenExhibit's SWF layers and mixer clips:
// ?src=<file url>&scale=showAll|noBorder|exactFit|noScale&bg=#rrggbb&mode=interactive|picture
// The page answers { oex: 'player', cmd: 'play' | 'pause' | 'restart' | 'volume', value } messages.
(function () {
  'use strict';
  var q = new URLSearchParams(location.search);
  var src = q.get('src') || '';
  var picture = q.get('mode') === 'picture';
  var msg = document.getElementById('msg');
  function report(kind, text) {
    try { parent.postMessage({ oex: 'player-status', kind: kind, text: text || '' }, '*'); } catch (e) { /* no parent */ }
  }
  function show(text) {
    msg.textContent = text;
    msg.style.display = 'grid';
  }
  if (!src) { show('No SWF file chosen'); return; }
  if (!window.RufflePlayer || !window.RufflePlayer.newest) { show('The SWF player is missing from this build'); report('error', 'player missing'); return; }
  var player = window.RufflePlayer.newest().createPlayer();
  document.getElementById('stage').appendChild(player);
  var config = {
    url: src,
    autoplay: 'on',
    unmuteOverlay: 'hidden',
    splashScreen: false,
    contextMenu: 'off',
    letterbox: 'on',
    scale: q.get('scale') || 'showAll',
    quality: q.get('quality') || 'high',
    // Kiosks: a movie must not open web pages or reach the internet.
    openUrlMode: 'deny',
    allowNetworking: 'internal',
    allowFullscreen: false,
    warnOnUnsupportedContent: false,
    showSwfDownload: false,
    logLevel: 'error',
    publicPath: '/vendor/ruffle/',
  };
  if (q.get('bg')) config.backgroundColor = q.get('bg');
  if (q.get('transparent') === '1') config.wmode = 'transparent';
  // Pictures for the mixer are copied from the player's canvas, which needs the canvas renderer.
  if (picture) config.preferredRenderer = 'canvas';
  function load() {
    var p = player.load(config);
    if (p && p.then) p.then(function () { report('ready'); }, function (e) { show('This SWF did not load'); report('error', String(e && e.message || e)); });
  }
  player.addEventListener('loadedmetadata', function () {
    var m = player.metadata || {};
    report('metadata', JSON.stringify({ width: m.width, height: m.height, frameRate: m.frameRate, numFrames: m.numFrames, swfVersion: m.swfVersion, isActionScript3: m.isActionScript3 }));
  });
  load();
  // Pictures for the mixer and projection-mapped layers.
  window.oexCanvas = function () {
    var root = player.shadowRoot;
    return root ? root.querySelector('canvas') : null;
  };
  window.addEventListener('message', function (e) {
    var m = e.data || {};
    if (m.oex !== 'player') return;
    if (m.cmd === 'play' && player.play) player.play();
    else if (m.cmd === 'pause' && player.pause) player.pause();
    else if (m.cmd === 'restart') load();
    else if (m.cmd === 'volume') player.volume = Math.max(0, Math.min(1, Number(m.value) || 0));
  });
})();
