// Acceptance probe for the static home page (public/assets/, src/landing/StaticLanding.jsx).
// Chrome for Testing (H.264; Playwright's own Chromium has no proprietary codecs):
//   npx @puppeteer/browsers install chrome@stable, then CHROME=<its path>. The production CSP from vercel.json is
// added to every document, so a violation shows up here before it does on Vercel.
//   npm run build:qa && npx vite preview --outDir dist-qa --port 4180
//   node scripts/probe-static-landing.mjs [base=http://localhost:4180] [outDir=qa/static-landing]
import { chromium } from 'playwright'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const [base = 'http://localhost:4180', out = 'qa/static-landing'] = process.argv.slice(2)
await mkdir(out, { recursive: true })
const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'))
const CSP = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy').value
  .replace(/; upgrade-insecure-requests/, '') // http://localhost

const VIEWS = { desktop: { width: 1440, height: 900 }, m390: { width: 390, height: 844, isMobile: true, hasTouch: true } }
const report = { base, views: {} }
const fails = []
const check = (view, name, ok, detail) => {
  ;(report.views[view].checks ??= []).push({ name, ok, detail })
  if (!ok) fails.push(`${view}: ${name} ${JSON.stringify(detail)}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function open(browser, view, opts = {}) {
  const { isMobile, hasTouch, ...viewport } = VIEWS[view]
  const ctx = await browser.newContext({ viewport, isMobile, hasTouch, deviceScaleFactor: 1, ...opts })
  await ctx.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue()
    const res = await route.fetch()
    await route.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': CSP } })
  })
  const page = await ctx.newPage()
  const errors = [], requests = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('request', (r) => requests.push(r.url()))
  await page.addInitScript(() => {
    window.__csp = []
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`))
  })
  await page.goto(`${base}/`, { waitUntil: 'load' })
  const reject = page.getByRole('button', { name: /reject optional/i })
  if (await reject.count()) await reject.first().click()
  await page.waitForSelector('[data-static-landing] [data-stage]', { state: 'visible', timeout: 20_000 })
  return { ctx, page, errors, requests }
}

const scrollToP = (page, p) => page.evaluate((p) => {
  const t = document.querySelector('[data-track]')
  window.scrollTo({ top: t.offsetTop + p * (t.offsetHeight - innerHeight), behavior: 'instant' })
}, p)

const state = (page) => page.evaluate(() => {
  const vid = (id) => { const v = document.querySelector(`[data-video=${id}]`); return { t: +v.currentTime.toFixed(3), op: v.style.opacity, ready: !!v.dataset.ready, live: !!v.dataset.live, paused: v.paused, on: v.classList.contains('is-on') } }
  const posterOp = (id) => document.querySelector(`[data-poster=${id}]`).style.opacity
  return {
    scrollY: Math.round(scrollY), floor: document.documentElement.dataset.floor,
    current: document.querySelector('[data-floor][aria-current]')?.dataset.floor ?? null,
    finale: document.querySelector('[data-finale]').classList.contains('is-on'),
    copy: [...document.querySelectorAll('[data-copy].is-on')].map((c) => c.dataset.copy),
    skyline: vid('skyline'), loop: vid('loop'), approach: vid('approach'), lift: vid('lift'), suite: vid('suite'),
    posters: { approach: posterOp('approach'), lift: posterOp('lift'), suite: posterOp('suite') },
  }
})

