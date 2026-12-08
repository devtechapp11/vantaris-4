import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Lenis from 'lenis'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { SplitText } from 'gsap/SplitText'
import Logo from '../components/Logo'
import LegalLinks from '../components/LegalLinks'
import { useApp } from '../app/AppContext'
import { usePrefs } from '../app/prefs'
import { useMeta } from '../app/useMeta'
import { usePlans } from '../app/usePlans'
import { savePlanIntent } from '../app/planIntent'
import { money } from '../lib/format'
import { BRAND } from '../lib/config'
import { fieldBus } from '../fx/field/fieldBus'
import { isLowPower } from '../vale/lowPower'
import { siteSound } from '../vale/siteSound'
import { valeMidas } from '../vale/valeMidas'
import FirstDealCard, { PENDING_KEY } from '../onboarding/FirstDealCard'
import { FIRST_DEAL_TICKET } from '../onboarding/firstDeal'
import { saveState } from '../onboarding/machine'
import { ACTS, CRASH_AT, createTowerTimeline, towerState, type ActId } from './towerTimeline'
import { LENIS_LERP, WHEEL_MULTIPLIER } from './towerFeel'
import { SplitFlap, type Floor } from './SplitFlap'
import { towerFrame, towerLive } from './towerLive'
import { rememberedSound, rememberSound, towerSound } from './towerSound'
import { ArrowIcon, CheckIcon, ChronoIcon, CrosshairIcon, StarIcon } from './icons'
import './split-flap.css'
import './tower.css'

gsap.registerPlugin(ScrollTrigger, SplitText)

// The canvas, the city, the tower and the post-processing: one lazy chunk, never in the app's initial JS.
const TowerScene = lazy(() => import('./TowerScene'))

const DEV_JUMP = import.meta.env.VITE_DEV_ROUTES === '1'

/** HUD copy: an over-title and a line, set as two lines (no middle dots, no slashes). */
type ActUi = { kicker: string; line: string; prompt: string; floor: Floor | null }
const ACT_UI: Record<ActId, ActUi> = {
  skyline: { kicker: 'VANTARIS TOWER', line: '40.7128° N, GOLDEN HOUR', prompt: 'SCROLL TO ASCEND', floor: null },
  reveal: { kicker: 'VANTARIS TOWER', line: 'ELEVATION 180 M', prompt: 'SCROLL TO ASCEND', floor: null },
  dive: { kicker: 'APPROACH', line: 'TOWER 600 M', prompt: 'SCROLL TO ASCEND', floor: null },
  rooftop: { kicker: 'ROOFTOP DECK', line: 'ELEVATION 600 M', prompt: 'SCROLL TO DESCEND', floor: 'MD' },
  elevator: { kicker: 'PANORAMIC ELEVATOR', line: 'THREE TRADING FLOORS', prompt: 'SCROLL TO DESCEND', floor: null },
  analyst: { kicker: 'FLOOR 01', line: 'ANALYST', prompt: 'SCROLL TO RISE', floor: '01' },
  associate: { kicker: 'FLOOR 02', line: 'ASSOCIATE', prompt: 'SCROLL TO RISE', floor: '02' },
  vp: { kicker: 'FLOOR 03', line: 'VICE PRESIDENT', prompt: 'SCROLL TO RISE', floor: '03' },
  penthouse: { kicker: 'SUMMIT PENTHOUSE', line: 'MANAGING DIRECTOR', prompt: 'SUMMIT', floor: 'MD' },
}
const FLOORS: Floor[] = ['01', '02', '03', 'MD']
/** Where a floor marker takes the elevator. */
const FLOOR_ACT: Record<Floor, ActId> = { '01': 'analyst', '02': 'associate', '03': 'vp', MD: 'penthouse' }
/** While the cabin moves, no card: the ride is the shot. */
const RIDES = [[0.39, 0.465], [0.545, 0.575], [0.65, 0.68], [0.755, 0.82]] as const
const FLOOR_NAME: Record<Floor, string> = { '01': 'Floor 01, Analyst', '02': 'Floor 02, Associate', '03': 'Floor 03, Vice President', MD: 'Summit penthouse, Managing Director' }
/** Width is rank (titles of 40 px and more only). */
const RANK = {
  analyst: { stretch: '62%', weight: 520, track: '0.005em' },
  associate: { stretch: '85%', weight: 560, track: '0' },
  vp: { stretch: '105%', weight: 600, track: '-0.005em' },
  md: { stretch: '125%', weight: 640, track: '-0.01em' },
} as const
type Rank = keyof typeof RANK
const rankStyle = (r: Rank) => ({ fontStretch: RANK[r].stretch, fontWeight: RANK[r].weight, letterSpacing: RANK[r].track })

/**
 * The scroll span (t) over which a card's content travels from its top to its end: the floors' holds and the
 * penthouse's last approach. Outside it, the card rests at its top or its end.
 */
const SCROLLERS: Partial<Record<ActId, readonly [number, number]>> = {
  analyst: [0.47, 0.54],
  associate: [0.58, 0.645],
  vp: [0.685, 0.75],
  penthouse: [0.85, 0.98],
}
const THREE_CLAMP = (x: number) => Math.min(1, Math.max(0, x))

/** Which act's DOM is on screen at t: nothing over the opening shot, the manifesto from 3.5 % to the crash zoom
 *  (8.5 %), nothing while the camera flies to the terrace or rides the cabin. */
