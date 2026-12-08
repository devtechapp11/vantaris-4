/**
 * The feel of the scroll, one place for the runtime and scripts/check-camera.mjs (no three.js here: the page's
 * own script reads it).
 *  - Lenis smooths the wheel (LENIS_LERP, per 60 Hz frame);
 *  - towerState.t follows the scroll's raw progress (towerState.targetT) by a frame-rate independent
 *    exponential damp (TOWER_T_DAMP): the image starts softly, keeps the finger's speed, stops without a bounce;
 *  - the camera's position, its aim and the panoramic cabin follow their sample by a second damp (CAM_DAMP):
 *    no angular turn anywhere;
 *  - the leash: however far it lags, the camera stays within CAM_LEASH metres of the path itself, so a fast flick
 *    can't cut a corner through the crown's portal, a railing or a facade (check-camera simulates descents of
 *    2.5 to 25 s through this whole chain; every leash up to 3 m passes, 2 keeps a margin).
 */
/** Lenis's wheel gain: a macOS flick glides a few floors' worth, never the whole tower. */
export const WHEEL_MULTIPLIER = 0.62
export const LENIS_LERP = 0.11
export const TOWER_T_DAMP = 9.5
export const CAM_DAMP = 9.5
export const CAM_LEASH = 2

/** THREE.MathUtils.damp: x eased toward `goal` at rate `lambda` over `dt` seconds, whatever the frame rate. */
export const damp = (x: number, goal: number, lambda: number, dt: number) => x + (goal - x) * (1 - Math.exp(-lambda * dt))
