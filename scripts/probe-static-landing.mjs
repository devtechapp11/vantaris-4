// Acceptance probe for the static home page (public/assets/, src/landing/).
// Chrome for Testing (H.264; Playwright's own Chromium has no proprietary codecs):
//   npx @puppeteer/browsers install chrome@stable, then CHROME=<its path>.
// The production CSP from vercel.json is added to every document.
//   npm run build:qa && npx vite preview --outDir dist-qa --port 4180
//   CHROME=... node scripts/probe-static-landing.mjs [base=http://localhost:4180] [outDir=qa/static-landing]
import { chromium } from 'playwright'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const [base = 'http://localhost:4180', out = 'qa/static-landing'] = process.argv.slice(2)
await mkdir(out, { recursive: true })
const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'))
const CSP = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy').value.replace(/; upgrade-insecure-requests/, '')

// Expected prices: the plans seed in supabase/schema.sql (paise).
const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
const PRICES = Object.fromEntries([...schema.matchAll(/\('(\w+)_(monthly|yearly)',\s*'\w+',\s*'\w+',\s*(\d+),\s*'(\w+)'/g)].map((m) => [`${m[1]}_${m[2]}`, { amount: +m[3], currency: m[4] }]))
const inr = (paise) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(paise / 100)

const VIEWS = { desktop: { width: 1440, height: 810 }, m390: { width: 390, height: 844, isMobile: true, hasTouch: true } }
const FLOORS = { '01': { clip: 'office01', stop: 2 }, '02': { clip: 'office02', stop: 48 }, '03': { clip: 'office03', stop: 96 } }
const CLIPS = ['approach', 'lift', 'office01', 'office02', 'office03', 'suite']
const report = { base, views: {} }
const fails = []
const check = (view, name, ok, detail) => {
  report.views[view] ??= {}
  ;(report.views[view].checks ??= []).push({ name, ok, detail })
  if (!ok) fails.push(`${view}: ${name} ${JSON.stringify(detail)}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function open(browser, view, opts = {}) {
  const { isMobile, hasTouch, ...viewport } = VIEWS[view] ?? view
  const ctx = await browser.newContext({ viewport, isMobile, hasTouch, deviceScaleFactor: 1, ...opts })
  await ctx.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue()
    const res = await route.fetch()
    await route.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': CSP } })
  })
  const page = await ctx.newPage()
  const errors = [], requests = [], bad = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('request', (r) => requests.push(r.url()))
  page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.url()}`))
  await page.addInitScript(() => {
    window.__csp = []
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`))
  })
  await page.goto(`${base}/`, { waitUntil: 'load' })
  const reject = page.getByRole('button', { name: /reject optional/i })
  if (await reject.count()) await reject.first().click()
  await page.waitForSelector('[data-static-landing] [data-stage]', { state: 'visible', timeout: 20_000 })
  return { ctx, page, errors, requests, bad }
}

const shot = (page, path) => page.screenshot({ path, timeout: 60_000 }).catch((e) => console.log('screenshot', path, e.message.split('\n')[0]))
const scrollToP = (page, p) => page.evaluate((p) => {
  const t = document.querySelector('[data-track]')
  window.scrollTo({ top: t.offsetTop + p * (t.offsetHeight - innerHeight), behavior: 'instant' })
}, p)
const state = (page) => page.evaluate((CLIPS) => {
  const v = (id) => { const e = document.querySelector(`[data-video=${id}]`); return { t: +e.currentTime.toFixed(4), d: +e.duration.toFixed(4), op: e.style.opacity, seeking: e.seeking, ready: !!e.dataset.ready } }
  const t = document.querySelector('[data-track]')
  return {
    p: +((scrollY - t.offsetTop) / (t.offsetHeight - innerHeight)).toFixed(4),
    floor: document.documentElement.dataset.floor,
    current: document.querySelector('[data-floor][aria-current]')?.dataset.floor ?? null,
    card: document.querySelector('.card.is-on')?.dataset.card ?? null,
    finale: document.querySelector('[data-finale]').classList.contains('is-on'),
    stageTop: Math.round(document.querySelector('[data-stage]').getBoundingClientRect().top),
    ...Object.fromEntries(CLIPS.map((id) => [id, v(id)])),
  }
}, CLIPS)
const settled = (page) => page.waitForFunction((CLIPS) => CLIPS.every((id) => !document.querySelector(`[data-video=${id}]`).seeking), CLIPS, { timeout: 10_000 }).catch(() => {})

// Mean absolute difference (0-255) between two pictures (a poster, or a clip at an exact frame), both scaled to 192x108.
const frameDiff = (page, a, b) => page.evaluate(async ({ a, b }) => {
  const draw = async (spec) => {
    const c = document.createElement('canvas'); c.width = 192; c.height = 108
    const g = c.getContext('2d', { willReadFrequently: true })
    let src
    if (spec.video) {
      const v = document.querySelector(`[data-video=${spec.video}]`)
      const clone = document.createElement('video'); clone.muted = true; clone.preload = 'auto'; clone.src = v.currentSrc || v.src
      await new Promise((ok, ko) => { clone.onloadeddata = ok; clone.onerror = ko })
      clone.currentTime = (spec.frame + 0.25) / 24
      await new Promise((ok) => { clone.onseeked = ok })
      src = clone
    } else {
      src = new Image(); src.src = spec.img; await src.decode()
    }
    const w = src.videoWidth || src.naturalWidth, h = src.videoHeight || src.naturalHeight
    // `crop`: the centre of the picture at that aspect ratio, as object-fit: cover shows it (phone clips are 608x1080).
    const cw = spec.crop ? Math.min(w, h * spec.crop) : w
    g.drawImage(src, (w - cw) / 2, 0, cw, h, 0, 0, 192, 108)
    return g.getImageData(0, 0, 192, 108).data
  }
  const [x, y] = [await draw(a), await draw(b)]
  let s = 0
  for (let i = 0; i < x.length; i += 4) s += Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2])
  return +(s / (x.length / 4) / 3).toFixed(2)
}, { a, b })

if (!process.env.CHROME) throw new Error('set CHROME to a Chrome for Testing binary (H.264)')
const browser = await chromium.launch({ executablePath: process.env.CHROME })

for (const view of Object.keys(VIEWS)) {
  const { ctx, page, errors, requests, bad } = await open(browser, view)
  const phone = view !== 'desktop'

  // ---- Hero: right poster, fade on play, poster and first frame identical.
  const poster = await page.evaluate(() => document.querySelector('[data-poster=skyline] img').currentSrc)
  check(view, 'hero poster for this width', phone ? /plan-01-skyline\.(webp|jpg)$/.test(poster) : /plan-01-skyline-2560\.(webp|jpg)$/.test(poster), poster)
  await page.waitForFunction(() => document.querySelector('[data-video=skyline]').classList.contains('is-on') || document.querySelector('[data-video=loop]').dataset.live, null, { timeout: 30_000 }).catch(() => {})
  const fade = await page.evaluate(() => { const v = document.querySelector('[data-video=skyline]'); const cs = getComputedStyle(v); return { transition: `${cs.transitionProperty} ${cs.transitionDuration}`, playing: !v.paused, on: v.classList.contains('is-on') } })
  check(view, 'hero clip fades in over 1.2 s after play()', /opacity 1\.2s/.test(fade.transition) && fade.on, fade)
  const heroJump = await frameDiff(page, { img: poster, crop: phone ? 608 / 1080 : 0 }, { video: 'skyline', frame: 0 })
  check(view, 'no jump poster -> first frame (mean abs diff < 6)', heroJump < 6, heroJump)
  report.views[view].loopTransition = await page.evaluate(() => getComputedStyle(document.querySelector('[data-video=loop]')).transitionDuration)
  await shot(page, `${out}/${view}-hero.png`)

  // ---- Clips buffered one at a time, in reading order.
  await page.waitForFunction((CLIPS) => CLIPS.every((id) => document.querySelector(`[data-video=${id}]`).dataset.ready), CLIPS, { timeout: 240_000 }).catch(() => {})
  const order = requests.filter((u) => /\.mp4(\?|$)/.test(u)).map((u) => u.split('/').pop().replace(/(-mobile)?\.mp4.*/, ''))
  const want = ['plan-02-approach', 'plan-03-lift', 'plan-office-01-analyst', 'plan-office-02-associate', 'plan-office-03-vp', 'plan-04-suite']
  check(view, 'scrubbed clips load in reading order', JSON.stringify(order.filter((n) => !/plan-01/.test(n))) === JSON.stringify(want), order)
  check(view, phone ? 'phone clips used' : 'desktop clips used', requests.filter((u) => /\.mp4/.test(u)).every((u) => phone === /-mobile\.mp4/.test(u)), null)

  // ---- Cuts lift <-> office: frame-matched.
  for (const [f, { clip, stop }] of Object.entries(FLOORS)) {
    const d = await frameDiff(page, { video: 'lift', frame: stop }, { video: clip, frame: 0 })
    check(view, `no jump lift frame ${stop} <-> office ${f} first frame (mean abs diff < 6)`, d < 6, d)
  }

  // ---- Each office, mid-hold, going up then coming back down.
  const visit = async (dir, floors) => {
    for (const f of floors) {
      const b = page.locator(`[data-floor="${f}"]`)
      if (phone) await b.tap(); else await b.click()
      const { clip, stop } = FLOORS[f]
      await page.waitForFunction(({ clip }) => { const v = document.querySelector(`[data-video=${clip}]`); return v.currentTime > v.duration - 0.1 && !v.seeking }, { clip }, { timeout: 20_000 }).catch(() => {})
      await sleep(900); await settled(page)
      const s = await state(page)
      const lastFrame = (Math.round(s[clip].d * 24) - 1 + 0.25) / 24
      const liftAt = (stop + 0.25) / 24
      const ok = s.current === f && s.card === f && Math.abs(s[clip].t - lastFrame) < 0.03 && Math.abs(s.lift.t - liftAt) < 0.005 && s[clip].op === '1' && s.stageTop === 0
      check(view, `${dir}: office ${f} mid-hold (last frame, lift at ${(stop / 24).toFixed(3)} s, card ${f}, floor ${f})`, ok,
        { p: s.p, current: s.current, card: s.card, office: s[clip].t, lastFrame: +lastFrame.toFixed(4), lift: s.lift.t, liftAt: +liftAt.toFixed(4), op: s[clip].op, stageTop: s.stageTop })
      await shot(page, `${out}/${view}-${dir}-office-${f}.png`)
    }
  }
  await scrollToP(page, 0); await sleep(800)
  await visit('up', ['01', '02', '03'])
  const mdBtn = page.locator('[data-floor="MD"]')
  if (phone) await mdBtn.tap(); else await mdBtn.click()
  await page.waitForFunction(() => document.querySelector('[data-finale]').classList.contains('is-on'), null, { timeout: 15_000 }).catch(() => {})
  await sleep(1200)
  const md = await state(page)
  check(view, 'MD lands in the suite, finale shown', md.current === 'MD' && md.finale && md.card === null, { current: md.current, finale: md.finale, card: md.card })
  await shot(page, `${out}/${view}-md.png`)
  await visit('down', ['03', '02', '01'])

  // ---- Cards only while resting in an office: none mid-ride.
  const rides = []
  for (const p of [0.03, 0.27, 0.45, 0.62, 0.79]) { await scrollToP(page, p); await sleep(1300); const s = await state(page); rides.push([p, s.card, s.floor]) }
  report.views[view].cardsAt = rides

  // ---- Keyboard on the selector.
  await scrollToP(page, 0); await sleep(600)
  await page.locator('[data-floor="02"]').focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-floor][aria-current]')?.dataset.floor === '02', null, { timeout: 15_000 }).catch(() => {})
  const kb = await page.evaluate(() => ({ current: document.querySelector('[data-floor][aria-current]')?.dataset.floor, outline: getComputedStyle(document.activeElement).outlineStyle }))
  check(view, 'selector works from the keyboard, focus visible', kb.current === '02' && kb.outline !== 'none', kb)

  // ---- Tap targets and overflow in the scene.
  const layout = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth - innerWidth,
    floors: [...document.querySelectorAll('[data-floor]')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.floor, Math.round(r.width), Math.round(r.height)] }),
  }))
  check(view, 'no horizontal overflow (scene)', layout.overflowX <= 0, layout.overflowX)
  check(view, 'floor keys >= 44 px', layout.floors.every(([, w, h]) => w >= 44 && h >= 44), layout.floors)

  // ---- Below the suite: The Path, pricing, footer.
  await page.evaluate(() => document.querySelector('.lp-pricing').scrollIntoView({ behavior: 'instant' }))
  await page.waitForSelector('.lp-plan__name', { timeout: 15_000 })
  const read = () => page.evaluate(() => [...document.querySelectorAll('.lp-plan')].map((li) => {
    const r = li.getBoundingClientRect()
    return { name: li.querySelector('.lp-plan__name').textContent, shown: li.querySelector('.lp-plan__amount[data-on=true] b')?.textContent, box: [Math.round(r.height), Math.round(r.width)] }
  }))
  const monthly = await read()
  await page.getByRole('radio', { name: /annual/i }).click(); await sleep(400)
  const yearly = await read()
  const price = (name, i) => inr(PRICES[`${name.toLowerCase()}_${i}`].amount)
  check(view, 'monthly prices match supabase/schema.sql', monthly.every((x) => x.shown === price(x.name, 'monthly')), monthly.map((x) => [x.name, x.shown, price(x.name, 'monthly')]))
  check(view, 'annual prices match supabase/schema.sql', yearly.every((x) => x.shown === price(x.name, 'yearly')), yearly.map((x) => [x.name, x.shown, price(x.name, 'yearly')]))
  check(view, 'price switch keeps the layout', JSON.stringify(monthly.map((x) => x.box)) === JSON.stringify(yearly.map((x) => x.box)), { monthly: monthly.map((x) => x.box), yearly: yearly.map((x) => x.box) })
  await page.getByRole('radio', { name: /annual/i }).focus(); await page.keyboard.press('ArrowLeft'); await sleep(200)
  const kbToggle = await page.evaluate(() => ({ checked: document.querySelector('[role=radio][aria-checked=true]').textContent, focused: document.activeElement.textContent }))
  check(view, 'price switch from the keyboard (radiogroup)', /Monthly/.test(kbToggle.checked) && /Monthly/.test(kbToggle.focused), kbToggle)
  report.views[view].saveLabel = await page.evaluate(() => document.querySelector('.lp-toggle__save')?.textContent ?? null)
  await page.evaluate(() => document.querySelectorAll('.lp img').forEach((i) => (i.loading = 'eager')))
  for (const sel of ['.lp-path', '.lp-pricing', '.lp-foot']) {
    await page.evaluate((sel) => document.querySelector(sel).scrollIntoView({ behavior: 'instant' }), sel)
    await page.waitForFunction((sel) => [...document.querySelectorAll(`${sel} img`)].every((i) => i.complete && i.naturalWidth), sel, { timeout: 20_000 }).catch(() => {})
    await sleep(600)
    await (await page.$(sel)).screenshot({ path: `${out}/${view}-${sel.slice(4)}.png`, timeout: 60_000 }).catch((e) => console.log('screenshot', sel, e.message.split('\n')[0]))
  }
  const enters = await page.evaluate(() => [...document.querySelectorAll('[data-static-landing] a')].filter((a) => /enter/i.test(a.textContent)).map((a) => new URL(a.href).pathname))
  check(view, 'every ENTER goes to /start', enters.length >= 5 && enters.every((p) => p === '/start'), enters)
  const small = await page.evaluate(() => [...document.querySelectorAll('.lp p, .lp li, .card__line')].filter((e) => e.getClientRects().length && e.textContent.trim().length > 20 && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.textContent.slice(0, 30)))
  check(view, 'body text >= 16 px', small.length === 0, small)
  const overflowEnd = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  check(view, 'no horizontal overflow (whole page)', overflowEnd <= 0, overflowEnd)
  const csp = await page.evaluate(() => window.__csp)
  check(view, 'no CSP violation', csp.length === 0, csp)

  // ---- ENTER from the pill: /start with a full load, landing gone.
  await page.evaluate(() => window.scrollTo(0, 0)); await sleep(500)
  await page.locator('.pill__enter').click()
  await page.waitForURL('**/start', { timeout: 15_000 }).catch(() => {})
  await page.waitForFunction(() => document.querySelector('#root main, #root h1, #root button:not(.skip)'), null, { timeout: 30_000 }).catch(() => {})
  const after = await page.evaluate(() => ({ path: location.pathname, host: !!document.querySelector('[data-static-landing]'), css: !!document.querySelector('link[href="/assets/css/main.css"]') }))
  check(view, 'ENTER opens /start, landing fully gone', after.path === '/start' && !after.host && !after.css, after)

  report.views[view].errors = errors
  check(view, 'no console errors', errors.length === 0, errors)
  check(view, 'no 404 or other HTTP error', bad.length === 0, bad)
  await ctx.close()
}

// ---- 360 px: no sideways scroll anywhere on the page.
{
  const { ctx, page, errors } = await open(browser, { width: 360, height: 780, isMobile: true, hasTouch: true })
  const widths = []
  for (const p of [0, 0.3, 0.6, 1]) { await scrollToP(page, p); await sleep(400); widths.push(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) }
  await page.evaluate(() => document.querySelector('.lp-foot').scrollIntoView()); await sleep(800)
  widths.push(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
  check('m360', 'no horizontal overflow', widths.every((w) => w <= 0), widths)
  check('m360', 'no console errors', errors.length === 0, errors)
  await ctx.close()
}

// ---- prefers-reduced-motion: posters only, no video downloaded.
for (const view of Object.keys(VIEWS)) {
  const key = `${view}-reduced`
  const { ctx, page, errors, requests } = await open(browser, view, { reducedMotion: 'reduce' })
  await sleep(2500)
  for (const p of [0, 0.3, 0.6, 1]) { await scrollToP(page, p); await sleep(600); await shot(page, `${out}/${key}-p${String(p).replace('.', '_')}.png`) }
  const mp4 = requests.filter((u) => /\.mp4(\?|$)/.test(u))
  check(key, 'no video downloaded', mp4.length === 0, mp4)
  check(key, 'no console errors', errors.length === 0, errors)
  await ctx.close()
}

await browser.close()
report.fails = fails
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2))
for (const [v, r] of Object.entries(report.views)) for (const c of r.checks ?? []) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${v.padEnd(15)} ${c.name}`)
console.log(fails.length ? `\n${fails.length} failure(s):\n${fails.join('\n')}` : '\nall checks pass')
process.exit(fails.length ? 1 : 0)
