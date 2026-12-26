// Sonnerie des nouvelles commandes : deux notes de cloche répétées, dans les fréquences qui percent le bruit d'une salle.
window.sonnerie = (ctx, urgent) => {
  const out = ctx.createDynamicsCompressor(), fort = ctx.createGain(), start = ctx.currentTime + .03;
  out.threshold.value = -14; out.ratio.value = 12; out.attack.value = .002; out.release.value = .12;
  fort.gain.value = .95; out.connect(fort).connect(ctx.destination);
  const notes = urgent ? 14 : 8, pas = urgent ? .2 : .28;
  for (let i = 0; i < notes; i++) {
    const t = start + i * pas, f = i % 2 ? 1568 : 2093;
    [[1, .55, 'triangle'], [2, .28, 'sine'], [1.5, .2, 'sine']].forEach(([m, v, type]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type; o.frequency.value = f * m; o.connect(g).connect(out);
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(v, t + .008); g.gain.setValueAtTime(v, t + .14); g.gain.exponentialRampToValueAtTime(.0001, t + .6);
      o.start(t); o.stop(t + .62);
    });
  }
};