function panelAt(t: number): ActId | null {
  if (t < 0.035) return null
  if (t < CRASH_AT) return 'reveal' // leaves as the crash zoom starts
  if (t < 0.095) return null
  if (t >= 0.18 && t < 0.2) return null
  for (const [a, b] of RIDES) if (t >= a && t < b) return null
  let cur: ActId = 'dive'
  for (const a of ACTS) if (t >= a.at - 0.001) cur = a.id
  return cur
}

type Played = { seconds: number } | null
type Nav = { go: (id: ActId) => void; enter: () => void }

function useNoGlass() {
  const [poster] = useState(() => {
    if (typeof window === 'undefined') return true
    try {
      return !document.createElement('canvas').getContext('webgl2')
    } catch {
      return true
    }
  })
  return poster
}

/**
 * The landing: « Vantaris Tower, NYC skyline ». A fixed 3D scene driven by one scroll timeline (840 vh), four
 * acts (the skyline, the rooftop, the elevator past the three trading floors, the penthouse) of real DOM text over it, the permanent HUD (nav pill, caption, scroll prompt, split-flap,
 * sound pill). Reduced motion, no WebGL2 or a device that can't keep up: the same text over still posters.
 */
export default function TowerLanding() {
  const prefs = usePrefs() as { reduceMotion?: boolean }
  const [osReduced] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  const noGl2 = useNoGlass()
  const [degraded, setDegraded] = useState(false)
  // A mid-scroll fall back to the posters keeps the reader on the act they were reading.
  const [resumeAt, setResumeAt] = useState<ActId | null>(null)
  const poster = osReduced || Boolean(prefs.reduceMotion) || noGl2 || degraded
  const navigate = useNavigate()
  const { session } = useApp() as unknown as { session: unknown }
  ;(useMeta as (o: { path: string; description: string }) => void)({ path: '/', description: 'The gamified elite finance & M&A training grounds. Climb the tower, close the deals.' })
  // Runs after useMeta's effect: the landing's title uses an em dash, the app's default a colon.
  useEffect(() => {
    const title = `${BRAND.name} — Don't study finance. Do finance.`
    document.title = title
    for (const sel of ['meta[property="og:title"]', 'meta[name="twitter:title"]']) document.head.querySelector(sel)?.setAttribute('content', title)
  }, [])

  useEffect(() => {
    fieldBus.setScene('landing')
    const play = valeMidas.play
    valeMidas.play = (fn) => siteSound.play(fn)
    return () => {
      fieldBus.setScene('app')
      valeMidas.play = play
      towerSound.stop()
    }
  }, [])

  const enter = useCallback(() => navigate(session ? '/app' : '/start'), [navigate, session])
  const [played, setPlayed] = useState<Played>(null)

  return poster ? (
    <PosterLanding enter={enter} played={played} setPlayed={setPlayed} resumeAt={resumeAt} />
  ) : (
    <LiveLanding enter={enter} played={played} setPlayed={setPlayed} onDegrade={() => {
      setResumeAt(towerState.act === 'skyline' ? null : towerState.act)
      setDegraded(true)
    }} />
  )
}

type LandingProps = { enter: () => void; played: Played; setPlayed: (p: Played) => void }

// QA builds only: ?perf=off keeps the live scene on a software renderer, which would always decline.
const PERF_OFF = (import.meta.env.DEV || import.meta.env.VITE_DEV_ROUTES === '1') && typeof location !== 'undefined' && /[?&]perf=off\b/.test(location.search)

