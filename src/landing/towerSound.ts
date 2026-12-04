import { sfx } from '../lib/sfx/engine'
import { siteSound } from '../vale/siteSound'
import { flapClick } from './SplitFlap'

/**
 * The tower's ambience, all synthesized: wind, the city's hum, the elevator motor, the floor ding, the
 * split-flap and the crash zoom. Everything goes through SfxEngine's master gain and only plays while
 * the SOUND pill says ON (off by default; the choice is remembered on this device).
 */
type Engine = { ctx: AudioContext | null; master: GainNode }
// SfxEngine keeps its context private; the landing's ambience needs the same context and master gain.
const engine = () => sfx as unknown as Engine

const PREF = 'vt.tower.sound'
export function rememberedSound(): boolean {
  try {
    return localStorage.getItem(PREF) === '1'
  } catch {
    return false
  }
}
export function rememberSound(on: boolean) {
  try {
    localStorage.setItem(PREF, on ? '1' : '0')
  } catch {
    /* private mode: off on the next visit */
  }
}

type Bed = { wind: GainNode; hum: GainNode; motor: GainNode; stop: () => void }
let bed: Bed | null = null

function ready() {
  const e = engine()
  return siteSound.get() && e.ctx && e.ctx.state === 'running' ? e : null
}

function startBed(e: Engine & { ctx: AudioContext }): Bed {
  const ctx = e.ctx
  const len = ctx.sampleRate * 2
  const buf = ctx.createBuffer(1, len, ctx.sampleRate)
  const d = buf.getChannelData(0)
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
  const noise = ctx.createBufferSource()
  noise.buffer = buf
  noise.loop = true
  const lp = ctx.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = 400
  const wind = ctx.createGain()
  wind.gain.value = 0
  // gusts: two slow, unrelated LFOs swell the wind and open its filter (a whoosh, not a steady hiss)
  const gust = ctx.createGain()
  gust.gain.value = 0.65
  const lfoA = ctx.createOscillator()
  const lfoB = ctx.createOscillator()
  lfoA.frequency.value = 0.11
  lfoB.frequency.value = 0.043
  const gustDepth = ctx.createGain()
  gustDepth.gain.value = 0.22
  const sweep = ctx.createGain()
  sweep.gain.value = 180
  ;[lfoA, lfoB].forEach((o) => {
    o.connect(gustDepth)
    o.connect(sweep)
  })
  gustDepth.connect(gust.gain)
  sweep.connect(lp.frequency)
  noise.connect(lp).connect(gust).connect(wind).connect(e.master)

  const city = ctx.createOscillator()
  city.frequency.value = 55
  const hum = ctx.createGain()
  hum.gain.value = 0
  city.connect(hum).connect(e.master)

  const m1 = ctx.createOscillator()
  const m2 = ctx.createOscillator()
  m1.frequency.value = 110
  m2.frequency.value = 165
  const motor = ctx.createGain()
  motor.gain.value = 0
  m1.connect(motor)
  m2.connect(motor)
  motor.connect(e.master)

  const t = ctx.currentTime
  ;[noise, city, m1, m2, lfoA, lfoB].forEach((s) => s.start(t))
  return {
    wind, hum, motor,
    stop() {
      const now = ctx.currentTime
      ;[wind, hum, motor].forEach((g) => g.gain.setTargetAtTime(0, now, 0.1))
      ;[noise, city, m1, m2, lfoA, lfoB].forEach((s) => s.stop(now + 0.6))
    },
  }
}

export const towerSound = {
  /** Called every frame or so by the page: keeps the bed's levels in step with the scene. */
  update(o: { rooftop: boolean; cabinSpeed: number }) {
    const e = ready()
    if (!e) {
      if (bed) {
        bed.stop()
        bed = null
      }
      return
    }
    bed ??= startBed(e as Engine & { ctx: AudioContext })
    const now = e.ctx!.currentTime
    bed.wind.gain.setTargetAtTime(o.rooftop ? 0.08 : 0.04, now, 0.4)
    bed.hum.gain.setTargetAtTime(0.015, now, 0.4)
    // ∝ the cabin's vertical speed (the fastest leg is ~150 m in a snap of 0.6 s), capped at 0.03
    bed.motor.gain.setTargetAtTime(Math.min(0.03, (o.cabinSpeed / 250) * 0.03), now, 0.08)
  },
  /** Arrival at a floor: an FM bell at 1046 Hz, 1.2 s decay. */
  ding() {
    const e = ready()
    if (!e) return
    const ctx = e.ctx!
    const t = ctx.currentTime
    const car = ctx.createOscillator()
    const mod = ctx.createOscillator()
    const depth = ctx.createGain()
    car.frequency.value = 1046
    mod.frequency.value = 1046 * 1.4
    depth.gain.setValueAtTime(420, t)
    depth.gain.exponentialRampToValueAtTime(1, t + 1.2)
    mod.connect(depth).connect(car.frequency)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.008)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.2)
    car.connect(g).connect(e.master)
    car.start(t)
    mod.start(t)
    car.stop(t + 1.25)
    mod.stop(t + 1.25)
  },
  flap() {
    const e = ready()
    if (e) flapClick(e.ctx!, e.master)
  },
  /** The crash zoom: the existing whoosh plus a 50 Hz thump of 0.25 s. */
  crash() {
    const e = ready()
    if (!e) return
    sfx.whoosh()
    const ctx = e.ctx!
    const t = ctx.currentTime
    const o = ctx.createOscillator()
    o.frequency.value = 50
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(0.18, t + 0.02)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25)
    o.connect(g).connect(e.master)
    o.start(t)
    o.stop(t + 0.27)
  },
  stop() {
    bed?.stop()
    bed = null
  },
}
