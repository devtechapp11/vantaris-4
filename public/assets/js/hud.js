import { openness } from './scrub.js';

const clamp = (x) => Math.min(1, Math.max(0, x));
const ORDER = ['01', '02', '03', 'MD'];

export function createHud({ stage, goTo }) {
  const root = document.documentElement;
  const floors = [...stage.querySelectorAll('[data-floor]')];
  const cards = [...stage.querySelectorAll('[data-card]')];
  const finale = stage.querySelector('[data-finale]');
  const hint = stage.querySelector('[data-hint]');
  let state = null, open = null, spans = null;

  // A floor button lands in the middle of the hold: Vale full length, camera still.
  const anchor = (floor) => {
    if (floor === 'MD') return 1;
    const s = spans.find((x) => x.floor === floor);
    return (s.from + s.to) / 2;
  };
  floors.forEach((b) => b.addEventListener('click', () => goTo(anchor(b.dataset.floor))));
  // Keyboard and "skip" users land on the last floor, where the CTA is visible.
  document.querySelector('.skip').addEventListener('click', (e) => { e.preventDefault(); goTo(1); finale.querySelector('a').focus({ preventScroll: true }); });

  return function render(p, s, now, local) {
    spans = s;
    const lift = s.find((x) => x.id === 'lift-0');
    const suite = s.find((x) => x.id === 'suite');
    const m = (p - suite.from) / (suite.to - suite.from);

    // Between two offices the selector switches half-way up.
    let floor = 'ground';
    if (m > 0.12) floor = 'MD';
    else if (p >= lift.from) {
      floor = '01';
      for (const f of ['02', '03']) {
        const o = s.find((x) => x.floor === f), ride = s[s.indexOf(o) - 1];
        if (p >= (ride.from + ride.to) / 2) floor = f;
      }
    }
    const card = now.hold && openness(now, local) > 0.72 ? now.floor : '';
    const showing = clamp((m - 0.5) / 0.24);

    stage.style.setProperty('--ascent', clamp((p - lift.from) / (1 - lift.from)).toFixed(4));
    stage.style.setProperty('--finale', showing.toFixed(3));
    finale.classList.toggle('is-on', showing > 0.02);
    hint.style.opacity = p > 0.985 ? 0 : 1;

    if (card !== open) {
      open = card;
      cards.forEach((c) => c.classList.toggle('is-on', c.dataset.card === card));
    }
    if (floor === state) return;
    state = floor;
    root.dataset.floor = floor;
    floors.forEach((b) => (b.dataset.floor === floor ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
  };
}