function LiveLanding({ enter, played, setPlayed, onDegrade }: LandingProps & { onDegrade: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const [act, setAct] = useState<ActId>('skyline')
  const [panel, setPanel] = useState<ActId | null>(null)
  const [ready, setReady] = useState(false)
  const [lowPower] = useState(isLowPower)
  const jump = useMemo(() => {
    if (!DEV_JUMP) return null
    const v = new URLSearchParams(location.search).get('t')
    return v == null ? null : Math.min(1, Math.max(0, Number(v)))
  }, [])
  const ctl = useRef<{ lenis: Lenis; scrollToAct: (id: ActId) => number } | null>(null)

  useEffect(() => {
    const el = root.current
    if (!el) return undefined
    // Zero friction: the wheel always drives the tower. No element captures it (the cards and the plans don't
    // scroll on their own: their content follows the page, see SCROLLERS). A soft, velvet chain (towerCamera.ts):
    // Lenis (lerp 0.11; wheelMultiplier 0.62, so a macOS flick glides instead of jumping a floor) → the scroll's
    // raw progress (targetT) → t, damped every frame → the camera, damped and leashed to its path.
    const lenis = new Lenis({ autoRaf: false, lerp: LENIS_LERP, wheelMultiplier: WHEEL_MULTIPLIER, touchMultiplier: 1, gestureOrientation: 'vertical', smoothWheel: true, allowNestedScroll: false })
    lenis.on('scroll', ScrollTrigger.update)
    // One clock, in this order: the smoothed scroll, the timeline (synchronously, from Lenis's scroll event),
    // t's damp, then the scene's frame. Never two requestAnimationFrame loops racing each other.
    const tick = (time: number, deltaMs: number) => {
      lenis.raf(time * 1000)
      tl.step(deltaMs / 1000)
      towerFrame.render?.(time)
    }
    const tl = createTowerTimeline(el, (id) => {
      setAct(id)
      if (id === 'analyst' || id === 'associate' || id === 'vp' || id === 'penthouse') towerSound.ding()
    })
    gsap.ticker.add(tick)
    gsap.ticker.lagSmoothing(0)
    ctl.current = { lenis, scrollToAct: tl.scrollToAct }
    if (jump != null) {
      // On a label, its exact scroll position (plus a hair, so that act's own DOM is the one on screen).
      const label = ACTS.find((a) => Math.abs(a.at - jump) < 1e-6)
      const y = label ? tl.scrollToAct(label.id) + 4 : el.offsetTop + jump * (el.offsetHeight - innerHeight)
      lenis.scrollTo(y, { immediate: true, force: true })
      ScrollTrigger.update()
      tl.step(0, true)
    }
    return () => {
      tl.destroy()
      gsap.ticker.remove(tick)
      gsap.ticker.lagSmoothing(500, 33)
      lenis.destroy()
      ctl.current = null
      towerState.t = 0
      towerState.targetT = 0
      towerState.act = 'skyline'
    }
  }, [jump])

  // What follows t continuously, on the same GSAP tick as the scroll and the scene (registered after them):
  // which panel is up (React state only when it changes), the crash sound, the ambience, and the cards' content.
  useEffect(() => {
    let lastT = towerState.t
    let lastPanel: ActId | null | undefined
    const scrollers = new Map<ActId, HTMLElement | null>()
    const loop = () => {
      const t = towerState.t
      const p = panelAt(t)
      if (p !== lastPanel) {
        lastPanel = p
        setPanel(p)
      }
      if (t !== lastT) {
        if (lastT < CRASH_AT && t >= CRASH_AT) towerSound.crash()
        // a card taller than its sheet: its content follows the page's scroll (it never scrolls on its own,
        // so the wheel and the finger are never caught by it). Written only when the scroll moved, so keyboard
        // focus can still bring a button into view.
        const span = p ? SCROLLERS[p] : undefined
        if (p && span) {
          if (!scrollers.has(p)) scrollers.set(p, root.current?.querySelector<HTMLElement>(`[data-act="${p}"] .tw-floor, [data-act="${p}"] .tw-ph`) ?? null)
          const el = scrollers.get(p)
          const room = el ? el.scrollHeight - el.clientHeight : 0
          if (el && room > 1) {
            const y = Math.round(room * THREE_CLAMP((t - span[0]) / (span[1] - span[0])))
            if (Math.abs(el.scrollTop - y) >= 1) el.scrollTop = y
          }
        }
      }
      lastT = t
      towerSound.update({ rooftop: towerState.act === 'rooftop', cabinSpeed: towerLive.cabinSpeed })
    }
    gsap.ticker.add(loop)
    return () => gsap.ticker.remove(loop)
  }, [])

  const go = useCallback((id: ActId) => {
    const c = ctl.current
    // the elevator glides there: a long ease, the camera follows the scroll (and its own damping)
    if (c) c.lenis.scrollTo(c.scrollToAct(id) + 4, { duration: 2.2, easing: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2) })
  }, [])
  const nav = useMemo<Nav>(() => ({ go, enter }), [go, enter])
  const ui = ACT_UI[act]
  // the canvas never re-renders with the page: stable callbacks (the latest onDegrade, read through a ref)
  const degrade = useRef(onDegrade)
  useLayoutEffect(() => {
    degrade.current = onDegrade
  }, [onDegrade])
  const onPoster = useCallback(() => degrade.current(), [])
  const onSceneReady = useCallback(() => {
    setReady(true)
    ScrollTrigger.refresh() // the lazy scene and its fonts can move the layout the trigger measured
  }, [])

  return (
    // 840 vh (720 on phones, tower.css): a dense, linear track (ease 'none'), every millimetre of trackpad
    // advances the climb the same amount
    <div ref={root} className="tw tw--live tw-track">
      <TowerGlassFilter />
      <a href="#tw-plans" className="tw-skip" onClick={(e) => { e.preventDefault(); go('penthouse'); document.getElementById('tw-plans-title')?.focus() }}>Skip to plans</a>
      <Suspense fallback={null}>
        <TowerScene mode="live" monitor={jump == null && !PERF_OFF} lowPower={lowPower} reduced={false} onReady={onSceneReady} onPoster={onPoster} />
      </Suspense>
      <div className={`tw-preloader ${ready ? 'is-gone' : ''}`} aria-hidden={ready}>
        <Logo size={30} />
      </div>
      <LiveNavPill nav={nav} />
      {act === 'dive' && <Viewfinder />}
      <main id="main" tabIndex={-1} className="tw-acts">
        <h1 className="visually-hidden">Vantaris: don't study finance. Do finance.</h1>
        <Panel act="reveal" on={panel === 'reveal'} className="tw-panel--reveal"><LiveReveal nav={nav} live on={panel === 'reveal'} /></Panel>
        <Panel act="dive" on={panel === 'dive'} className="tw-panel--dive"><LiveDive /></Panel>
        <Panel act="rooftop" on={panel === 'rooftop'} className="tw-panel--roof"><LiveRooftop live /></Panel>
        <Panel act="analyst" on={panel === 'analyst'} className="tw-panel--floor"><LiveFloorOne on={panel === 'analyst'} setPlayed={setPlayed} /></Panel>
        <Panel act="associate" on={panel === 'associate'} className="tw-panel--floor"><LiveFloorTwo on={panel === 'associate'} /></Panel>
        <Panel act="vp" on={panel === 'vp'} className="tw-panel--floor"><LiveFloorThree on={panel === 'vp'} /></Panel>
        <Panel act="penthouse" on={panel === 'penthouse'} className="tw-panel--ph"><LivePenthouse nav={nav} played={played} /></Panel>
      </main>
      <LiveHud ui={ui} act={act} nav={nav} />
    </div>
  )
}

