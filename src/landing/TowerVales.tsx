import { useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { ContactShadows } from '@react-three/drei'
import type * as THREE from 'three'
import { FLOOR_Y, PENTHOUSE, ROOF_VALES } from './towerCamera'
import { VOLUMES } from './TowerModel'
import { towerState } from './towerTimeline'
import { readTokenColor } from './cityMaterials'
import ValeFigure from './ValeFigure'
import { midasUniforms, playMidas } from '../vale/midas'
import { siteSound } from '../vale/siteSound'

// the rooftop trio (under the slab) and the penthouse MD (above it) are drawn only around their own scenes
const ROOF_RANGE = [0, 0.5] as const
const PENT_RANGE = [0.7, 1.01] as const

/** z of the south face of the volume holding a floor. */
const faceAt = (y: number) => (VOLUMES.find((v) => y >= v.y0 && y < v.y1)?.size ?? 46) / 2

/**
 * A click or a tap on a Vale: the Midas touch spreads from that point over the chrome and the cloth (a
 * prismatic wave, never gold: gold is the /app promotions'), with a discreet crystal note when the sound is on.
 */
export function touchVale(at: THREE.Vector3) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  midasUniforms.uReach.value = 2.6
  playMidas({ mode: 'touch', touch: at, reduced })
  siteSound.play((s) => s.plink())
}

/**
 * A contact shadow that exists only while its scene is on screen (t in [from, to]). A ContactShadows pass
 * re-renders the scene from below; rendering it for a few frames once, then keeping the texture, makes it free.
 */
function ShadowWhile({ from, to, ...props }: { from: number; to: number } & Parameters<typeof ContactShadows>[0]) {
  const [on, setOn] = useState(false)
  const last = useRef(false)
  useFrame(() => {
    const now = towerState.t >= from && towerState.t <= to
    if (now !== last.current) {
      last.current = now
      setOn(now)
    }
  })
  const color = useMemo(() => readTokenColor('--void'), [])
  return on ? <ContactShadows frames={6} resolution={512} blur={2.4} far={2.2} opacity={0.6} color={color} {...props} /> : null
}

/**
 * The cast, by rank. Rooftop (backs to the camera, at the railing, facing the river): Analyst, Associate, and
 * the MD with his hands joined behind his back. Each floor's Vale stands by its glass, facing the rail.
 * The summit penthouse: the MD at the south glass, facing the camera; his eyes open as t crosses 0.84.
 */
export default function TowerVales({ reduced }: { reduced: boolean }) {
  const mdEyes = useMemo(() => ({ current: 1 }), [])
  useFrame((_, dt) => {
    const t = towerState.t
    const target = t >= 0.84 ? 1 : t > 0.79 ? 0 : 1
    const step = reduced ? 1 : dt / 0.6
    mdEyes.current = target > mdEyes.current ? Math.min(target, mdEyes.current + step) : Math.max(target, mdEyes.current - step * 2)
  })
  const roof = FLOOR_Y.PH
  const floors = [
    { desk: 'analyst' as const, y: FLOOR_Y['01'], from: 0.32, to: 0.47 },
    { desk: 'associate' as const, y: FLOOR_Y['02'], from: 0.46, to: 0.63 },
    { desk: 'vp' as const, y: FLOOR_Y['03'], from: 0.62, to: 0.8 },
  ]
  return (
    <group>
      {/* seen from behind, +x is screen-left: Analyst left, MD right */}
      <ValeFigure desk="analyst" position={[ROOF_VALES.xs[2], roof, ROOF_VALES.z]} range={ROOF_RANGE} reduced={reduced} />
      <ValeFigure desk="associate" position={[ROOF_VALES.xs[1], roof, ROOF_VALES.z]} range={ROOF_RANGE} reduced={reduced} />
      <ValeFigure desk="md" pose="rooftop" position={[ROOF_VALES.xs[0], roof, ROOF_VALES.z]} range={ROOF_RANGE} reduced={reduced} />
      <ShadowWhile from={0.16} to={0.33} position={[ROOF_VALES.xs[1], roof + 0.012, ROOF_VALES.z]} scale={[6.5, 2.4]} />
      {floors.map((f) => (
        <group key={f.desk}>
          <ValeFigure desk={f.desk} position={[2, f.y, faceAt(f.y) - 2]} rotation={[0, -0.12, 0]} reduced={reduced} />
          <ShadowWhile from={f.from} to={f.to} position={[2, f.y + 0.012, faceAt(f.y) - 2]} scale={2.6} />
        </group>
      ))}
      <ValeFigure desk="md" pose="penthouse" position={[...PENTHOUSE.md]} rotation={[0, Math.PI, 0]} eyes={mdEyes} range={PENT_RANGE} reduced={reduced} />
      {/* his reflection in the polished floor: the same figure mirrored under it (the slab is hollow, 2.2 m) */}
      <ValeFigure desk="md" pose="penthouse" position={[...PENTHOUSE.md]} rotation={[0, Math.PI, 0]} scale={[1, -1, 1]} eyes={mdEyes} range={PENT_RANGE} reduced={reduced} touchable={false} />
      <ShadowWhile from={0.79} to={1.01} position={[PENTHOUSE.md[0], PENTHOUSE.y + 0.012, PENTHOUSE.md[2]]} scale={2.8} />
    </group>
  )
}
