import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import type { Floor } from './SplitFlap'

gsap.registerPlugin(ScrollTrigger)

/**
 * Timeline maîtresse de la landing « Vantaris Tower ». Une seule source de vérité pour :
 * la caméra (towerCamera.ts lit `towerState` dans useFrame), le ciel, les fenêtres,
 * le crash zoom, l'ascenseur, le split-flap et le DOM. Positions 0–1 = % de scroll.
 * Acte 1 en deux temps : `skyline` (le hook, aucun titre) puis `reveal` (le manifeste).
 */
export const ACTS = [
  { id: 'skyline', at: 0.0, act: 1, floor: null },
  { id: 'reveal', at: 0.06, act: 1, floor: null },
  { id: 'dive', at: 0.12, act: 2, floor: null },
  { id: 'rooftop', at: 0.24, act: 3, floor: 'PH' },
  { id: 'analyst', at: 0.36, act: 4, floor: '01' },
  { id: 'associate', at: 0.52, act: 5, floor: '02' },
  { id: 'vp', at: 0.68, act: 6, floor: '03' },
  { id: 'penthouse', at: 0.84, act: 7, floor: 'PH' },
] as const satisfies readonly { id: string; at: number; act: number; floor: Floor | null }[]

export type ActId = (typeof ACTS)[number]['id']

/** Le crash zoom se déclenche quand le scroll franchit ce point (pendant la plongée). */
export const CRASH_AT = 0.1

export const towerState = {
  t: 0,               // progression globale 0–1 (lue chaque frame, jamais en state React)
  act: 'skyline' as ActId,
  sky: 0,             // 0 = sunset new-yorkais, 1 = heure bleue, 2 = nuit bleue
  litWindows: 0.2,    // part de fenêtres allumées : 0.2 → 0.6 → 0.8
  crash: 0,           // 0 → 1 : crash zoom 50 → 85 mm, piloté au TEMPS (0,35 s), pas au scroll
}

// QA builds only (folded away in production): lets the scroll tests read the timeline.
if (import.meta.env.DEV || import.meta.env.VITE_DEV_ROUTES === '1') (globalThis as { __towerState?: typeof towerState }).__towerState = towerState

export function createTowerTimeline(root: HTMLElement, onAct: (act: ActId, floor: Floor | null) => void) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const tl = gsap.timeline({ defaults: { ease: 'none' } })
  ACTS.forEach((a) => tl.addLabel(a.id, a.at))
  tl.to(towerState, { t: 1, duration: 1 }, 0)
  // Ciel : sunset tenu pendant le hook et la révélation, bascule pendant la plongée, nuit en descendant à l'étage 01
  tl.fromTo(towerState, { sky: 0 }, { sky: 1, duration: 0.1 }, CRASH_AT)
  tl.to(towerState, { sky: 2, duration: 0.06 }, 0.3)
  tl.fromTo(towerState, { litWindows: 0.2 }, { litWindows: 0.6, duration: 0.1 }, CRASH_AT)
  tl.to(towerState, { litWindows: 0.8, duration: 0.06 }, 0.3)

  const labelTimes = ACTS.map((a) => a.at)
  let crashed = false
  const st = ScrollTrigger.create({
    trigger: root,
    start: 'top top',
    end: 'bottom bottom',
    animation: tl,
    scrub: reduced ? true : 1,
    snap: reduced
      ? undefined
      : {
          // Only near a label: between two acts the reader stays where they stopped. The delay outlasts
          // a trackpad's inertia, so a flick is never pulled back to the act it just left.
          snapTo: (v: number) => {
            const near = gsap.utils.snap(labelTimes, v)
            return Math.abs(near - v) < 0.025 ? near : v
          },
          duration: { min: 0.2, max: 0.6 },
          ease: 'power2.inOut',
          delay: 0.35,
        },
    onUpdate: () => {
      const past = towerState.t >= CRASH_AT
      if (past !== crashed) {
        crashed = past
        gsap.to(towerState, {
          crash: past ? 1 : 0,
          duration: reduced ? 0 : 0.35,
          ease: past ? 'expo.in' : 'expo.out',
          // 'auto', not true: true kills every tween of towerState, the scroll timeline's t/sky/windows
          // included, and the tower froze at t ≈ 0.12 while the page kept scrolling.
          overwrite: 'auto',
        })
      }
      let current: (typeof ACTS)[number] = ACTS[0]
      for (const a of ACTS) if (towerState.t >= a.at - 0.001) current = a
      if (current.id !== towerState.act) {
        towerState.act = current.id
        onAct(current.id, current.floor)
      }
    },
  })
  return {
    /** Position de scroll d'un label, pour la navigation : lenis.scrollTo(scrollToAct('analyst')). */
    scrollToAct: (id: ActId) => st.labelToScroll(id),
    destroy() {
      st.kill()
      tl.kill()
    },
  }
}

/** The same state the scroll timeline would give at `t`, without a scroll (/dev/tower, captures). */
export function setTowerStateAt(t: number) {
  const ramp = (x: number, a: number, d: number) => Math.min(1, Math.max(0, (x - a) / d))
  towerState.t = t
  towerState.sky = ramp(t, CRASH_AT, 0.1) + ramp(t, 0.3, 0.06)
  towerState.litWindows = 0.2 + 0.4 * ramp(t, CRASH_AT, 0.1) + 0.2 * ramp(t, 0.3, 0.06)
  towerState.crash = t >= CRASH_AT ? 1 : 0
  let current: (typeof ACTS)[number] = ACTS[0]
  for (const a of ACTS) if (t >= a.at - 0.001) current = a
  towerState.act = current.id
  return current
}
