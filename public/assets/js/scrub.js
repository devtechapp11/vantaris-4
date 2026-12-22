import { CHAPTERS, FPS, DAMPING_MS, DISSOLVE } from './config.js';
import { reducedMotion } from './loader.js';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const total = CHAPTERS.reduce((s, c) => s + c.scroll, 0);
let acc = 0;
const spans = CHAPTERS.map((c) => { const s = { ...c, from: acc / total, to: (acc + c.scroll) / total }; acc += c.scroll; return s; });
export const span = (id) => spans.find((s) => s.id === id);

export function createScrub({ track, videos, posters, onFrame }) {
  track.style.height = `${(total + 1) * 100}vh`;

  let target = 0, current = 0, last = 0, raf = 0, vh = 0;
  const range = () => track.offsetHeight - vh;
  const measure = () => { vh = track.firstElementChild.nextElementSibling.offsetHeight; read(); };
  const read = () => { target = clamp((scrollY - track.offsetTop) / range()); wake(); };
  const wake = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };

  function seek(video, t) {
    if (!video.dataset.ready || video.seeking) return false;      // never queue seeks
    const time = clamp(t) * Math.max(0, video.duration - 1 / FPS);
    if (Math.abs(video.currentTime - time) > 0.5 / FPS) { video.currentTime = time; return true; }
    return false;
  }

  function show(id, opacity) {
    const video = videos[id], poster = posters[id];
    const ready = video?.dataset.ready && !reducedMotion.matches;
    if (video) video.style.opacity = ready ? opacity : 0;
    if (poster) poster.style.opacity = ready ? 0 : opacity;
  }

  function paint(p) {
    let pending = false;
    spans.forEach((s, i) => {
      const local = (p - s.from) / (s.to - s.from);
      const next = spans[i + 1];
      const nextIn = next ? clamp((p - next.from) / (next.to - next.from) / DISSOLVE) : 0;
      // A layer stays under the next one until that one is fully opaque.
      const visible = local > 0 && nextIn < 1;
      show(s.id, visible ? clamp(local / DISSOLVE) : 0);
      const v = videos[s.id];
      // Keep neighbours parked on the frame they will be entered on.
      if (v && !reducedMotion.matches) pending = seek(v, local / s.play) || v.seeking || pending;
    });
    onFrame(p, spans);
    return pending;
  }

  function tick(now) {
    const dt = Math.min(64, now - last); last = now;
    const k = reducedMotion.matches ? 1 : 1 - Math.exp(-dt / DAMPING_MS);
    current += (target - current) * k;
    if (Math.abs(target - current) < 0.00005) current = target;
    const pending = paint(current);
    raf = current !== target || pending ? requestAnimationFrame(tick) : 0;
  }

  addEventListener('scroll', read, { passive: true });
  addEventListener('resize', measure, { passive: true });
  measure();

  return {
    wake,
    goTo(p) { scrollTo({ top: track.offsetTop + p * range(), behavior: reducedMotion.matches ? 'auto' : 'smooth' }); },
  };
}
