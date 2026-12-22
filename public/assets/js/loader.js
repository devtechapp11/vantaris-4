import { SOURCES } from './config.js';

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const portraitPhone = matchMedia('(max-width: 760px) and (orientation: portrait)');
const variant = () => (portraitPhone.matches ? 'mobile' : 'desktop');

export const saveData = () => Boolean(navigator.connection?.saveData);

const once = (el, name) => new Promise((ok, ko) => {
  el.addEventListener(name, ok, { once: true });
  el.addEventListener('error', () => ko(el.error), { once: true });
});

// Streamed clip (hero and its loop).
export async function stream(video, id) {
  video.src = SOURCES[id][variant()];
  video.load();
  if (video.readyState < 3) await once(video, 'canplay');
  return video;
}

// Scrubbed clip: held in memory, so a seek never waits for the network.
export async function buffer(video, id) {
  const res = await fetch(SOURCES[id][variant()]);
  if (!res.ok) throw new Error(`${id}: HTTP ${res.status}`);
  const blob = await res.blob();
  video.src = URL.createObjectURL(new Blob([blob], { type: 'video/mp4' }));
  video.preload = 'auto';
  video.load();
  if (video.readyState < 2) await once(video, 'loadeddata');
  await prime(video);
  video.dataset.ready = '1';
  return video;
}

// iOS paints seeked frames only after a first muted play().
export async function prime(video) {
  try { await video.play(); video.pause(); video.currentTime = 0; }
  catch {
    // Low Power Mode refuses autoplay: prime on the first touch instead.
    addEventListener('touchend', () => video.play().then(() => video.pause()).catch(() => {}), { once: true, passive: true });
  }
}
