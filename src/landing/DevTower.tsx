import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { ACTS, setTowerStateAt } from './towerTimeline'
import { isLowPower } from '../vale/lowPower'
import './tower.css'

const TowerScene = lazy(() => import('./TowerScene'))

/**
 * /dev/tower (dev and QA builds only): the scene at any t. ?t=<0–1> renders that position; &capture=1 keeps a
 * single canvas with a preserved drawing buffer, hides every control, freezes the motion and raises
 * window.__towerReady once the shaders are compiled and three frames are drawn (scripts/capture-tower.mjs).
 */
export default function DevTower() {
  const params = useMemo(() => new URLSearchParams(location.search), [])
  const capture = params.get('capture') === '1'
  const [t, setT] = useState(() => Math.min(1, Math.max(0, Number(params.get('t') ?? 0))))
  const [stats, setStats] = useState({ calls: 0, triangles: 0 })
  const [fps, setFps] = useState(0)
  const [lowPower] = useState(() => !capture && isLowPower())
  useEffect(() => {
    setTowerStateAt(t)
  }, [t])
  const frames = useRef({ n: 0, at: performance.now() })
  useEffect(() => {
    if (capture) return undefined
    let id = 0
    const loop = () => {
      const f = frames.current
      f.n += 1
      const now = performance.now()
      if (now - f.at >= 1000) {
        setFps(Math.round((f.n * 1000) / (now - f.at)))
        f.n = 0
        f.at = now
      }
      id = requestAnimationFrame(loop)
    }
    id = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(id)
  }, [capture])
  return (
    <div className="tw tw-dev">
      <Suspense fallback={null}>
        <TowerScene mode={capture ? 'capture' : 'dev'} lowPower={lowPower} reduced={capture} onStats={capture ? undefined : setStats} />
      </Suspense>
      {!capture && (
        <div className="tw-dev-panel glass">
          <label>
            t = {t.toFixed(3)}
            <input type="range" min={0} max={1} step={0.001} value={t} onChange={(e) => setT(Number(e.target.value))} />
          </label>
          <div className="tw-dev-acts">
            {ACTS.map((a) => <button key={a.id} type="button" onClick={() => setT(a.at)}>{a.id}</button>)}
          </div>
          <p>{fps} fps · {stats.calls} draw calls · {(stats.triangles / 1000).toFixed(0)}k triangles</p>
        </div>
      )}
    </div>
  )
}
