import type * as THREE from 'three'
import { FLOOR_Y } from './towerCamera'

/** What the scene measured this frame, for the DOM (elevation readout) and the sound (elevator motor). */
export const towerLive = {
  cabinY: FLOOR_Y['01'] as number,
  /** Vertical speed of the cabin, m/s. */
  cabinSpeed: 0,
  camY: 0,
}

/**
 * The visitor's pointer over the scene, in normalised device coordinates (−1..1, y up). `x`/`y` are raw;
 * `sx`/`sy` are damped once per frame by the camera (THREE.MathUtils.damp) and read by everything that follows
 * the cursor: the camera's parallax, the Vales' heads. `has` stays false until a mouse moves (touch screens
 * get no parallax: a drag there is a scroll).
 */
export const towerPointer = { x: 0, y: 0, sx: 0, sy: 0, has: false }

/** The Vales a click or a tap can touch (their root groups, registered by ValeFigure while mounted). */
export const valeTargets = new Set<THREE.Object3D>()

/**
 * One clock for the whole landing. The page's GSAP ticker runs, in this order and in the same frame: Lenis
 * (the smoothed scroll), ScrollTrigger (scrub: true, so towerState.targetT is that scroll exactly), t's damp
 * toward it (towerFeel.ts), then the scene's render through `render`, which the live canvas installs (frameloop 'never' + advance). With two independent
 * requestAnimationFrame loops the canvas sometimes drew before the scroll had moved and sometimes after: a
 * one-frame wobble between the finger and the image, felt as micro-stutter on a trackpad.
 * `render` is null while the canvas is off screen or the tab is hidden.
 */
export const towerFrame = { render: null as null | ((seconds: number) => void) }
