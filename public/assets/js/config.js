// Every value you may want to change lives here.
export const ENTER_URL = '/start';   // the app's entry: first deal, then sign-up (signed-in users are sent to their path)

const V = '/assets/video/';
export const FPS = 24;
const frame = (n) => n / FPS;

// Exact frames of plan-03-lift the three office clips were shot from. Never round them.
export const LIFT_STOPS = { '01': frame(2), '02': frame(48), '03': frame(96) };
const LIFT_END = frame(143);

// One continuous shot, cut into segments. `scroll` = length in viewport heights.
//   from / to : seconds inside the clip (default: whole clip)
//   play      : share of the segment used by the clip, the rest holds the last frame
//   hold      : there-and-back clip: share of the segment spent still, fully out in the office
//   dissolve  : viewport heights used to blend from the previous clip. Lift <-> office joins
//               are frame-matched, so they have none: they are hard cuts nobody can see.
const office = (floor, clip) => ({ id: `office-${floor}`, clip, floor, scroll: 1.9, hold: 0.24 });
const ride = (id, from, to) => ({ id, clip: 'lift', scroll: 1, from, to });

export const TIMELINE = [
  { id: 'approach', clip: 'approach', scroll: 1.7 },
  { ...ride('lift-0', 0, LIFT_STOPS['01']), scroll: 0.2, dissolve: 0.16 },
  office('01', 'office01'),
  ride('lift-1', LIFT_STOPS['01'], LIFT_STOPS['02']),
  office('02', 'office02'),
  ride('lift-2', LIFT_STOPS['02'], LIFT_STOPS['03']),
  office('03', 'office03'),
  ride('lift-3', LIFT_STOPS['03'], LIFT_END),
  { id: 'suite', clip: 'suite', scroll: 1.6, play: 0.72, dissolve: 0.12 },
];

const src = (name) => ({ desktop: `${V}${name}.mp4`, mobile: `${V}${name}-mobile.mp4` });
export const SOURCES = {
  skyline: src('plan-01-skyline-v2'),
  loop: src('plan-01-loop-v2'),
  approach: src('plan-02-approach'),
  lift: src('plan-03-lift'),
  office01: src('plan-office-01-analyst'),
  office02: src('plan-office-02-associate'),
  office03: src('plan-office-03-vp'),
  suite: src('plan-04-suite'),
};
export const LOAD_ORDER = ['approach', 'lift', 'office01', 'office02', 'office03', 'suite'];

export const DAMPING_MS = 130;   // higher = heavier camera
export const AMBIENT_VOLUME = 0.45;
