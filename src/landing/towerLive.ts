import { FLOOR_Y } from './towerCamera'

/** What the scene measured this frame, for the DOM (elevation readout) and the sound (elevator motor). */
export const towerLive = {
  cabinY: FLOOR_Y['01'] as number,
  /** Vertical speed of the cabin, m/s. */
  cabinSpeed: 0,
  camY: 0,
}

type Cut = () => void
const cuts = new Set<Cut>()
/** The hard cut from the rooftop to the rail (t = ROOF_CUT_AT), masked by the DOM. */
export const cutBus = {
  emit: () => cuts.forEach((c) => c()),
  subscribe(c: Cut) {
    cuts.add(c)
    return () => {
      cuts.delete(c)
    }
  },
}
