import * as THREE from 'three'

/**
 * The fictional city's layout: deterministic (mulberry32, seed 2026), a 29° street grid, flat roofs only.
 * x ∈ [−1500, 1500], z ∈ [−1500, 500]; nothing within 60 m of the tower, nothing on the river (z ≥ 600).
 * Taller families cluster around the tower and a second, older core to the north-west, never above 260 m
 * within 150 m of the tower, never above 380 m anywhere: the 600 m tower always dominates.
 */
export type Family = { id: 'A' | 'B' | 'C' | 'D'; count: number; h: [number, number]; w: [number, number] }
export const FAMILIES: readonly Family[] = [
  { id: 'D', count: 120, h: [260, 380], w: [24, 34] },
  { id: 'C', count: 700, h: [140, 260], w: [22, 38] },
  { id: 'B', count: 1600, h: [60, 140], w: [20, 40] },
  { id: 'A', count: 2400, h: [20, 60], w: [18, 45] },
]

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PITCH = 32 // block pitch along the grid (a 15 m street between neighbours at the median footprint)
const ANGLE = THREE.MathUtils.degToRad(29)

export function buildCity(): Record<Family['id'], Float32Array> {
  const rand = mulberry32(2026)
  const cos = Math.cos(ANGLE)
  const sin = Math.sin(ANGLE)
  const cells: { x: number; z: number; r: number; score: number }[] = []
  const R = 2200
  for (let u = -R; u <= R; u += PITCH) {
    for (let w = -R; w <= R; w += PITCH) {
      const x = u * cos - w * sin
      const z = u * sin + w * cos
      if (x < -1500 || x > 1500 || z < -1500 || z > 500) continue
      const r = Math.hypot(x, z)
      if (r < 60) continue
      const core2 = Math.hypot(x + 650, z + 900)
      const score = Math.exp(-r / 650) + 0.75 * Math.exp(-core2 / 380) + rand() * 0.35
      cells.push({ x, z, r, score })
    }
  }
  cells.sort((a, b) => b.score - a.score)

  const out = {} as Record<Family['id'], Float32Array>
  const m = new THREE.Matrix4()
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ANGLE)
  const p = new THREE.Vector3()
  const s = new THREE.Vector3()
  let i = 0
  for (const f of FAMILIES) {
    const arr = new Float32Array(f.count * 16)
    for (let n = 0; n < f.count; n++) {
      const c = cells[i++ % cells.length]!
      let h = f.h[0] + rand() * (f.h[1] - f.h[0])
      if (c.r < 150) h = Math.min(h, 260)
      // the tallest family stays out of the tower's own neighbourhood, so its 600 m read at a glance
      if (f.id === 'D' && c.r < 500) h = Math.min(h, 200 + rand() * 60)
      const wx = Math.min(f.w[0] + rand() * (f.w[1] - f.w[0]), PITCH - 3)
      const wz = Math.min(f.w[0] + rand() * (f.w[1] - f.w[0]), PITCH - 3)
      p.set(c.x, 0, c.z)
      s.set(wx, h, wz)
      m.compose(p, q, s).toArray(arr, n * 16)
    }
    out[f.id] = arr
  }
  return out
}

/**
 * The far bank, across the river (z 1.8–3.3 km): what the rooftop and the penthouse look out on. Behind the
 * opening camera (z 1.6 km), so act 1 never sees it. Two families, flat roofs, 60–380 m (the city's own cap).
 */
export const BANK = [
  { id: 'E', count: 420, h: [220, 380] as [number, number], w: [22, 36] as [number, number] },
  { id: 'F', count: 1300, h: [60, 220] as [number, number], w: [20, 44] as [number, number] },
] as const

export function buildFarBank(): Float32Array[] {
  const rand = mulberry32(2027)
  const cos = Math.cos(ANGLE)
  const sin = Math.sin(ANGLE)
  const cells: { x: number; z: number; score: number }[] = []
  const R = 4200
  for (let u = -R; u <= R; u += PITCH) {
    for (let w = -R; w <= R; w += PITCH) {
      const x = u * cos - w * sin
      const z = u * sin + w * cos
      if (x < -2800 || x > 2800 || z < 1800 || z > 3300) continue
      // a denser core straight across from the tower, thinning to the sides and inland
      const score = Math.exp(-Math.abs(x) / 1400) * Math.exp(-(z - 1800) / 1600) + rand() * 0.45
      cells.push({ x, z, score })
    }
  }
  cells.sort((a, b) => b.score - a.score)
  const m = new THREE.Matrix4()
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ANGLE)
  const p = new THREE.Vector3()
  const s = new THREE.Vector3()
  let i = 0
  return BANK.map((f) => {
    const arr = new Float32Array(f.count * 16)
    for (let n = 0; n < f.count; n++) {
      const c = cells[i++ % cells.length]!
      const h = f.h[0] + rand() * (f.h[1] - f.h[0])
      const wx = Math.min(f.w[0] + rand() * (f.w[1] - f.w[0]), PITCH - 3)
      const wz = Math.min(f.w[0] + rand() * (f.w[1] - f.w[0]), PITCH - 3)
      p.set(c.x, 0, c.z)
      s.set(wx, h, wz)
      m.compose(p, q, s).toArray(arr, n * 16)
    }
    return arr
  })
}
