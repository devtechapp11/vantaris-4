// Trackpad micro-gesture test of the live landing (Playwright, real GPU when there is one).
//   node scripts/check-trackpad.mjs [base=http://localhost:4173]
//
// A macOS trackpad sends a stream of small wheel deltas. Per viewport (1440 px at DPR 2, a Retina MacBook; 375 px
// at DPR 3, a phone-width window), this sends gestures of 120 impulses of wheel(0, 35), 16 ms apart, until the
// penthouse (100 %; at most 24, the 1500vh track takes about 15), then one gesture back up, with the pointer resting over the cards and the plans (they must
// not catch the wheel). It records every requestAnimationFrame of the page and fails on:
//   - a frame interval over 32 ms while the page scrolls (a dropped frame pair: a visible hitch);
//   - scrollY going the wrong way, stalling for more than 6 frames under a live gesture, or jumping (a frame step
//     over 4× the median step);
//   - not reaching 100 %, a canvas drawn above its DPR cap (1.5, or 1.25 on small screens), the poster fallback,
//     or a page error.
import { chromium } from 'playwright'

const base = process.argv[2] ?? 'http://localhost:4173'
const VIEWS = [
  { name: '1440', width: 1440, height: 900, dpr: 2, cap: 1.5, pointer: [0.78, 0.5] },
  { name: '375', width: 375, height: 812, dpr: 3, cap: 1.25, pointer: [0.5, 0.72] },
]
const IMPULSE = 35
const PER_GESTURE = 120
const SPIKE_MS = 32

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] })
let failed = false
for (const v of VIEWS) {
  const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: v.dpr })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${base}/`, { waitUntil: 'networkidle' })
  // the preloader lifts once every shader is compiled and the first frames are drawn
  // 'attached': once lifted, the preloader fades out (hidden), it does not leave the DOM
  await page.waitForSelector('.tw-preloader.is-gone', { state: 'attached', timeout: 60_000 }).catch(() => errors.push('the preloader never lifted'))
  // the cursor is on the page before the hand goes to the trackpad (its first hover is not part of a scroll)
  await page.mouse.move(v.width * v.pointer[0], v.height * v.pointer[1])
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    const rec = { on: true, t: [], y: [] }
    window.__tp = rec
    const f = (now) => {
      rec.t.push(now)
      rec.y.push(scrollY)
      if (rec.on) requestAnimationFrame(f)
    }
    requestAnimationFrame(f)
  })
  const max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
  const marks = { downEnd: 0, upStart: 0 }
  let gestures = 0
  // down, gesture after gesture, until the penthouse
  while (gestures < 24 && (await page.evaluate(() => scrollY)) < max - 2) {
    for (let i = 0; i < PER_GESTURE; i++) {
      await page.mouse.wheel(0, IMPULSE)
      await page.waitForTimeout(16)
    }
    gestures++
  }
  await page.waitForTimeout(600) // Lenis lands
  marks.downEnd = await page.evaluate(() => window.__tp.t.length)
  const reached = await page.evaluate(() => scrollY)
  marks.upStart = marks.downEnd
  for (let i = 0; i < PER_GESTURE; i++) {
    await page.mouse.wheel(0, -IMPULSE)
    await page.waitForTimeout(16)
  }
  await page.waitForTimeout(600)
  const rec = await page.evaluate(() => {
    window.__tp.on = false
    const c = document.querySelector('.tw-canvas canvas')
    return { t: window.__tp.t, y: window.__tp.y, ratio: c ? c.width / c.clientWidth : 0, poster: !!document.querySelector('.tw--poster') }
  })
  await ctx.close()

  // frame intervals, only where the page was actually moving (the idle tail is not a scroll)
  const dt = []
  const dy = []
  for (let i = 1; i < rec.t.length; i++) {
    dy.push(rec.y[i] - rec.y[i - 1])
    if (rec.y[i] !== rec.y[i - 1] || rec.y[i - 1] !== rec.y[Math.max(0, i - 2)]) dt.push(rec.t[i] - rec.t[i - 1])
  }
  const sorted = [...dt].sort((a, b) => a - b)
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
  const spikes = dt.filter((x) => x > SPIKE_MS)
  const down = dy.slice(0, marks.downEnd - 1)
  const up = dy.slice(marks.upStart - 1)
  const steps = down.filter((d) => d > 0).sort((a, b) => a - b)
  const median = steps[Math.floor(steps.length / 2)] ?? 0
  const backward = down.filter((d) => d < -1).length + up.filter((d) => d > 1).length
  const jumps = down.filter((d) => d > Math.max(4 * median, 60)).length
  // the longest run of still frames during the down gestures, before the bottom
  let stall = 0
  let stallAt = 0
  let run = 0
  for (let i = 0; i < down.length; i++) {
    const atBottom = rec.y[i + 1] >= max - 2
    run = down[i] === 0 && !atBottom ? run + 1 : 0
    if (run > stall) {
      stall = run
      stallAt = rec.y[i + 1] / max
    }
  }
  const tail = 0.6 * 60 // the landing frames after the last gesture are still
  const problems = []
  if (spikes.length) problems.push(`${spikes.length} frame(s) over ${SPIKE_MS} ms (worst ${Math.max(...spikes).toFixed(1)} ms)`)
  if (reached < max - 2) problems.push(`stopped at ${((reached / max) * 100).toFixed(1)} %`)
  if (backward) problems.push(`${backward} frame(s) scrolled the wrong way`)
  if (jumps) problems.push(`${jumps} jump(s) over 4× the median step (${median.toFixed(1)} px)`)
  if (stall > 6 && stall < tail) problems.push(`a stall of ${stall} frames under a live gesture (at ${(stallAt * 100).toFixed(1)} %)`)
  if (rec.ratio > v.cap + 0.01) problems.push(`canvas drawn at DPR ${rec.ratio.toFixed(2)} (cap ${v.cap})`)
  if (rec.poster) problems.push('fell back to the posters')
  problems.push(...errors)
  console.log(
    `${v.name} px (DPR ${v.dpr}, canvas ${rec.ratio.toFixed(2)}): ${gestures} gesture(s) of ${PER_GESTURE} → ${((reached / max) * 100).toFixed(1)} %, ` +
      `${dt.length} frames, interval p50 ${pct(0.5).toFixed(1)} / p95 ${pct(0.95).toFixed(1)} / p99 ${pct(0.99).toFixed(1)} / max ${(sorted.at(-1) ?? 0).toFixed(1)} ms, ` +
      `step median ${median.toFixed(1)} px`,
  )
  // where along the climb the slow frames fall (10 % bins), for diagnosis
  const bins = new Array(10).fill(0)
  const all = new Array(10).fill(0)
  for (let i = 1; i < rec.t.length; i++) {
    const b = Math.min(9, Math.floor((rec.y[i] / max) * 10))
    all[b]++
    if (rec.t[i] - rec.t[i - 1] > SPIKE_MS) bins[b]++
  }
  if (spikes.length) {
    const at = []
    for (let i = 1; i < rec.t.length && at.length < 6; i++) if (rec.t[i] - rec.t[i - 1] > SPIKE_MS) at.push(`${((rec.y[i] / max) * 100).toFixed(1)}% (frame ${i}, ${(rec.t[i] - rec.t[i - 1]).toFixed(1)} ms)`)
    console.log(`  slow frames by position: ${bins.map((n, i) => `${i * 10}%:${n}/${all[i]}`).join(' ')}; first at ${at.join(', ')}`)
  }
  if (problems.length) {
    failed = true
    console.log(`  FAIL: ${problems.join('; ')}`)
  } else console.log('  ok: smooth, linear, untrapped, 100 % reached')
}
await browser.close()
process.exit(failed ? 1 : 0)
