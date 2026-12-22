import { AMBIENT_VOLUME } from './config.js';

export function createSound(button, audio) {
  const label = button.querySelector('[data-sound-label]');
  let raf = 0;
  const fade = (to, done) => {
    cancelAnimationFrame(raf);
    const from = audio.volume, t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 900);
      audio.volume = from + (to - from) * k;          // iOS ignores volume: play/pause still works
      if (k < 1) raf = requestAnimationFrame(step); else done?.();
    };
    raf = requestAnimationFrame(step);
  };
  const paint = (on) => { button.setAttribute('aria-pressed', String(on)); label.textContent = on ? 'SOUND OFF' : 'SOUND ON'; };
  let on = false;
  button.addEventListener('click', async () => {
    on = !on; paint(on);
    if (!on) return fade(0, () => audio.pause());
    audio.volume = 0;
    try { await audio.play(); fade(AMBIENT_VOLUME); } catch { on = false; paint(false); }
  });
  document.addEventListener('visibilitychange', () => { if (!on) return; document.hidden ? audio.pause() : audio.play().catch(() => {}); });
}