/** The liquid refraction of the landing's glass (scale 18, Chromium only); the app's filter keeps its own. */
function TowerGlassFilter() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
      <filter id="vt-liquid-tower" x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency="0.008 0.012" numOctaves={2} seed={7} result="noise" />
        <feGaussianBlur in="noise" stdDeviation="2" result="soft" />
        <feDisplacementMap in="SourceGraphic" in2="soft" scale={18} xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </svg>
  )
}

function Panel({ act, on, className = '', children }: { act: ActId; on: boolean; className?: string; children: ReactNode }) {
  return (
    <section data-act={act} className={`tw-panel ${className} ${on ? 'is-on' : ''}`} aria-hidden={!on} inert={!on}>
      {children}
    </section>
  )
}

/* ---------- Permanent HUD ---------- */

/** The showcase's nav: the monogram and ENTER, nothing else (Path, Blitz, Vault and Rank live in the app). */
function NavPill({ nav }: { nav: Nav }) {
  return (
    <header className="tw-nav glass glass--liquid">
      <Link to="/" className="tw-nav-brand" aria-label={`${BRAND.name}, home`}>
        <Logo size={20} />
      </Link>
      <button type="button" className="tw-nav-enter" onClick={nav.enter}>Enter</button>
    </header>
  )
}

function SoundPill() {
  const on = useSyncExternalStore(siteSound.subscribe, siteSound.get, siteSound.get)
  const [wanted] = useState(rememberedSound)
  // A remembered ON needs a gesture before the browser lets the audio start.
  useEffect(() => {
    if (!wanted || siteSound.get()) return undefined
    const arm = () => siteSound.set(true)
    addEventListener('pointerdown', arm, { once: true })
    addEventListener('keydown', arm, { once: true })
    return () => {
      removeEventListener('pointerdown', arm)
      removeEventListener('keydown', arm)
    }
  }, [wanted])
  const shown = on || (wanted && !siteSound.get())
  return (
    <button
      type="button"
      className="tw-sound glass"
      aria-pressed={on}
      onClick={() => {
        const next = !on
        siteSound.set(next)
        rememberSound(next)
        if (!next) towerSound.stop()
      }}
    >
      {shown ? 'SOUND ON' : 'SOUND OFF'}
    </button>
  )
}

function Hud({ ui, act, nav }: { ui: ActUi; act: ActId; nav: Nav }) {
  const flapOn = act !== 'skyline' && act !== 'reveal' && act !== 'dive'
  return (
    <>
      <p className="tw-caption" aria-hidden="true">
        <span className="tw-caption-k">{ui.kicker}</span>
        <span>{ui.line}</span>
      </p>
      <div className="tw-prompt">
        <span className="tw-prompt-label" aria-hidden="true">{ui.prompt}</span>
        {/* the elevator's buttons: a click glides the cabin and the camera to that floor */}
        <nav className="tw-floors" aria-label="Elevator">
          {FLOORS.map((f) => (
            <button key={f} type="button" className={ui.floor === f ? 'is-here' : ''} aria-current={ui.floor === f ? 'location' : undefined} aria-label={FLOOR_NAME[f]} onClick={() => nav.go(FLOOR_ACT[f])}>
              {f}
            </button>
          ))}
        </nav>
      </div>
      <SoundPill />
      {flapOn && ui.floor && (
        <div className="tw-flap">
          <SplitFlap floor={ui.floor} onFlap={towerSound.flap} />
        </div>
      )}
    </>
  )
}

function Viewfinder() {
  return (
    <div className="tw-finder" aria-hidden="true">
      {['tl', 'tr', 'bl', 'br'].map((c) => (
        <svg key={c} className={`tw-finder-${c}`} width="44" height="44" viewBox="0 0 44 44" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square">
          <path d="M1 16V1h15" />
        </svg>
      ))}
      <CrosshairIcon size={28} className="tw-finder-center" />
    </div>
  )
}

/* ---------- Acts ---------- */

function Reveal({ nav, live = false, on = true }: { nav: Nav; live?: boolean; on?: boolean }) {
  const h1 = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!live || !on || !h1.current) return undefined
    const split = SplitText.create(h1.current, { type: 'lines', mask: 'lines' })
    const tw = gsap.from(split.lines, { yPercent: 110, duration: 0.9, ease: 'expo.out', stagger: 0.08 })
    return () => {
      tw.kill()
      split.revert()
    }
  }, [live, on])
  return (
    <div className="tw-reveal">
      <h2 ref={h1} className="tw-h1">
        <span className="tw-chrome tw-line">DON&apos;T STUDY FINANCE.</span>
        <span className="tw-chrome tw-line">DO FINANCE.</span>
      </h2>
      <p className="tw-lede">The gamified elite finance &amp; M&amp;A training grounds. Climb the tower, close the deals.</p>
      <div className="tw-ctas">
        <button type="button" className="btn btn--primary btn--lg tw-btn" onClick={() => nav.go('analyst')}>
          PLAY FIRST DEAL <ArrowIcon />
        </button>
        <button type="button" className="tw-btn tw-btn--glass glass" onClick={() => nav.go('dive')}>EXPLORE THE TOWER</button>
      </div>
    </div>
  )
}

