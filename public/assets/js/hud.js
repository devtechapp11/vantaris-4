const clamp = (x) => Math.min(1, Math.max(0, x));
const ORDER = ['01', '02', '03', 'MD'];

export function createHud({ stage, goTo }) {
  const root = document.documentElement;
  const floors = [...stage.querySelectorAll('[data-floor]')];
  const copy = [...stage.querySelectorAll('[data-copy]')];
  const finale = stage.querySelector('[data-finale]');
  const hint = stage.querySelector('[data-hint]');
  let state = null, spans = null;

  const anchor = (floor) => {
    const lift = spans.find((s) => s.id === 'lift');
    if (floor === 'MD') return 1;
    const i = ORDER.indexOf(floor);
    return lift.from + (lift.to - lift.from) * ((i + 0.5) / 3);
  };
  floors.forEach((b) => b.addEventListener('click', () => goTo(anchor(b.dataset.floor))));
  // Keyboard and "skip" users land on the last floor, where the CTA is visible.
  document.querySelector('.skip').addEventListener('click', (e) => { e.preventDefault(); goTo(1); finale.querySelector('a').focus({ preventScroll: true }); });

  return function render(p, s) {
    spans = s;
    const lift = s.find((x) => x.id === 'lift');
    const suite = s.find((x) => x.id === 'suite');
    const l = (p - lift.from) / (lift.to - lift.from);
    const m = (p - suite.from) / (suite.to - suite.from);

    const floor = m > 0.12 ? 'MD' : l > 0.03 ? ORDER[Math.min(2, Math.floor(clamp(l) * 3))] : 'ground';
    const showing = clamp((m - 0.5) / 0.24);

    stage.style.setProperty('--ascent', clamp((p - lift.from) / (1 - lift.from)).toFixed(4));
    stage.style.setProperty('--finale', showing.toFixed(3));
    finale.classList.toggle('is-on', showing > 0.02);
    hint.style.opacity = p > 0.985 ? 0 : 1;

    if (floor === state) return;
    state = floor;
    root.dataset.floor = floor;
    const at = ORDER.indexOf(floor);
    floors.forEach((b) => (b.dataset.floor === floor ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
    copy.forEach((c) => {
      const i = ORDER.indexOf(c.dataset.copy);
      c.classList.toggle('is-on', i === at);
      c.classList.toggle('is-past', i < at);
    });
  };
}