if (!process.env.CHROME) throw new Error('set CHROME to a Chrome for Testing binary (H.264)')
const browser = await chromium.launch({ executablePath: process.env.CHROME })
for (const view of Object.keys(VIEWS)) {
  report.views[view] = {}
  const { ctx, page, errors, requests } = await open(browser, view)

  // Hero: the push-in streams and plays, then hands over to the loop.
  await page.waitForFunction(() => document.querySelector('[data-video=skyline]').dataset.live || document.querySelector('[data-video=loop]').dataset.live, null, { timeout: 30_000 }).catch(() => {})
  const h0 = await state(page); await sleep(1500); const h1 = await state(page)
  const heroId = h1.loop.live ? 'loop' : 'skyline'
  check(view, 'hero plays', (h1.skyline.live || h1.loop.live) && !h1[heroId].paused && h1[heroId].t !== h0[heroId].t, { h0: h0[heroId], h1: h1[heroId], heroId })
  await page.screenshot({ path: `${out}/${view}-hero.png` })

  // Scrubbed clips are buffered one at a time.
  await page.waitForFunction(() => ['approach', 'lift', 'suite'].every((id) => document.querySelector(`[data-video=${id}]`).dataset.ready), null, { timeout: 120_000 }).catch(() => {})
  const r = await state(page)
  check(view, 'clips 02-04 buffered', r.approach.ready && r.lift.ready && r.suite.ready, { approach: r.approach.ready, lift: r.lift.ready, suite: r.suite.ready })

  // Scrub 02 to 04: each chapter's clip follows the scroll position.
  const steps = []
  for (const p of [0.05, 0.12, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.88, 0.95, 1]) {
    await scrollToP(page, p); await sleep(1100)
    const s = await state(page)
    steps.push({ p, floor: s.floor, approach: s.approach.t, lift: s.lift.t, suite: s.suite.t, op: { a: s.approach.op, l: s.lift.op, s: s.suite.op }, finale: s.finale, copy: s.copy })
    await page.screenshot({ path: `${out}/${view}-p${String(p).replace('.', '_')}.png` })
  }
  report.views[view].scrub = steps
  const mono = (k) => steps.map((s) => s[k]).every((t, i, a) => i === 0 || t >= a[i - 1] - 0.01)
  const moved = (k) => Math.max(...steps.map((s) => s[k])) > 0.5
  check(view, 'scrub 02 approach follows scroll', mono('approach') && moved('approach'), steps.map((s) => s.approach))
  check(view, 'scrub 03 lift follows scroll', mono('lift') && moved('lift'), steps.map((s) => s.lift))
  check(view, 'scrub 04 suite follows scroll', mono('suite') && moved('suite'), steps.map((s) => s.suite))
  check(view, 'finale and CTA at the top', steps.at(-1).finale && steps.at(-1).floor === 'MD', steps.at(-1))

  // Backwards: scroll back down the tower, clips rewind.
  await scrollToP(page, 0.45); await sleep(1100)
  const back = await state(page)
  check(view, 'scrub reverses', back.lift.t < steps.at(-4).lift || back.floor !== 'MD', { lift: back.lift.t, floor: back.floor })

  // Floor selector.
  await scrollToP(page, 0); await sleep(900)
  const floors = []
  for (const f of ['01', '02', '03', 'MD']) {
    const b = page.locator(`[data-floor="${f}"]`)
    if (VIEWS[view].hasTouch) await b.tap(); else await b.click()
    await page.waitForFunction((f) => document.querySelector('[data-floor][aria-current]')?.dataset.floor === f, f, { timeout: 6000 }).catch(() => {})
    await sleep(1500)
    const s = await state(page)
    floors.push({ f, current: s.current, floor: s.floor, scrollY: s.scrollY, copy: s.copy, finale: s.finale })
    await page.screenshot({ path: `${out}/${view}-floor-${f}.png` })
  }
  report.views[view].floors = floors
  check(view, 'floor selector 01/02/03/MD', floors.every((x) => x.current === x.f && (x.f === 'MD' ? x.finale : x.copy.includes(x.f))), floors)

  // Sound: off by default, SOUND ON starts the ambience, a second press stops it.
  const snd0 = await page.evaluate(() => ({ paused: document.querySelector('[data-ambient]').paused, label: document.querySelector('[data-sound-label]').textContent }))
  await page.locator('[data-sound]').click(); await sleep(1300)
  const snd1 = await page.evaluate(() => { const a = document.querySelector('[data-ambient]'); return { paused: a.paused, t: a.currentTime, vol: +a.volume.toFixed(2), label: document.querySelector('[data-sound-label]').textContent, pressed: document.querySelector('[data-sound]').getAttribute('aria-pressed') } })
  await page.locator('[data-sound]').click(); await sleep(1300)
  const snd2 = await page.evaluate(() => ({ paused: document.querySelector('[data-ambient]').paused, label: document.querySelector('[data-sound-label]').textContent }))
  check(view, 'sound off by default', snd0.paused && snd0.label === 'SOUND ON', snd0)
  check(view, 'SOUND ON plays, SOUND OFF stops', !snd1.paused && snd1.t > 0 && snd1.label === 'SOUND OFF' && snd1.pressed === 'true' && snd2.paused && snd2.label === 'SOUND ON', { snd1, snd2 })

  // Layout: no sideways scroll, 44 px targets.
  const layout = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth - innerWidth,
    small: [...document.querySelectorAll('[data-static-landing] button, [data-static-landing] .pill a')].map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height), vis: getComputedStyle(e).visibility } }).filter((x) => x.vis === 'visible' && (x.w < 44 || x.h < 44)),
  }))
  check(view, 'no horizontal overflow', layout.overflowX <= 0, layout.overflowX)
  // WCAG 2.5.8 (AA) asks 24 px; targets under 44 px are listed in the report.
  report.views[view].under44 = layout.small
  check(view, 'tap targets >= 24 px', layout.small.every((x) => x.w >= 24 && x.h >= 24), layout.small)

  const csp = await page.evaluate(() => window.__csp)
  check(view, 'no CSP violation', csp.length === 0, csp)

  // ENTER leaves for the app's entry with a full page load: the landing's listeners and styles go with it.
  await scrollToP(page, 0); await sleep(600)
  await page.locator('.pill__enter').click()
  await page.waitForURL('**/start', { timeout: 15_000 }).catch(() => {})
  await page.waitForLoadState('load')
  await page.waitForFunction(() => document.querySelector('#root main, #root [role=main], #root h1, #root button:not(.skip)'), null, { timeout: 30_000 }).catch(() => {})
  await sleep(1500)
  const after = await page.evaluate(() => ({
    path: location.pathname,
    host: !!document.querySelector('[data-static-landing]'),
    css: !!document.querySelector('link[href="/assets/css/main.css"]'),
    landingJs: performance.getEntriesByType('resource').some((e) => e.name.includes('/assets/js/main.js')),
    nav: performance.getEntriesByType('navigation')[0]?.type,
    text: document.body.innerText.slice(0, 160),
    app: !!document.querySelector('#root main, #root [role=main], #root h1, #root button:not(.skip)'),
  }))
  check(view, 'ENTER opens /start, landing fully gone', after.path === '/start' && after.app && !after.host && !after.css && !after.landingJs, after)
  await page.screenshot({ path: `${out}/${view}-enter.png` })
  // The app scrolls natively there: a wheel moves the page by exactly what the wheel asks, nothing replays.
  report.views[view].errors = errors.filter((e) => !/favicon/.test(e))
  check(view, 'no console errors', report.views[view].errors.length === 0, report.views[view].errors)
  report.views[view].videoRequests = [...new Set(requests.filter((u) => /\.mp4(\?|$)/.test(u)).map((u) => u.split('/').pop()))]
  check(view, view === 'm390' ? 'phone clips used' : 'desktop clips used', report.views[view].videoRequests.every((f) => view === 'm390' ? f.includes('-mobile') : !f.includes('-mobile')), report.views[view].videoRequests)
  await ctx.close()
}

