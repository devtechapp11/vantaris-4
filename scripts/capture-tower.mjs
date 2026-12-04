// Génère les images fixes de la landing depuis /dev/tower (route de dev, exclue du build de prod).
// Usage : npm run dev (dans un autre terminal), puis  node scripts/capture-tower.mjs [http://localhost:5173]
// Sorties : public/video/vantaris-tower-poster.webp (KF5), public/tower/act-1..7.webp (repli reduced-motion / sans WebGL),
//           public/og/vantaris-tower.jpg (1200 × 630, image de partage).
import { chromium } from 'playwright'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const base = process.argv[2] ?? 'http://localhost:5173'
const SHOTS = [
  { out: 'public/video/vantaris-tower-poster.webp', t: 0.84, w: 1920, h: 1080, type: 'image/webp', q: 0.82 },
  { out: 'public/tower/act-1.webp', t: 0.0, w: 1920, h: 1080, type: 'image/webp', q: 0.8 },
  { out: 'public/tower/act-2.webp', t: 0.12, w: 1920, h: 1080, type: 'image/webp', q: 0.8 },
  { out: 'public/tower/act-3.webp', t: 0.24, w: 1920, h: 1080, type: 'image/webp', q: 0.8 },
  { out: 'public/tower/act-4.webp', t: 0.36, w: 1920, h: 1080, type: 'image/webp', q: 0.8 },
  { out: 'public/tower/act-5.webp', t: 0.52, w: 1920, h: 1080, type: 'image/webp', q: 0.8 },
  { out: 'public/tower/act-6.webp', t: 0.68, w: 1920, h: 1080, type: 'image/webp', q: 0.8 },
  { out: 'public/tower/act-7.webp', t: 0.84, w: 1920, h: 1080, type: 'image/webp', q: 0.8 },
  { out: 'public/og/vantaris-tower.jpg', t: 0.84, w: 1200, h: 630, type: 'image/jpeg', q: 0.86 },
]

// WebGL2 sans GPU : SwiftShader (lent mais fidèle). Chrome ≥ 129 exige --enable-unsafe-swiftshader.
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
})
const errors = []
for (const s of SHOTS) {
  const page = await browser.newPage({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 1 })
  page.on('pageerror', (e) => errors.push(`${s.out}: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${s.out} console: ${m.text()}`)
  })
  await page.goto(`${base}/dev/tower?t=${s.t}&capture=1`, { waitUntil: 'networkidle' })
  await page.waitForFunction(() => window.__towerReady === true, null, { timeout: 120_000 })
  const dataUrl = await page.evaluate(
    ({ type, q }) => document.querySelector('.tw-canvas canvas').toDataURL(type, q),
    { type: s.type, q: s.q },
  )
  const prefix = `data:${s.type};base64,`
  if (!dataUrl.startsWith(prefix)) throw new Error(`${s.out} : le navigateur n'a pas encodé en ${s.type}`)
  await mkdir(dirname(s.out), { recursive: true })
  const buf = Buffer.from(dataUrl.slice(prefix.length), 'base64')
  await writeFile(s.out, buf)
  console.log(`✓ ${s.out} (${Math.round(buf.length / 1024)} Ko)`)
  await page.close()
}
await browser.close()
if (errors.length) {
  console.error(`✗ ${errors.length} erreur(s) navigateur :\n` + errors.join('\n'))
  process.exit(1)
}