const MODULES = [
  { name: 'DCF MODELING', line: 'Cash Flow & Discount Rates', path: 'M2 22 L12 18 L22 19 L32 12 L42 9 L52 4' },
  { name: 'LBO LEVERAGE', line: 'Debt Structuring & Returns', path: 'M2 6 L14 9 L26 13 L38 18 L52 22' },
  { name: 'M&A ADVISORY', line: 'Synergies & Accretion', path: 'M2 18 L16 18 L16 10 L30 10 L30 14 L52 6' },
  { name: 'COMPS & VALUATION', line: 'Multiples Analysis', path: 'M6 22 V12 M16 22 V8 M26 22 V14 M36 22 V6 M46 22 V11' },
  { name: '3 STATEMENTS', line: 'Core Financial Integration', path: 'M2 8 H52 M2 15 H40 M2 22 H46' },
]

function Dive() {
  return (
    <div className="tw-dive">
      <div className="tw-dive-copy">
        <h2 className="tw-h1 tw-h1--dive">
          <span className="tw-chrome tw-line">REAL DEAL LOGIC.</span>
          <span className="tw-chrome tw-line">FIVE MINUTES A DAY.</span>
        </h2>
        <p className="tw-lede">Deal-style cases, built like the real thing.</p>
      </div>
      <ul className="tw-modules" aria-label="Modules">
        {MODULES.map((m) => (
          <li key={m.name} className="tw-module glass glass--liquid">
            <svg viewBox="0 0 54 26" width="54" height="26" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden="true">
              <path d={m.path} />
            </svg>
            <p className="tw-module-name">{m.name}</p>
            <p className="tw-module-line">{m.line}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The live altimeter: written straight into the DOM on the page's tick (never React state during a scroll). */
function Elevation({ live }: { live: boolean }) {
  const out = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!live) return undefined
    let shown = NaN
    const tick = () => {
      const y = Math.round(towerLive.camY)
      if (y !== shown && out.current) {
        shown = y
        out.current.textContent = `ELEVATION ${y} M`
      }
    }
    gsap.ticker.add(tick)
    return () => gsap.ticker.remove(tick)
  }, [live])
  return (
    <p className="tw-bubble glass">
      <span className="tw-bubble-k">TOWER 600 M</span>
      <span ref={out}>ELEVATION {live ? Math.round(towerLive.camY) : 572} M</span>
    </p>
  )
}

function Rooftop({ live = false }: { live?: boolean }) {
  return (
    <div className="tw-roof">
      <h2 className="tw-rank-title">
        <span style={rankStyle('analyst')}>ANALYST TO</span>
        <span style={rankStyle('md')}>MANAGING DIRECTOR.</span>
      </h2>
      <p className="tw-card glass glass--liquid">Every deal you close earns your rank.</p>
      <Elevation live={live} />
    </div>
  )
}

/** A floor's glass card: the floor as an over-title, the desk's rank as the title, which widens to the rank as
 *  the cabin arrives (600 ms). */
function FloorCard({ rank, from, floor, title, sub, on, children }: { rank: Rank; from: Rank; floor: string; title: string; sub: string; on: boolean; children: ReactNode }) {
  return (
    <article className="tw-floor glass glass--liquid">
      <p className="tw-kicker">{floor}</p>
      <h2 className="tw-floor-title" style={rankStyle(on ? rank : from)}>{title}</h2>
      <p className="tw-floor-sub">{sub}</p>
      {children}
    </article>
  )
}

function FloorOne({ on, setPlayed }: { on: boolean; setPlayed: (p: Played) => void }) {
  const navigate = useNavigate()
  const wrap = useRef<HTMLDivElement>(null)
  const shownAt = useRef<number | null>(null)
  const [closedIn, setClosedIn] = useState<number | null>(null)
  useEffect(() => {
    if (on && shownAt.current == null) shownAt.current = performance.now()
  }, [on])
  // The visitor's real time, from the card's first appearance to the verdict.
  useEffect(() => {
    const el = wrap.current
    if (!el) return undefined
    const mo = new MutationObserver(() => {
      if (closedIn == null && shownAt.current != null && el.querySelector('.st-after')) {
        const s = (performance.now() - shownAt.current) / 1000
        setClosedIn(s)
        setPlayed({ seconds: s })
      }
    })
    mo.observe(el, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [closedIn, setPlayed])
  // Keys 1–3 pick an answer, Enter checks (the landing scrolls with every other key).
  useEffect(() => {
    if (!on) return undefined
    const key = (e: KeyboardEvent) => {
      const el = wrap.current
      if (!el || el.querySelector('.st-after')) return
      const n = Number(e.key)
      const choices = el.querySelectorAll<HTMLElement>('[data-choice-id]')
      if (n >= 1 && n <= choices.length) choices[n - 1]?.click()
      if (e.key === 'Enter') el.querySelector<HTMLButtonElement>('.st-cta')?.click()
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [on])
  return (
    <FloorCard rank="analyst" from="associate" floor="FLOOR 01" title="ANALYST" sub="YOUR FIRST DEAL IN 15 SECONDS" on={on}>
      <div ref={wrap} className="tw-deal">
        <FirstDealCard
          reduced={false}
          guest={false}
          sound={(fn) => siteSound.play(fn)}
          onClosed={(_xp, choice) => {
            // /start closes this answer on the server as a guest (the real XP) and skips its own awakening.
            try {
              sessionStorage.setItem(PENDING_KEY, choice)
            } catch {
              /* private mode: /start replays the deal */
            }
            saveState({ step: 'deal', startedAt: Date.now() })
            navigate('/start')
          }}
        />
        {closedIn != null && <p className="tw-closed"><ChronoIcon size={14} /> Closed in {closedIn.toFixed(1)} s</p>}
      </div>
    </FloorCard>
  )
}

const BLITZ = {
  title: 'LBO LEVERAGE SCENARIO',
  data: 'Target EBITDA: ₹50.0M | Entry Multiple: 8.0x | Senior Debt: 4.5x EBITDA',
  question: 'Calculate the Sponsor Equity Required:',
  options: ['₹225.0M', '₹175.0M', '₹200.0M', '₹150.0M'],
  // EV = 50 × 8 = 400; debt = 4.5 × 50 = 225; equity = 400 − 225 = 175.
  answer: '₹175.0M',
  why: 'Enterprise value ₹400.0M (₹50.0M × 8.0x) minus ₹225.0M of senior debt (4.5x) leaves ₹175.0M of sponsor equity.',
}
const BLITZ_SECONDS = 60

function FloorTwo({ on }: { on: boolean }) {
  const [state, setState] = useState<'idle' | 'run' | 'done'>('idle')
  const [left, setLeft] = useState(BLITZ_SECONDS)
  const [pick, setPick] = useState<string | null>(null)
  useEffect(() => {
    if (state !== 'run') return undefined
    const end = performance.now() + left * 1000
    const id = window.setInterval(() => {
      const s = Math.max(0, (end - performance.now()) / 1000)
      setLeft(s)
      if (s <= 0) setState('done')
    }, 100)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])
  const R = 26
  const C = 2 * Math.PI * R
  const answered = (o: string) => {
    if (state !== 'run') return
    setPick(o)
    setState('done')
    siteSound.play((s) => (o === BLITZ.answer ? s.correct(1) : s.wrong()))
  }
  return (
    <FloorCard rank="associate" from="analyst" floor="FLOOR 02" title="ASSOCIATE" sub="BLITZ MODE. 60 SECONDS, EVERY ANSWER COUNTS." on={on}>
      <div className="tw-blitz">
        <div className="tw-blitz-head">
          <span className="tw-tag">DEMO, NO XP</span>
          <svg className="tw-ring" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label={`${Math.ceil(left)} seconds left`}>
            <circle cx="32" cy="32" r={R} className="tw-ring-track" />
            <circle cx="32" cy="32" r={R} className="tw-ring-bar" strokeDasharray={C} strokeDashoffset={C * (1 - left / BLITZ_SECONDS)} transform="rotate(-90 32 32)" />
            <text x="32" y="37" textAnchor="middle" className="tw-ring-num">{Math.ceil(left)}</text>
          </svg>
        </div>
        <p className="tw-blitz-title">{BLITZ.title}</p>
        <p className="tw-blitz-data">{BLITZ.data}</p>
        <p className="tw-blitz-q">{BLITZ.question}</p>
        <div className="tw-blitz-options" role="group" aria-label="Answers">
          {BLITZ.options.map((o) => (
            <button
              key={o}
              type="button"
              className={`tw-opt ${state === 'done' && o === BLITZ.answer ? 'is-right' : ''} ${pick === o && o !== BLITZ.answer ? 'is-wrong' : ''}`}
              disabled={state !== 'run'}
              onClick={() => answered(o)}
            >
              {o}
              {state === 'done' && o === BLITZ.answer && <CheckIcon size={14} />}
            </button>
          ))}
        </div>
        {state === 'idle' && (
          <button type="button" className="btn btn--primary btn--md tw-btn" onClick={() => setState('run')}>
            <ChronoIcon size={16} /> START 60s
          </button>
        )}
        {state === 'done' && (
          <div className="tw-blitz-after" aria-live="polite">
            <p>{pick === BLITZ.answer ? 'Right.' : pick ? 'Not quite.' : 'Time.'} {BLITZ.why}</p>
            <p>
              Blitz runs 60 seconds of these. <Link to="/start" className="tw-link">Play it in the app.</Link>
            </p>
          </div>
        )}
      </div>
    </FloorCard>
  )
}

function FloorThree({ on }: { on: boolean }) {
  const { me } = useApp() as unknown as { me: { profile?: { points?: number } } | null }
  const xp = me?.profile?.points ?? 0
  return (
    <FloorCard rank="vp" from="associate" floor="FLOOR 03" title="VICE PRESIDENT" sub="VAULT AND RANK" on={on}>
      <p className="tw-floor-line">Every deal you close stays in your Vault.</p>
      <div className="tw-vault" aria-label="Vault preview">
        <figure>
          <svg viewBox="0 0 64 48" width="64" height="48" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden="true">
            <path d="M10 6h44v36l-5-3-5 3-5-3-5 3-5-3-5 3-5-3-4 3z" /><path d="M18 16h28M18 24h20M18 32h24" />
          </svg>
          <figcaption>DEAL TICKET<br /><span>SPECIMEN</span></figcaption>
        </figure>
        <figure>
          <svg viewBox="0 0 64 48" width="64" height="48" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden="true">
            <path d="M18 10h28v28H18z" /><path d="M18 10l8-6h28l-8 6M46 38l8-6V4" /><path d="M24 30l6-8 5 5 6-10" />
          </svg>
          <figcaption>DEAL TOY<br /><span>SPECIMEN</span></figcaption>
        </figure>
        <figure>
          <svg viewBox="0 0 64 48" width="64" height="48" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden="true">
            <circle cx="32" cy="24" r="17" /><circle cx="32" cy="24" r="11" /><StarIcon size={12} x={26} y={18} />
          </svg>
          <figcaption>SEAL<br /><span>SPECIMEN</span></figcaption>
        </figure>
      </div>
      <div className="tw-board" aria-label="Rank preview">
        <p className="tw-board-row"><span>YOU</span><span>{xp.toLocaleString('en-IN')} XP</span></p>
        <p className="tw-board-row tw-board-row--dim"><span>LEAGUE FORMING</span></p>
      </div>
    </FloorCard>
  )
}

type PlanRow = { id: string; tier: string; interval: string; amount: number; currency: string }
type TierRow = { id: string; name: string; tutor_daily_limit?: number | null }
type Cycle = 'monthly' | 'yearly'
const CTA: Record<string, string> = { core: 'START CORE', pro: 'UPGRADE TO PRO', elite: 'GO ELITE' }
/** Three short lines per plan, no repeats (the full comparison lives on /plans). The coach's cap is the tier's own. */
const PERKS: Record<string, (t: TierRow) => string[]> = {
  core: () => ['Unlimited daily deals', 'Analyst & Associate desks', 'Full step-by-step debriefs'],
  pro: (t) => ['Everything in Core', `Vale AI coach (${t.tutor_daily_limit ?? 40} msg/day)`, 'VP desks: M&A & restructuring'],
  elite: (t) => ['Everything in Pro', `Vale AI coach (${t.tutor_daily_limit ?? 300} msg/day)`, 'MD desk & Elite member card'],
}
function Plans() {
  const navigate = useNavigate()
  const { session } = useApp() as unknown as { session: unknown }
  const { data } = usePlans() as { data: { tiers: TierRow[]; plans: PlanRow[] } | null }
  const [cycle, setCycle] = useState<Cycle>('monthly')
  const tiers = (data?.tiers ?? []).filter((t) => t.id in CTA)
  if (!data) return <div className="tw-plans tw-plans--loading" aria-busy="true" />
  // the annual saving, as a whole percentage every tier at least reaches (4,990 for 12 × 499: 16 %)
  const savings = tiers.flatMap((t) => {
    const m = data.plans.find((p) => p.tier === t.id && p.interval === 'monthly')
    const y = data.plans.find((p) => p.tier === t.id && p.interval === 'yearly')
    return m && y && m.amount > 0 ? [Math.floor(((12 * m.amount - y.amount) / (12 * m.amount)) * 100)] : []
  })
  const save = savings.length ? Math.min(...savings) : 0
  const choose = (tier: string) => {
    savePlanIntent(tier, cycle) // /plans opens on this tier and this cycle, after the sign-up too
    if (session) navigate('/plans', { state: { highlight: tier, cycle } })
    else navigate(`/start?plan=${tier}&cycle=${cycle === 'yearly' ? 'annual' : 'monthly'}`)
  }
  return (
    <>
      <div className="tw-cycle glass" role="radiogroup" aria-label="Billing cycle" data-cycle={cycle}>
        <span className="tw-cycle-thumb" aria-hidden="true" />
        {(['monthly', 'yearly'] as const).map((c) => (
          <button key={c} type="button" role="radio" aria-checked={cycle === c} className="tw-cycle-opt" onClick={() => setCycle(c)}>
            {c === 'monthly' ? 'MONTHLY' : 'ANNUAL'}
            {c === 'yearly' && save > 0 && <span className="tw-cycle-save">SAVE {save}%</span>}
          </button>
        ))}
      </div>
      <div className="tw-plans">
        {tiers.map((t) => {
          const plan = data.plans.find((p) => p.tier === t.id && p.interval === cycle) ?? data.plans.find((p) => p.tier === t.id && p.interval === 'monthly')
          if (!plan) return null
          const yearly = plan.interval === 'yearly'
          const pro = t.id === 'pro'
          return (
            <article key={t.id} className={`tw-plan glass ${pro ? 'tw-plan--pro' : ''}`} aria-labelledby={`tw-plan-${t.id}`}>
              <div className="tw-plan-head">
                <h3 id={`tw-plan-${t.id}`} className="tw-plan-name">{t.name.toUpperCase()}</h3>
                {pro && <span className="tw-plan-badge">RECOMMENDED</span>}
              </div>
              {/* keyed by the cycle: the figure is replaced, with a short roll, on each switch */}
              <p className="tw-plan-price" key={plan.id} aria-live="polite">
                <span>{money(plan.amount, plan.currency)}</span> {yearly ? '/ yr' : '/ mo'}
              </p>
              <p className="tw-plan-billed">{yearly ? `${money(Math.round(plan.amount / 1200) * 100, plan.currency)} / mo billed annually` : 'Billed monthly'}</p>
              <ul className="tw-plan-perks">
                {(PERKS[t.id]?.(t) ?? []).map((f) => <li key={f}><CheckIcon size={14} /> {f}</li>)}
              </ul>
              <button type="button" className={`btn ${pro ? 'btn--primary' : 'btn--ghost'} btn--md tw-btn`} onClick={() => choose(t.id)}>
                {CTA[t.id]}
              </button>
            </article>
          )
        })}
      </div>
    </>
  )
}

function Ticket({ played, nav }: { played: Played; nav: Nav }) {
  const k = FIRST_DEAL_TICKET
  return (
    <div className="tw-printer" aria-label="Deal ticket">
      <div className="tw-printer-slot" aria-hidden="true" />
      <dl className="tw-ticket">
        <div><dt>{played ? 'DEAL' : 'SAMPLE TICKET'}</dt><dd>#{k.number}</dd></div>
        <div><dt>{k.type}</dt><dd>{k.value}</dd></div>
        {played && <div><dt>{k.status}</dt><dd>{played.seconds.toFixed(1)} S</dd></div>}
      </dl>
      <button type="button" className="btn btn--primary btn--lg tw-btn tw-ticket-cta" onClick={nav.enter}>
        START FREE <ArrowIcon />
      </button>
      {!played && (
        <button type="button" className="tw-link" onClick={() => nav.go('analyst')}>Or play the sample deal on Floor 01</button>
      )}
    </div>
  )
}

function Penthouse({ nav, played }: { nav: Nav; played: Played }) {
  return (
    <div className="tw-ph" id="tw-plans">
      <p className="tw-kicker">SUMMIT PENTHOUSE</p>
      <p className="tw-kicker tw-kicker--line">MANAGING DIRECTOR</p>
      <h2 id="tw-plans-title" className="tw-ph-title" style={rankStyle('md')} tabIndex={-1}>START FREE. UPGRADE WHEN YOU&apos;RE WINNING.</h2>
      <Plans />
      <p className="tw-ph-free">
        Cancel anytime. Payments by Razorpay, in rupees. <Link className="tw-link" to="/subscription-terms">Terms</Link>
      </p>
      <Ticket played={played} nav={nav} />
      <footer className="tw-foot">
        <p>© {new Date().getFullYear()} {BRAND.name}. Practice problems for education; not investment advice.</p>
        <LegalLinks />
      </footer>
    </div>
  )
}

/* ---------- Poster mode: no canvas, no Lenis, no snap ---------- */

const POSTER_ACTS: { id: Exclude<ActId, 'skyline' | 'elevator'>; img: number }[] = [
  { id: 'reveal', img: 1 }, { id: 'dive', img: 2 }, { id: 'rooftop', img: 3 }, { id: 'analyst', img: 4 },
  { id: 'associate', img: 5 }, { id: 'vp', img: 6 }, { id: 'penthouse', img: 7 },
]

function PosterLanding({ enter, played, setPlayed, resumeAt = null }: LandingProps & { resumeAt?: ActId | null }) {
  const [act, setAct] = useState<ActId>(resumeAt ?? 'reveal')
  const refs = useRef<Partial<Record<ActId, HTMLElement | null>>>({})
  useEffect(() => {
    if (resumeAt) refs.current[resumeAt]?.scrollIntoView({ block: 'start' })
  }, [resumeAt])
  useEffect(() => {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => e.isIntersecting && setAct((e.target as HTMLElement).dataset.act as ActId))
    }, { rootMargin: '-50% 0px -50% 0px' })
    Object.values(refs.current).forEach((el) => el && io.observe(el))
    return () => io.disconnect()
  }, [])
  const go = (id: ActId) => {
    const target = id === 'skyline' ? 'reveal' : id
    refs.current[target]?.scrollIntoView({ block: 'start' })
  }
  const nav: Nav = { go, enter }
  return (
    <div className="tw tw--poster">
      <div className="tw-posters" aria-hidden="true">
        {POSTER_ACTS.map((p) => (
          <div key={p.id} className={`tw-poster ${act === p.id ? 'is-on' : ''}`} style={{ backgroundImage: `url(/tower/act-${p.img}.webp)` }} />
        ))}
      </div>
      <a href="#tw-plans" className="tw-skip" onClick={(e) => { e.preventDefault(); go('penthouse'); document.getElementById('tw-plans-title')?.focus() }}>Skip to plans</a>
      <NavPill nav={nav} />
      <main id="main" tabIndex={-1} className="tw-sections">
        <h1 className="visually-hidden">Vantaris: don't study finance. Do finance.</h1>
        {POSTER_ACTS.map((p) => (
          <section key={p.id} ref={(el) => { refs.current[p.id] = el }} data-act={p.id} className={`tw-sec tw-sec--${p.id}`}>
            {p.id === 'reveal' && <Reveal nav={nav} />}
            {p.id === 'dive' && <Dive />}
            {p.id === 'rooftop' && <Rooftop />}
            {p.id === 'analyst' && <FloorOne on setPlayed={setPlayed} />}
            {p.id === 'associate' && <FloorTwo on />}
            {p.id === 'vp' && <FloorThree on />}
            {p.id === 'penthouse' && <Penthouse nav={nav} played={played} />}
          </section>
        ))}
      </main>
      <Hud ui={ACT_UI[act]} act={act} nav={nav} />
    </div>
  )
}

// The live page re-renders when an act or a panel changes (a few times per climb, never per frame); with stable
// props (nav, setPlayed, booleans) these skip that render.
const LiveNavPill = memo(NavPill)
const LiveHud = memo(Hud)
const LiveReveal = memo(Reveal)
const LiveDive = memo(Dive)
const LiveRooftop = memo(Rooftop)
const LiveFloorOne = memo(FloorOne)
const LiveFloorTwo = memo(FloorTwo)
const LiveFloorThree = memo(FloorThree)
const LivePenthouse = memo(Penthouse)
