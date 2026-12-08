import { useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { DECK_TOP, FLOOR_VALE, FLOOR_Y, floorValeX, PENT_FLOOR_TOP, PENTHOUSE, ROOF_VALES } from './towerCamera'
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
 * The soft contact shadow under a Vale's feet: an ellipse of --void, dense at the centre, gone at the rim.
 * Static, built once: a ContactShadows pass mounted when a scene came into range created render targets and
 * compiled its depth and blur shaders mid-scroll (a hitch at each arrival), for a figure that barely moves.
 */
let footMat: THREE.MeshBasicMaterial | null = null
function footMaterial() {
  if (footMat) return footMat
  const n = 128
  const cv = document.createElement('canvas')
  cv.width = cv.height = n
  const g = cv.getContext('2d')!
  const grad = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.35, 'rgba(255,255,255,0.75)')
  grad.addColorStop(0.7, 'rgba(255,255,255,0.22)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, n, n)
  const alpha = new THREE.CanvasTexture(cv)
  footMat = new THREE.MeshBasicMaterial({ color: readTokenColor('--void'), alphaMap: alpha, transparent: true, opacity: 0.5, depthWrite: false })
  return footMat
}
const FOOT_GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)

function FootShadow({ at, size = [0.95, 0.62] }: { at: readonly [number, number, number]; size?: readonly [number, number] }) {
  return <mesh geometry={FOOT_GEO} material={footMaterial()} position={[at[0], at[1] + 0.003, at[2] + 0.03]} scale={[size[0], 1, size[1]]} renderOrder={1} />
}

/**
 * The cast, by rank. Rooftop (backs to the camera, at the railing, facing the river): Analyst, Associate, and
 * the MD with his hands joined behind his back. Each floor's Vale stands by its glass, turned to the cabin.
 * The summit penthouse: the MD at the south glass, facing the camera; his eyes open as t crosses 0.815.
 */
export default function TowerVales({ reduced }: { reduced: boolean }) {
  const mdEyes = useMemo(() => ({ current: 1 }), [])
  useFrame((_, dt) => {
    const t = towerState.t
    const target = t >= 0.815 ? 1 : t > 0.775 ? 0 : 1
    const step = reduced ? 1 : dt / 0.6
    mdEyes.current = target > mdEyes.current ? Math.min(target, mdEyes.current + step) : Math.max(target, mdEyes.current - step * 2)
  })
  // each figure stands on the top face of its floor (scripts/check-grounding.mjs: the soles are at y = 0)
  const roof = DECK_TOP
  const ph = PENT_FLOOR_TOP
  const trio = [
    { desk: 'analyst' as const, x: ROOF_VALES.xs[2] },
    { desk: 'associate' as const, x: ROOF_VALES.xs[1] },
    { desk: 'md' as const, x: ROOF_VALES.xs[0] },
  ]
  const floors = [
    { desk: 'analyst' as const, y: FLOOR_Y['01'], x: floorValeX('01') },
    { desk: 'associate' as const, y: FLOOR_Y['02'], x: floorValeX('02') },
    { desk: 'vp' as const, y: FLOOR_Y['03'], x: floorValeX('03') },
  ]
  return (
    <group>
      {/* seen from behind, +x is screen-left: Analyst left, MD right; each mirrored in the polished stone */}
      {trio.map((v) => (
        <group key={v.desk}>
          <ValeFigure desk={v.desk} pose={v.desk === 'md' ? 'rooftop' : 'stand'} position={[v.x, roof, ROOF_VALES.z]} range={ROOF_RANGE} reduced={reduced} />
          <ValeFigure desk={v.desk} pose={v.desk === 'md' ? 'rooftop' : 'stand'} position={[v.x, roof, ROOF_VALES.z]} scale={[1, -1, 1]} range={ROOF_RANGE} reduced={reduced} touchable={false} />
          <FootShadow at={[v.x, roof, ROOF_VALES.z]} />
        </group>
      ))}
      {floors.map((f) => (
        <group key={f.desk}>
          <ValeFigure desk={f.desk} position={[f.x, f.y, faceAt(f.y) - FLOOR_VALE.back]} rotation={[0, FLOOR_VALE.turn, 0]} reduced={reduced} />
          <FootShadow at={[f.x, f.y, faceAt(f.y) - FLOOR_VALE.back]} />
        </group>
      ))}
      <ValeFigure desk="md" pose="penthouse" position={[PENTHOUSE.md[0], ph, PENTHOUSE.md[2]]} rotation={[0, Math.PI, 0]} eyes={mdEyes} range={PENT_RANGE} reduced={reduced} />
      {/* his reflection in the polished floor: the same figure mirrored under it (the slab is hollow, 2.2 m) */}
      <ValeFigure desk="md" pose="penthouse" position={[PENTHOUSE.md[0], ph, PENTHOUSE.md[2]]} rotation={[0, Math.PI, 0]} scale={[1, -1, 1]} eyes={mdEyes} range={PENT_RANGE} reduced={reduced} touchable={false} />
      <FootShadow at={[PENTHOUSE.md[0], ph, PENTHOUSE.md[2]]} size={[0.85, 0.55]} />
    </group>
  )
}
