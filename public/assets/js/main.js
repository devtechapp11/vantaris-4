import { ENTER_URL, LOAD_ORDER } from './config.js';
import { stream, buffer, saveData, reducedMotion } from './loader.js';
import { createScrub } from './scrub.js';
import { createHud } from './hud.js';
import { createSound } from './sound.js';

const $ = (s) => document.querySelector(s);
const byKey = (attr) => Object.fromEntries([...document.querySelectorAll(`[data-${attr}]`)].map((el) => [el.dataset[attr], el]));

document.querySelectorAll('[data-enter]').forEach((a) => { a.href = ENTER_URL; });

const track = $('[data-track]'), stage = $('[data-stage]');
const videos = byKey('video'), posters = byKey('poster');

let scrub;
const render = createHud({ stage, goTo: (p) => scrub.goTo(p) });
scrub = createScrub({
  track,
  posters,
  videos: Object.fromEntries(LOAD_ORDER.map((id) => [id, videos[id]])),
  onFrame(p, spans, now, local) {
    render(p, spans, now, local);
    // The hero is fully covered after the first dissolve: stop decoding it.
    const covered = p > spans[0].to * 0.08;
    for (const id of ['skyline', 'loop']) {
      const v = videos[id];
      if (!v.dataset.live) continue;
      if (covered && !v.paused) v.pause();
      else if (!covered && v.paused && !v.ended && !document.hidden) v.play().catch(() => {});
    }
  },
});
createSound($('[data-sound]'), $('[data-ambient]'));

async function hero() {
  const { skyline, loop } = videos;
  await stream(skyline, 'skyline');
  await skyline.play();
  skyline.dataset.live = '1';
  skyline.classList.add('is-on');
  // The push-in plays once, then a camera-locked loop keeps water, boats and sky alive.
  stream(loop, 'loop').then(() => {
    const swap = async () => {
      try { loop.currentTime = 0; await loop.play(); } catch { return; }
      loop.dataset.live = '1';
      loop.classList.add('is-on');
      delete skyline.dataset.live;
      scrub.wake();
    };
    skyline.ended ? swap() : skyline.addEventListener('ended', swap, { once: true });
  }).catch(() => {});
}

async function start() {
  if (reducedMotion.matches || saveData()) return;           // posters only
  try { await hero(); } catch { /* autoplay refused: the poster stays */ }
  for (const id of LOAD_ORDER) {          // one at a time, in reading order
    try { await buffer(videos[id], id); scrub.wake(); } catch (e) { console.warn('[vantaris]', e); }
  }
}
start();
