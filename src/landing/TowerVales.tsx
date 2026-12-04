import { useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import { FLOOR_Y, PENTHOUSE, ROOF_VALES } from './towerCamera'
import { VOLUMES } from './TowerModel'
import { towerState } from './towerTimeline'
import ValeFigure from './ValeFigure'

/** z of the south face of the volume holding a floor. */
const faceAt = (y: number) => (VOLUMES.find((v) => y >= v.y0 && y < v.y1)?.size ?? 46) / 2

/**
 * The cast, by rank. Rooftop (backs to the camera, at the railing, facing the far bank): Analyst, Associate,
 * and the MD with his hands joined behind his back. Each floor's Vale stands by its glass, facing the rail.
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
  const floor = (desk: 'analyst' | 'associate' | 'vp', y: number) => (
    <ValeFigure desk={desk} position={[2, y, faceAt(y) - 2]} rotation={[0, -0.12, 0]} reduced={reduced} />
  )
  return (
    <group>
      {/* seen from behind, +x is screen-left: Analyst left, MD right */}
      <ValeFigure desk="analyst" position={[ROOF_VALES.x, roof, ROOF_VALES.z]} reduced={reduced} />
      <ValeFigure desk="associate" position={[0, roof, ROOF_VALES.z]} reduced={reduced} />
      <ValeFigure desk="md" pose="behind" position={[-ROOF_VALES.x, roof, ROOF_VALES.z]} reduced={reduced} />
      {floor('analyst', FLOOR_Y['01'])}
      {floor('associate', FLOOR_Y['02'])}
      {floor('vp', FLOOR_Y['03'])}
      <ValeFigure desk="md" position={[...PENTHOUSE.md]} rotation={[0, Math.PI, 0]} eyes={mdEyes} reduced={reduced} />
    </group>
  )
}
