import { TIMELINE, FPS, DAMPING_MS } from './config.js';
import { reducedMotion } from './loader.js';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (x) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const total = TIMELINE.reduce((s, c) => s + c.scroll, 0);
let acc = 0;
const spans = TIMELINE.map((c) => { const s = { ...c, from: acc / total, to: (acc + c.scroll) / total, tIn: c.from, tOut: c.to }; acc += c.scroll; return s; });
export const span = (id) => spans.find((s) => s.id === id);

// 0 = in the cabin, 1 = fully out in the office. Same path both ways.
export const openness = (s, local) => {
  const leg = (1 - s.hold) / 2;
  return clamp(local < 0.5 ? local / leg : (1 - local) / leg);
};

export function createScrub({ track, videos, posters, onFrame }) {
  track.style.height = `${(total + 1) * 100}vh`;

  const clips = [...new Set(spans.map((s) => s.clip))];
  let target = 0, current = 0, last = 0, raf = 0, vh = 0;
  const range = () => track.offsetHeight - vh;
  const measure = () => { vh = track.querySelector('[data-stage]').offsetHeight; read(); };
  const read = () => { target = clamp((scrollY - track.offsetTop) / range()); wake(); };
  const wake = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };

  function seek(video, seconds) {
    if (!video.dataset.ready || video.seeking) return false;      // never queue seeks
    const lastFrame = Math.round(video.duration * FPS) - 1;
    // Aim inside the frame, not at its edge: browsers round edges differently.
    const time = (clamp(Math.round(seconds * FPS), 0, lastFrame) + 0.25) / FPS;
    if (Math.abs(video.currentTime - time) > 0.5 / FPS) { video.currentTime = time; return true; }
    return false;
  }

  function show(id, opacity, reveal = 1) {
    const video = videos[id], poster = posters[id];
    const ready = video?.dataset.ready && !reducedMotion.matches;
    if (video) video.style.opacity = ready ? opacity : 0;
    if (poster) poster.style.opacity = ready ? 0 : opacity * reveal;
  }

  // Seconds a segment shows at `local` (0..1). Outside 0..1 it gives the frame the clip is parked on.
  function timeAt(s, local, video) {
    const end = s.tOut ?? (video?.duration || 0), start = s.tIn ?? 0;
    const k = s.hold ? openness(s, clamp(local)) : clamp(local / (s.play ?? 1));
    return start + (end - start) * k;
  }

  function paint(p) {
    let pending = false;
    let at = spans.findIndex((s) => p < s.to);
    if (at < 0) at = spans.length - 1;
    const now = spans[at], prev = spans[at - 1];
    const local = (p - now.from) / (now.to - now.from);
    const blend = now.dissolve ? clamp((local * now.scroll) / now.dissolve) : 1;

    for (const id of clips) {
      const video = videos[id];
      if (id === now.clip) show(id, p > 0 ? (at === 0 ? clamp((local * now.scroll) / 0.085) : blend) : 0, now.hold ? smooth(openness(now, local)) : 1);
      // The previous clip stays opaque underneath, in case the new one still has a seek in flight.
      else show(id, prev && id === prev.clip && (blend < 1 || now.hold) ? 1 : 0, prev?.hold ? 0 : 1);

      if (!video || reducedMotion.matches) continue;
      // Nearest segment of this clip: the active one, else the one it will be entered or left by.
      let s = now, l = local;
      if (id !== now.clip) {
        const after = spans.slice(at + 1).find((x) => x.clip === id);
        const before = spans.slice(0, at).reverse().find((x) => x.clip === id);
        s = before ?? after; l = before ? 1 : 0;
      }
      pending = seek(video, timeAt(s, l, video)) || video.seeking || pending;
    }
    onFrame(p, spans, now, local);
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
