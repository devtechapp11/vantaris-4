import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import type { Floor } from './SplitFlap'
import { damp, TOWER_T_DAMP } from './towerFeel'

gsap.registerPlugin(ScrollTrigger)

/**
 * The landing's master timeline: one source of truth for the camera (towerCamera.ts reads `towerState` in
 * useFrame), the crash zoom, the elevator, the split-flap and the DOM. Positions 0–1 are scroll fractions.
 * Four acts: the skyline (`skyline`, the hook with no title; `reveal`, the manifesto; `dive`), the rooftop, the
 * elevator (`elevator` while the cabin moves, then a stop on each trading floor), the penthouse.
 * The light does not follow the scroll: golden hour holds from the first frame to the penthouse.
 */
export const ACTS = [
  { id: 'skyline', at: 0.0, act: 1, floor: null },
  { id: 'reveal', at: 0.035, act: 1, floor: null },
  { id: 'dive', at: 0.095, act: 1, floor: null },
  { id: 'rooftop', at: 0.18, act: 2, floor: 'MD' },
  { id: 'elevator', at: 0.39, act: 3, floor: null },  // the camera leaves the trio for the cabin
  { id: 'analyst', at: 0.465, act: 3, floor: '01' },
  { id: 'associate', at: 0.575, act: 3, floor: '02' },
  { id: 'vp', at: 0.68, act: 3, floor: '03' },
  { id: 'penthouse', at: 0.82, act: 4, floor: 'MD' }, // the camera is through the penthouse door
] as const satisfies readonly { id: string; at: number; act: number; floor: Floor | null }[]

export type ActId = (typeof ACTS)[number]['id']

/** The crash zoom fires when the scroll crosses this point (during the dive). */
export const CRASH_AT = 0.085

export const towerState = {
  targetT: 0,         // the scroll's raw progress 0–1, written by ScrollTrigger (the finger's intent)
  t: 0,               // what the scene shows: targetT, damped every frame (stepTower). Never React state.
  act: 'skyline' as ActId,
  crash: 0,           // 0 → 1: crash zoom 50 → 85 mm, driven in TIME (0.35 s), not by the scroll
}

// QA builds only (folded away in production): lets the scroll tests read the timeline.
if (import.meta.env.DEV || import.meta.env.VITE_DEV_ROUTES === '1') (globalThis as { __towerState?: typeof towerState }).__towerState = towerState

export function createTowerTimeline(root: HTMLElement, onAct: (act: ActId, floor: Floor | null) => void) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches // the crash zoom: instant
  const tl = gsap.timeline({ defaults: { ease: 'none' } })
  ACTS.forEach((a) => tl.addLabel(a.id, a.at))
  tl.to(towerState, { targetT: 1, duration: 1 }, 0)

  let crashed = false
  let lastAct = towerState.act
  const st = ScrollTrigger.create({
    trigger: root,
    start: 'top top',
    end: 'bottom bottom',
    animation: tl,
    // No snap, ever: the scroll is continuous and every step moves the camera (no plateau holds it still).
    // scrub: true: targetT is the (Lenis-smoothed) scroll position, to the pixel; stepTower eases t toward it.
    scrub: true,
  })
  /** Once per frame, on the page's one clock: t follows targetT (frame-rate independent), then whatever t
   *  crosses (the crash zoom, the act) fires. `snap`: jump there (a deep link, a capture). */
  const step = (dt: number, snap = false) => {
    const goal = towerState.targetT
    towerState.t = snap ? goal : damp(towerState.t, goal, TOWER_T_DAMP, Math.min(dt, 0.1))
    if (Math.abs(towerState.t - goal) < 1e-6) towerState.t = goal
    const past = towerState.t >= CRASH_AT
    if (past !== crashed) {
      crashed = past
      gsap.to(towerState, {
        crash: past ? 1 : 0,
        duration: reduced ? 0 : 0.35,
        ease: past ? 'expo.in' : 'expo.out',
        // 'auto', not true: true kills every tween of towerState, the scroll timeline's t included, and the
        // tower froze while the page kept scrolling.
        overwrite: 'auto',
      })
    }
    let current: (typeof ACTS)[number] = ACTS[0]
    for (const a of ACTS) if (towerState.t >= a.at - 0.001) current = a
    if (current.id !== lastAct) {
      lastAct = current.id
      towerState.act = current.id
      onAct(current.id, current.floor)
    }
  }
  return {
    step,
    /** Scroll position of a label, for navigation: lenis.scrollTo(scrollToAct('analyst')). */
    scrollToAct: (id: ActId) => st.labelToScroll(id),
    destroy() {
      st.kill()
      tl.kill()
    },
  }
}

/** The same state the scroll timeline would give at `t`, without a scroll (/dev/tower, captures). */
export function setTowerStateAt(t: number) {
  towerState.targetT = t
  towerState.t = t
  towerState.crash = t >= CRASH_AT ? 1 : 0
  let current: (typeof ACTS)[number] = ACTS[0]
  for (const a of ACTS) if (t >= a.at - 0.001) current = a
  towerState.act = current.id
  return current
}
