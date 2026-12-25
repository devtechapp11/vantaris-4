// Every value you may want to change lives here.
export const ENTER_URL = '/start';   // the app's entry: first deal, then sign-up (signed-in users are sent to their path)

const V = '/assets/video/';

// `scroll` = length of the chapter in viewport heights.
// `play`   = share of that length used by the clip, the rest holds the last frame.
export const CHAPTERS = [
  { id: 'approach', scroll: 1.7, play: 1 },
  { id: 'lift',     scroll: 3.4, play: 1 },
  { id: 'suite',    scroll: 1.6, play: 0.72 },
];

export const SOURCES = {
  skyline:  { desktop: V + 'plan-01-skyline-v2.mp4',  mobile: V + 'plan-01-skyline-v2-mobile.mp4' },
  loop:     { desktop: V + 'plan-01-loop-v2.mp4',     mobile: V + 'plan-01-loop-v2-mobile.mp4' },
  approach: { desktop: V + 'plan-02-approach.mp4', mobile: V + 'plan-02-approach-mobile.mp4' },
  lift:     { desktop: V + 'plan-03-lift.mp4',     mobile: V + 'plan-03-lift-mobile.mp4' },
  suite:    { desktop: V + 'plan-04-suite.mp4',    mobile: V + 'plan-04-suite-mobile.mp4' },
};

export const FPS = 24;
export const DAMPING_MS = 130;   // higher = heavier camera
export const DISSOLVE = 0.05;    // share of a chapter used to blend from the previous one
export const AMBIENT_VOLUME = 0.45;