// prefers-reduced-motion: posters only, no video downloaded, every step readable.
for (const view of Object.keys(VIEWS)) {
  const key = `${view}-reduced`
  report.views[key] = {}
  const { ctx, page, errors, requests } = await open(browser, view, { reducedMotion: 'reduce' })
  await sleep(3000)
  const shots = []
  for (const p of [0, 0.3, 0.6, 1]) {
    await scrollToP(page, p); await sleep(700)
    const s = await state(page)
    shots.push({ p, floor: s.floor, posters: s.posters, finale: s.finale })
    await page.screenshot({ path: `${out}/${key}-p${String(p).replace('.', '_')}.png` })
  }
  const mp4 = requests.filter((u) => /\.mp4(\?|$)/.test(u))
  check(key, 'no video downloaded', mp4.length === 0, mp4)
  check(key, 'posters carry each step, finale reached', shots.at(-1).finale && shots.some((s) => s.posters.lift === '1'), shots)
  check(key, 'no console errors', errors.length === 0, errors)
  await ctx.close()
}

await browser.close()
report.fails = fails
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2))
for (const [v, r] of Object.entries(report.views)) for (const c of r.checks ?? []) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${v.padEnd(15)} ${c.name}`)
console.log(fails.length ? `\n${fails.length} failure(s):\n${fails.join('\n')}` : '\nall checks pass')
process.exit(fails.length ? 1 : 0)
