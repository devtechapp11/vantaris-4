# Vantaris · V4 « Midas » progress

Memory file for the V4 execution (phases 4 → 12) on `redesign/vale-pitch`.
Re-read this after a context reset. Each phase: lint, typecheck, build (with
check-palette before and check-dist after), tests, a commit
`feat(vale-pitch): phase N — …`, a push. Never `main`, never `--force`, no
production deploy.

## Express audit (what really exists)

- **Routes** (`src/App.jsx`)
  - Signed out: `/`, `/welcome` (landing), `/signin`, `/signup`, `/forgot`, the legal pages, and `/dev/type` and `/dev/vale`.
  - Signed in: `/` is the Path (the spec's `/app`; `/app` is an alias from Phase 6), plus `/learn/:node`, `/blitz`, `/practice`, `/practice/:id`, `/ranking`, `/profile` and `/plans`.
  - Not yet onboarded: `/onboarding`.
  - The `/dev/*` pages exist only when `__DEV_PAGES__` is set, which is false in a Vercel production build (`VERCEL_ENV=production`).
- **npm scripts**
  - `lint` (oxlint), `typecheck` (`tsc --noEmit`), `build` (with check-palette before and check-dist after), `build:preview` (demo backend), `test`, `test:sql`, `test:functions`.
  - New in this run: `build:qa` and `shots`.
- **Prices**
  - Source of truth: the `public.plans` table, read with `api.getPlans()` and `usePlans()`. The demo backend mirrors it.
  - Core ₹499 / ₹4,990 a year, Pro ₹999 / ₹9,990, Elite ₹1,999 / ₹19,990 (amounts in paise). These match the brief, so nothing to report.
- **Supabase**
  - Exercises: `problems`, `problem_attempts` (one attempt per problem, server-side `submit_answer` RPC with `combo_run` and `combo_multiplier`), `exercise_pool` and `exercise_attempts` (generated deal cases, the `submit-answer` Edge Function).
  - Lessons: `path_progress` and `lesson_credits` (XP credited by the server per session).
  - Also: `review_items`, `skill_mastery` (Elo), `blitz_scores`, `points_ledger`, `profiles` (XP, streak, `streak_freezes`, timezone), `vault_caches`, `demo_credits`.
- **`ValeModel.tsx`**
  - Skin: one `MeshPhysicalMaterial` (`valeShape.makeValeMaterial`). Its existing `onBeforeCompile` paints the visor, the eyes and the mercury ripple, with cache key `vale-v1`.
  - Midas composes on top of it and never replaces it.
- **`SfxEngine`** (`src/lib/sfx/engine.ts`)
  - Existing: `unlock`, `plink`, `whoosh`, `tick`, `press`, `correct(combo)`, `wrong`, `comboUp`, `starImpact`, `promotion`, `printFeed`, `tear`, `stamp`, `holdStart`, `holdSet`, `holdStop`.
  - New: `combo(mult)`, `midasShimmer()` (returns its stop function) and `panned(pan, fn)`.
  - Muting is the app's `sound` preference. The site uses `siteSound`, which is off on every visit.
- **`valeBus`**: `react(mood, {gaze})`, `correct(tier)`, `wrong(el)`, and `state`, which is read every frame by the 3D Vale.
- **`haptics.ts`**: `haptics.fire(pattern)` and `HAPTIC`, which stay as they are. `haptic(cue)` is added with the brief's names.
- **Existing exercise engine** (`src/screens/Learn.jsx`)
  - Formats: choice, slider, compare, build (formula) and the Rapid Pair Match warm-up.
  - Lessons are graded on the client against content templates; the server credits XP once per session (`save_lesson`, `creditLesson`).
  - Combos already exist server-side, but with different thresholds: ×5 from 10 in a row.

## Phase 4 — Midas engine, combo sound, haptics, dress code ✅

- **Midas engine**
  - `src/vale/midas.ts`: the brief's code, two additions:
    - an optional `mask` (GLSL), so Vale's visor and eyes never turn;
    - `midasRun` and `GOLD_LINEAR` for the sparkles.
  - The gold `vec3` exists only in this file; `check-palette` fails if `0.766, 0.336` appears anywhere else.
  - `src/vale/valeMidas.ts`: the one switchboard for Touch, State and Gold (sound, haptics, `valeBus`, the outfit swap at the peak).
  - `Sparkles.tsx`: 200 surface samples (`MeshSurfaceSampler`), up to 40 flakes, gold mode only, none under reduced motion.
- **Combo sound and haptics**
  - `src/lib/sfx/combo.ts` (FM chords and the shimmer pad), plugged into `SfxEngine`.
  - `haptic(cue)` merged into `haptics.ts`; iOS has no `navigator.vibrate`, so it is a silent no-op there.
- **DOM Midas**: `src/lib/midas/midasTouch.ts` and `src/styles/midas.css`, imported once in `main.jsx`. New token `--prism-ring` (a closed prism ring with no transparent ends) is used for the edge.
- **Outfits** (`src/vale/outfits/`)
  - Built procedurally on Vale's real shape:
    - `garment()` builds a shell from the pebble function, lifted 3–7 %, with a front opening that varies down the body (V-neck, half-open zip);
    - extruded lapels and collar points, tubes for the tie, lanyard and zip, chrome trim.
  - Fabric: `MeshPhysicalMaterial` with sheen, roughness 0.85 and a procedural twill normal map (512², drawn once). All fabric is Midas-ready, so it turns gold at a promotion.
  - Registry: `outfitRegistry.ts` (`DESKS`, `DESK_WIDTH`, `deskOf(level)`, the `valeOutfit` store, `useOutfit()`). Each outfit is its own lazy chunk.
  - Silhouette test (8 px blur): the four desks stay apart.
    - Analyst: dark, high collar, a cup at the side.
    - Associate: light shirt.
    - VP: near-black blazer with a long light V.
    - MD: lighter charcoal suit, a darker waistcoat, a pocket square.
- **`/dev/vale`**: desk selector (Bare plus the four desks, with the label animating `font-stretch` to the desk width); Touch, State on/off, Gold and Promotion buttons (2.4 s, the outfit changes at the peak); a reduced-motion toggle; an FPS counter.
- **`scripts/shots.mjs`**
  - Runs against `npm run build:qa`, a preview-backend build served at `/` so deep links work: `npx vite preview --outDir dist-qa --port 4180`.
  - Signed-in routes are seeded with a local preview account.
  - It fails on any page or console error and on horizontal overflow.
  - `design/qa/` is git-ignored.

## Phase 5 — Exercise engine (4 formats) and server validation ✅

- **Shared contract**
  - `src/lib/exercises/schema.ts` (the brief's A6), copied by `scripts/sync-shared.mjs` to `supabase/functions/_shared/exercise-schema.ts`. The repo's convention is a generated copy with the zod import rewritten, not a `deno.json` mapping.
  - `src/lib/exercises/lesson.ts`, synced too: `buildLesson(skill, seed)` gives five items from the deterministic finance engine:
    - three multiple-choice questions, one formula build, one valuation slider, so at least one item is never multiple choice;
    - keys can be recomputed on the server from (template, seed);
    - the slider's target is the engine's exact answer, and its track is off-centre so the middle is never the answer;
    - a formula uses only its own blocks plus two decoys; a bracketed group is one block, and subscripts are plain digits because the fonts have no subscript glyphs.
  - Also `grade()`, `xpFor()`, `comboAfter()` and `isMilestone()`.
- **Migration `supabase/migrations/20261127120000_v4_lessons_server.sql`** (not applied)
  - Tables: `lesson_sessions`, `lesson_items` (keys, no player policy), `lesson_answers` (`attempt_id` primary key, unique on session + exercise).
  - RPCs (service role only): `begin_lesson` (anonymous players get 3 lessons a day), `record_lesson_answer` (idempotent, combo over the session, the brief's multipliers ×2 / ×3 / ×5 at 3 / 5 / 8 in a row, XP shares the 400-a-day lesson cap), `finish_lesson` (streak on the local date, earned freezes).
  - `_is_anonymous()` reads the JWT claim.
- **Edge Functions** (not deployed)
  - `generate-exercise` gains `mode: 'lesson'`: it stores the keys and returns only public payloads. Gemini may re-tell multiple-choice wording (two tries); the result must pass the shared contract, otherwise the engine's wording is kept.
  - `submit-answer` gains `{ sessionId, exerciseId, answer, attemptId }`, which returns a `SubmitResponse` (revealId, stars, dealBrief, midasState), and `{ finish: sessionId }`. The onboarding first deal's key is seeded on the server (`onb-first-deal`).
  - `authed()` now also returns `anonymous`.
- **Client** (`src/lib/exercises/client.ts`)
  - `VITE_LESSON_SERVER=1` switches to server grading once the functions are deployed.
  - Without it, which is the default today, the same lesson is built and graded on the device, and the XP is credited once at the end by the existing `credit_lesson_xp`. The screen shows only what is really credited: 10 per right answer, and the ticket prints the server's credited amount.
- **Components** (`src/exercise/engine/`): `McqCard` (keys 1–4), `FormulaBuilder` (tap or drag, snap click), `PairMatch` (per-pair feedback), `ValuationSlider` (live value, tick and tap haptic), and `LessonShell`:
  - segmented progress; a combo badge from 2× (chrome from 3×);
  - CHECK with a 150 ms lock-in, a shimmer after 600 ms, and Retry after 8 s with the same `attemptId`;
  - a feedback sheet (Deal Brief in one line, then Continue), announced through `aria-live`;
  - the last exercise uses « Hold to close the deal » (700 ms);
  - results: stars docking one by one, then a thermal ticket stamped CLOSED;
  - keys: 1–4, Enter, Escape.
- **Feedback matrix**: Midas Touch from the tap point, `plink` or `combo(m)`, haptic cues, MetalBurst from ×3, `valeBus` delight or wow, Midas State at ×5. A miss shakes the card 6 px twice, rings the right option and sends Vale's gaze to it.
- **Route `/lesson/:node`** (focus screen). The existing `/learn/:node` keeps its content and gains the Midas edge on its options.
- **Tests**: 22 unit tests (multipliers, stars, every lesson valid with a non-MCQ, deterministic rebuild, grading, an off-centre slider) and 18 Deno tests (a lesson keeps the engine wording when the writer fails twice). `submit-answer`'s idempotency is enforced in SQL (`attempt_id` primary key); the repo has no harness that runs plpgsql here, so it is listed for Dev's `npm run test:sql`.

## Phase 6 — Path « action directe » ✅

- **One dominant action**
  - The active node grows to 96 px.
  - `ActiveCta` shows START, CONTINUE or REVIEW. It is in the first render and is centred on arrival only when off screen, with no motion under reduced motion. It takes focus, so Enter starts it.
  - It opens `/lesson/:node`, the V4 lesson, directly on question 1: one click, checked in Playwright (Enter → `.xq-prompt` visible, 0 errors).
  - A locked Pro node still opens membership (`openPaywall('level')`).
- **Desktop (≥ 1024 px)**: sidebar, path (≤ 560 px), a 320 px rail of 3 cards with nothing repeated:
  - Next unlock (XP to the next desk);
  - today's goal and one action;
  - the league.

  The stats bar keeps desk, league place, streak, stars and sound.
- **Phones and tablets**
  - The header has 3 items: streak, today's goal ring, desk. The rail's cards are gone.
  - The tab bar is unchanged (4 tabs).
  - A « Continue · <chapter> » pill appears only while the active node is off screen, using an IntersectionObserver on the node itself.
- **ValeMini** (`src/vale/ValeMini.tsx`)
  - One 140 px canvas beside the active node (100 px when the gap is narrow; 56 px inline next to the CTA on phones, where his line is dropped so the CTA stays the only thing that stands out).
  - `frameloop="demand"`. It is invalidated on a `valeBus` reaction (2.2 s), pointer movement (0.6 s) and a blink every 4–7 s; `requestBlink()` was added to `ValeModel`.
  - DPR ≤ 1.5, the low-detail body, the outfit for the player's desk.
  - `ValeSeat` paints `public/vale/poster-<desk>.webp` first (four posters, about 11 KB each, rendered from `/dev/vale`). The 3D loads when the browser is idle, only with WebGL and not on weak devices (≤ 4 cores and ≤ 4 GB).
- **`/app`** is an alias of the Path (Path tab active).
- QA shots: `design/qa/p6` (375, 768, 1440 × motion and reduced motion). Playwright's full-page capture resizes the viewport, so it can show the Continue pill where a real viewport doesn't; that was checked separately.

## Phase 7 — Onboarding `/start` ✅

- **State machine**: `src/onboarding/machine.ts` (the brief's A8, persisted in sessionStorage) and `firstDeal.ts` (A9). The old `/onboarding` screen is removed; it now redirects to `/start`.
- **Steps** (`src/screens/Start.tsx`)
  1. Awaken: bare Vale rises out of the dark (2.6 s, 0.9 s under reduced motion, a tap skips).
  2. First deal: `FIRST_DEAL`. On CHECK: `signInAnonymously()` if there is no session, then `submit-answer` (key seeded on the server).
     - Right answer: Midas Touch from the tap point, `correct`, a haptic, Vale delighted, then the ticket « DEAL #0001 · VALUATION · $80M · CLOSED » with the credited XP, and the Deal Brief.
     - Fallback while the function isn't deployed: the deal is graded against the ticket's public value (it is shown afterwards anyway), and the XP goes through the existing capped `credit_demo_xp`. If guest desks are off, the deal still plays, without XP.
  3. Ambition: « Who's playing? » (one tap, then it moves on), then « Which desk are you aiming for? », with each desk written at its own width (62 → 125 %).
  4. Commitment: 5, 10 or 15 min, then « Commit to my goal ». Vale stamps a metal seal (`stamp`, a haptic).
  5. Lesson 1: the V4 lesson on « The three statements », inline. « High school » and « Just curious » calibrate the local lesson to difficulty 1, University 2, Finance 3; the server path keeps its own skill rating.
  6. Save (guests only): « Save your desk » with the real XP total, then Continue with Google (`linkIdentity`), Use email (`updateUser`, with a confirmation email), or Later.
     - Conflict (the identity already has an account): « Sign in to my existing account »; the guest progress is not merged, and the screen says so.
  - Then the Path, with one closable plans card (« See plans » / « Not now »), once.
- **Routing**: `/start` stays mounted while the guest session and the profile load, so it never redirects mid-flow. Signed-out visitors and accounts that haven't onboarded reach it too.
- **Removed**: Vale's once-per-session splash on the app's home. It held the screen for 1.5 s, which breaks the 0.5 s rule (CTA in the first render).
- **Guests**
  - Upgrading requires saving the desk first: Plans shows the save panel instead of the checkout.
  - The migration `20261127130000_v4_anonymous_guards.sql` (not applied) wraps `get_leaderboard` so guests get `LINK_REQUIRED`. The live body is renamed and kept, not rewritten.
  - Guests are limited to 3 lessons a day in `begin_lesson` (Phase 5 migration).
- **Daily goal**: kept on the device (`vt.goal.minutes`), for the in-app reminders of Phase 11. `profiles.goal` only accepts career goals (`ib`, `pe`…), so it isn't overloaded.
- QA: the full flow was played in Playwright at 375 and 1440 (landing CTA excluded: the landing is Phase 8), with 0 errors. The first deal is on screen at about 3.7 s. Shots: `design/qa/p7`.

## Phase 8 — Landing « pitch » in 8 acts ✅

- **Stage**: one fixed canvas behind the acts (`src/landing/LandingStage.tsx`, lazy).
  - `stage.ts` (the brief's A10): Lenis on the GSAP ticker, a ScrollTrigger per act, SplitText reveals word by word. Landing only.
  - `CameraRig.tsx` (A11). Keyframes tuned on the captures:
    - acts 1, 3, 4 and 5 adjusted;
    - the camera holds still for the first 80 % of act 4;
    - on portrait screens it steps back along the same line.
  - `VelocityAberration` runs on capable screens only. Phones (`isLowPower`): DPR 1.25, a 256 px reflector, no post-processing.
  - `@react-three/postprocessing` and `postprocessing` are left out of the shared `three` chunk, so they ship only in `LandingStage` (checked in `dist`).
- **The act on screen** is decided by the DOM (an IntersectionObserver at the viewport's centre, `actBus`), because act 4 is four screens tall.
  - On each act change: one ring on the pool.
  - `whoosh` at act 2.
  - In act 4, a tap on Vale plays the Gold Standard demo; everywhere else it plays a Midas Touch.
- **Intro** (`Director.tsx`, act 0): a chrome drop (0–600 ms), the splash and three rings (600–1100), Vale rises from under the pool (1100–1900), his eyes light up and he blinks (1900–2300). Under reduced motion Vale is already standing. No text; the SOUND · OFF pill; « Scroll » after 2.5 s.
- **Acts**: the §2.6 copy, all as real `h1`/`h2`/`p`.
  - Act 1: CTAs « Play your first deal » → `/start` and « I have an account » → `/signin`; Vale glances at the title, then at the visitor.
  - Act 3: the playable `FIRST_DEAL`, which is now a shared component (`src/onboarding/FirstDealCard.tsx`) with its own styles. It is graded on the page with no account. « Keep going » hands the answer to `/start`, which signs the guest in and closes it on the server, so the XP is real and there is no second awakening.
  - Act 4: a sticky pin with a scrub. Each 25 % brings a 90 ms flash, the next outfit, the desk name animating `font-stretch`, and a short `promotion`. The outfits preload during act 3. « Touch Vale » appears only with 3D.
  - Act 5: a phone showing a real capture of the Path (`public/landing/app-path.webp`, from the Phase 7 QA).
  - Act 6: the 3 plans from the configuration, the BillingSwitch, and savings computed from the prices.
  - Act 7: the opening shot again.
- **Spatial sound**: `plink` (a tap, the drop), `whoosh` and `promotion` go through `sfx.panned(valeRig.pan)`, from Vale's screen x clamped to ±0.6. Everything stays behind the site's SOUND pill.
- **Without WebGL**: Vale's poster and the same texts (checked with `--disable-webgl`).
- **Removed**:
  - the old demo deals (`src/landing/demo/DemoDeals`, `deals.ts`, `demo.css`);
  - the old `PITCH` / `LADDER` copy;
  - the hook cue in the pre-rendered shell, since act 0 has no text.

  `demoScore.ts` stays because the app's `DemoCredit` still reads it.
- QA: all 8 acts and the hand-off were walked through in Playwright at 1440 and 375, with motion, reduced motion and no WebGL: 0 errors.

## Phase 9 — Liquid Glass (exactly 3 surfaces) ✅

- `src/components/glass/LiquidGlass.tsx` (the brief's A12), mounted once at the root. It sets `has-liquid` on Chromium only; Safari and Firefox keep the plain blur.
- `.glass--liquid` (the brief's CSS, in `components.css`) is on three surfaces only:
  - the landing's nav pill, once you scroll;
  - the plan cards (landing and `/plans`, through `PlanCard`);
  - the app's mobile tab bar.

  The older frosted `.glass` stays on the app's other floating layers (sheets, toasts…); it has no refraction. Under reduced transparency, both are solid.
- Shots: `design/qa/p9` (`/`, `/start`, `/app`, `/dev/vale`, `/plans`). The refraction was checked on the landing's plan cards, with Vale bent behind them.
- Lighthouse mobile (targets: landing ≥ 75, app ≥ 85): not run here. Launching Lighthouse through `npx` was refused by the session's safety mode. It is listed for Dev.

## Phase 10 — Rituals (one commit each) ✅

1. **Opening Bell** (`rituals/OpeningBell.tsx`): the first lesson of the local day starts with three strikes of a small bell (1.2 s, a tap skips it): « Market's open. »
2. **Closing Signature** (`rituals/Signature.tsx`): « Hold to close the deal » (700 ms) on the last exercise, then a signature line traces itself and the CLOSED stamp lands.
3. **Redline** (`rituals/Redline.tsx`):
   - the lesson's misses come back as a marked-up document, with a margin note in the loss red taken from the Deal Brief;
   - correcting a line strikes it through: « Cleared »;
   - it can be skipped; no XP, nothing is graded twice.
4. **The Seal** (`rituals/Seal.tsx`): a lesson at 3★ stamps the chapter's chrome seal (DCF, LBO, M&A…).
5. **The Vault's shelves** (`rituals/VaultShelves.tsx`, `rituals/vault.ts`):
   - Deal Tickets: the XP the server really credited, kept on the device because there is no per-lesson history endpoint yet;
   - Deal Toys: mastered chapters, with their accuracy;
   - Seals: from the server's stars.

   Real data only.
6. **Promotion elevator** (`exercise/PromotionCeremony.tsx`):
   - the floor number on split-flap, « ding », then the doors open on Vale in the new outfit;
   - Gold Standard, then a PROMOTED thermal receipt;
   - it waits outside `/lesson` and `/start`.
7. **Split-flap** (`rituals/SplitFlap.tsx`): the rank on Ranking and the XP credited at the end of a lesson (400 ms, a mechanical click).
8. **Pitch-deck card** (`rituals/pitchDeck.ts`, `PitchDeckShare.tsx`):
   - a 1080 × 1350 canvas drawn on the device: PROJECT VALE — CONFIDENTIAL, Vale in his outfit, the desk, streak, accuracy and XP;
   - the first name only when the player ticks it.
9. **Vale yawns** (`rituals/BreakNudge.tsx`):
   - after 45 minutes of continuous play (more than 10 minutes away starts the count over), a small card shows: « 45 minutes in. A short break helps it stick. »;
   - it never blocks, and shows once per session.

New sounds: `sfx.openingBell`, `sfx.ding`, `sfx.flap`. Shots: `design/qa/p10`.

## Phase 11 — Membership and retention ✅

- « Recommended » on Pro (our recommendation, said as such) replaces « Most popular ».
- The yearly badge is computed from the plans (`yearlySaving`); the old written « 2 months free » is gone.
- Triggers:
  - the closable plans card after a finished lesson (free tier, at most once a week);
  - the existing sheet on a locked Pro node.

  Never inside a lesson. `REVERSE_TRIAL_ENABLED = false` in `src/lib/config.js`.
- PAID receipt: still printed only after `confirmPayment` (signature verified by the server). Prices, plan ids, checkout and webhook were not touched.
- Streak and freezes stay server-side (`finish_lesson`, in the migration not yet applied):
  - local date (IANA), one lesson = one day;
  - +1 freeze per 7 days, 2 in reserve at most, spent by itself.
- Milestones narrowed to 7, 30, 100, then every 100. The day's first lesson runs in Midas State, and the results stamp a streak seal (« 30D »).
- In-app reminder (`path/StreakNote.tsx`), in a neutral tone: « Your streak is at 6. One lesson keeps it. » Freezes in reserve are stated plainly.

## Phase 12 — Final QA ✅

- Gate: lint 0 errors (old warnings remain), typecheck, build with check-palette and check-dist (129 files clean), tests 22/22.
- `node scripts/shots.mjs final` on 15 routes × 3 widths × 2 motion modes: 90 captures in `design/qa/final` (git-ignored), 0 page or console errors. `/start` was re-checked with a longer wait (`design/qa/start-check`), since the first shot caught a step transition.
- Passes with Chromium `--disable-webgl` and reduced motion:
  - keyboard only: the landing tab order is logical (skip link → nav → sound → CTA → deal → billing → plans), and `/start` answers the deal with the `1`–`4` keys;
  - sound is off by default, with no audio context before an action;
  - 0 errors.
- `grep -rn "499\|999\|1999\|1,999" src`: no amounts outside `src/lib/api/demo.js` (the demo backend). The other hits are radii (`999px`) and shader constants. Real prices come from `public.plans`.
- The « Join 2,341 future dealmakers » on the auth screens is the demo backend's figure. In production it is the server's count, shown only above `SOCIAL_PROOF_MIN`.

## Production release (28 Nov 2026, with Dev's written go-ahead)

- **Supabase migrations** applied to production, version numbers aligned with the repo files:
  - `phase6_server_xp`, `v4_lessons_server`, `v4_anonymous_guards`;
  - `v4_service_role_grants`: since the zero-trust lockdown, `service_role` gets no default privileges, so the Edge Functions need explicit grants;
  - `elite_perk_wording`.
- **Edge Functions** deployed with the CLI: `generate-exercise`, `submit-answer`, and `billing` (v17, guests blocked from checkout with `LINK_REQUIRED`).
- **Auth**: `config push` turned on only `enable_anonymous_sign_ins` and `enable_manual_linking`. The 19 undeclared remote settings (site_url, SMTP, MFA…) were left as they were.
- **End-to-end test in production** with a temporary guest, deleted afterwards:
  - the server lesson (5 items) never exposes the key;
  - a replay of the same answer earns 0 XP;
  - the streak moves when a lesson finishes;
  - the league answers 403 to guests, and so does checkout.
- **`VITE_LESSON_SERVER=1`** is in `.env.production`. It is public and read by every Vercel build. The Vercel CLI is not logged in on this Mac, so `vercel env add` was not possible.
- **Perks**: Elite said « Unlimited coaching » while the server caps it at 300 a day. The wording is now « 300 messages a day », in the DB, the Plans table and the demo.
- **Legal**: every factual placeholder is filled:
  - email, region, analytics (none: the CSP allows no collector);
  - retention (tutor messages are not stored);
  - GST included, plus the timelines Dev approved.

  Still to supply: legal entity name, registered address, Grievance Officer, governing law and courts.

## Decisions to confirm (defaults applied)

- [DÉCISION DEV] Guest progress is not merged into an existing account when Google or the email already has one; the screen says so clearly.
- [DÉCISION DEV] DPDP (minors, India): nothing beyond the existing; Dev decides with a lawyer before the public launch (obligations from 14 May 2027). No birth date, phone or school is collected.
- [DÉCISION DEV] Streak freezes: earned only (+1 per 7 days, 2 max), not for sale.
- [DÉCISION DEV] Reminders: in-app only. An opt-in email reminder needs a `profiles.email_reminders` column (default false), a toggle in Settings and a daily sender (cron and email provider). None of it was built, so nothing promises an email.
- [DÉCISION DEV] Streak milestones: 7, 30, 100, then every 100. Freezes still come every 7 days.
- [DÉCISION DEV] The plans card after a lesson: at most once a week, free tier only.
- [DÉCISION DEV] Deal Tickets live on the device (localStorage, 120 at most) until a server history exists.
- [DÉCISION DEV] Outfits are procedural. Plan B, if they read as toys: Blender, then GLB with Draco, under 300 KB per outfit, loaded lazily.

## Manual actions for Dev

- Apply `supabase/migrations/20261127120000_v4_lessons_server.sql`, deploy `generate-exercise` and `submit-answer`, then build with `VITE_LESSON_SERVER=1`. Until then, lessons are graded on the device and credited by `credit_lesson_xp`.
- Supabase Auth:
  - enable anonymous sign-ins;
  - enable manual linking (needed for `linkIdentity`);
  - enable CAPTCHA (Cloudflare Turnstile) for anonymous sign-ins;
  - check Google OAuth's redirect URL for the domain.
- Apply `20261127130000_v4_anonymous_guards.sql` (guests can't list the league).
- Billing (not touched, per the rule on payments): in `supabase/functions/billing`, `create-subscription` should refuse guests:
  ```ts
  const { anonymous } = await authed(req);
  if (anonymous) throw new HttpError(403, 'LINK_REQUIRED', 'Save your desk first.');
  ```
  The client already blocks it.
- Lessons credited by `credit_lesson_xp` (the local mode, before `VITE_LESSON_SERVER=1`) have no guest cap: add `if public._is_anonymous() and (lessons today) >= 3 then return 0`.
- Run Lighthouse mobile on the branch preview (targets: landing ≥ 75 performance, app ≥ 85): `npx lighthouse <preview-url> --form-factor=mobile`.
- Plan perks text: check each tier's wording in `public.tiers` (tagline and features) before launch.
- DPDP: the note above; nothing was collected beyond what already existed.
- Leftovers from this session:
  - a stale preview server still listens on port 4173 (stopping it was refused by the session's safety mode);
  - the QA server is on 4180.
- The existing problem combo (`combo_multiplier`: ×5 from 10 in a row) differs from V4 lessons (×5 from 8). It was left unchanged.

---

# Vantaris Tower · NYC Skyline (branch `feat/vantaris-tower`)

Source: the master prompt « TOWER · NYC SKYLINE » (pasted 4 Dec 2026), which wins over the older plans.
The files `VANTARIS_PLAN_VALE.md`, `VANTARIS_EXEC_V4_MIDAS.md` and `VANTARIS_TOWER_TRANSFER.md` are not in the repo; this file and the prompt are the memory.
Gate per step: lint, typecheck, build (check-palette before, check-dist after), then commit `feat(tower): …` and push.

## §1 Audit on `main` (1b892db)

Every brick is present:
- `/app` (the Path, `src/screens/Path`) and `/start` (`src/screens/Start.tsx`, guest via `signInAnonymously`).
- The 4 exercise formats: `src/exercise/engine/{McqCard,ValuationSlider,PairMatch,FormulaBuilder}.tsx`.
- The 9 rituals in `src/rituals/`.
- `ValeModel` (`src/vale/ValeModel.tsx`) and the desk outfits in `src/vale/outfits/{Analyst,Associate,VP,MD}.tsx`.
- `src/vale/midas.ts` (`playMidas`, `applyMidas`), `SfxEngine` (`src/lib/sfx/engine.ts`), `src/lib/haptics.ts`.
- `FIRST_DEAL` (`src/onboarding/firstDeal.ts`) and its card, `src/onboarding/FirstDealCard.tsx`.
- `LiquidGlassFilter` (`src/components/glass/LiquidGlass.tsx`) and `.glass`.
- Prices: the `public.plans` / `public.tiers` tables, read through `api.getPlans()` and `usePlans()`. Core ₹499, Pro ₹999, Elite ₹1,999, each with a yearly price.
- `scripts/check-palette.mjs`, `scripts/check-dist.mjs` and `scripts/shots.mjs`.

Baseline: gzip JS needed before the route renders (entry + route chunk + their static imports), `npm run build` on `main`:

| Route | gzip |
|---|---|
| `/app` | 579.9 KB |
| `/start` | 597.2 KB |
| `/` (old landing) | 604.8 KB |

The `three` chunk is already a static import of `/app` and `/start` (ValeMini, ValeSeat) on `main`; that is the baseline, not a regression.

Token names in this repo: the prompt's `--ice` and `--peach` are `--prism-ice` and `--prism-peach`.

## §2 Typography

IBM Plex Mono 500/600 (`@fontsource`) is `--font-data` (and `--font-mono`) everywhere, including `/app` and `/start`; martian-mono is gone. Archivo Crown (`public/fonts/Archivo-Crown.ttf`, OFL) is loaded only by the 3D engraving. The tower tokens live in `tokens.css`; check-palette rejects them anywhere else.

## §3–§6 Scene, camera, timeline, the 7 acts

- `/` renders `src/landing/TowerLanding.tsx`. The 3D scene (`TowerScene`) is a lazy chunk: 51.5 KB gzip, not initial.
- Tower: 600 m in three setbacks (50/48/46), crown 570–600 with a 16 m south portal, brushed band with the VANTARIS engraving, terrace with a glass railing, an elevator on its rail, and rooms at floors 150/300/450.
- City: 4820 instances in 4 families (seed 2026, a 29° grid). The tallest family is capped near the tower so the 600 m reads first.
- Lighting: a river reflector, a sky in 3 states that follows the camera, FogExp2 0.00045, and a frozen cube camera (3 renders) shared with the river fallback. Bloom, Noise, Vignette and ACES tone mapping.
- Vales: four builds, wider shoulders as rank rises, and less movement as rank rises.
- Camera follows A3; timeline follows A1, A2 and the act texts verbatim.
- Initial gzip JS after this step: `/app` 577.8 KB, `/start` 595.1 KB, `/` 600.7 KB. That is −0.4 % on both app routes.
- The production CSP has no `unsafe-eval`, so troika (drei `Text`) cannot rebuild its worker. The VANTARIS engraving is therefore a canvas texture drawn with Archivo Crown.
- KF5 lenses: 50 / 35 / 28 mm, not 85 / 50 / 40. Vale is a chrome pebble about 1.7 m wide, and at 85 mm only his visor filled the frame.
- The rooftop trio stands at ±4.5 m, not ±6: at ±6 the outer two leave the 100 mm frame at KF4. The MD moves to his x = 6 KF5 mark while the camera is down on the rail.
- Act 7 framing: a lens shift (`setViewOffset`) puts the MD on the left of wide screens and high on portrait screens, where the floors also ride high. The KF5 position itself is unchanged.
- The tower's liquid-glass filter is its own (`#vt-liquid-tower`, scale 18), so the app keeps its 38.
- Each Vale wears its own desk outfit, in the outfit's existing colours. Postures come from body build and lean only: there are no hands or feet to pose. The shared `valeOutfit` store is left empty on the landing.
- Mobile and low-power devices get a plain-glass elevator cabin instead of transmission. PerformanceMonitor degrades in order: bloom, then reflector, then DPR 1, then poster.
- The second `<canvas>` on the page is the app-wide `MetalBurst` overlay. It is a 2D canvas, idle at rest, and fires when the first deal is answered correctly. It is not a second WebGL context.
- The dev `?t=` jump (only when `VITE_DEV_ROUTES=1`) lands on the timeline's own label scroll position.

## §9–§10 SEO, poster mode, stills, QA

- Title « Vantaris — Don't study finance. Do finance. », the prompt's description, and OG and Twitter images at `/og/vantaris-tower.jpg`.
- `scripts/capture-tower.mjs` follows A5. The canvas selector is scoped to `.tw-canvas`, and capture mode waits for the lazily loaded desk outfits before `__towerReady`.
- The stills are committed in `public/tower/act-1..7.webp`, `public/video/vantaris-tower-poster.webp` and `public/og/vantaris-tower.jpg`.
- QA: `design/qa/tower/` holds `/`, `/start` and `/app` (`shots.mjs`), plus the landing at the 8 `?t=` positions, at 375/768/1440 × no-preference, and the poster at reduce. No console errors and no horizontal overflow.
- Draw calls (`renderer.info.render.calls` for the whole frame, composer passes included, on `/dev/tower`):

| t | 0 | 0.06 | 0.12 | 0.24 | 0.36 | 0.52 | 0.68 | 0.84 |
|---|---|---|---|---|---|---|---|---|
| Desktop 1440 | 116 | 95 | 59 | 119 | 131 | 129 | 123 | 68 |
| Phone 390 (low power) | 105 | 83 | 68 | 109 | 91 | 90 | 69 | 56 |

  Triangles stay at or under 306 k. The fps numbers come from SwiftShader (software rendering, 1–12 fps), so they are not a hardware measurement.
- To fit the budget (it was 523 at t = 0), the room furniture, the elevator and the Vales are hidden when the camera is more than 600 m from the tower axis (`Near`). That also keeps them out of the river's mirror pass. The room shells stay, because they close the facade's translucent panel.

## §11 Build fingerprint

`<meta name="vantaris-build" content="%VANTARIS_BUILD%">` in `index.html`. The `vantaris-build` plugin in `vite.config.js` fills it with `VERCEL_GIT_COMMIT_SHA`, or `git rev-parse HEAD` when that is unset.

## Fix: scroll stopped after the crash zoom (4 Dec 2026)

Reproduced in production with a real wheel scroll in Playwright. `scrollY` kept climbing, but `towerState.t` froze at 0.121, so the 3D and acts 3–7 stopped responding. On slower machines the page then crashed. Causes and fixes:
- **The crash tween killed the timeline.** It used `overwrite: true`, which in GSAP kills every tween on `towerState`, including the scroll timeline's `t`, `sky` and `litWindows`. It now uses `'auto'`. The `?t=` QA jumps passed through `CRASH_AT` in a single update, which is why the bug never showed in captures.
- **Falling back to the posters crashed the page.**
  - PerformanceMonitor's decline called `onPoster` inside a state updater, which triggered React's "setState in render" warning. It is now called from the monitor's callback.
  - The cube render target's `dispose()` threw once the Canvas had torn down the renderer, and the error boundary replaced the whole landing. The dispose is now guarded.
  - The poster page now opens on the act the reader was on.
- **Snap pulled readers back.** The snap had `delay: 0.05` and always went to the nearest label, so a trackpad's inertia was pulled back to the act just left. It now snaps only within 0.025 of a label, with a 0.35 s delay.
- **Cards trapped wheel and touch input.** Active panels had `data-lenis-prevent`, and cards used `overscroll-behavior: contain`. Lenis now uses `allowNestedScroll`, and cards use `overscroll-behavior: auto`, so a scrolling card hands the gesture back to the page at its end.
- **Layout measured too early.** `ScrollTrigger.refresh()` now runs once the lazy scene is ready.
- Checked and unchanged: the canvas already runs `frameloop="always"` while visible; the scene is `position: fixed` over a 900 vh track (equivalent to sticky); no ancestor uses `overflow: hidden` (only `overflow-x: clip`); and the HUD layers already have `pointer-events: none`.
- QA builds only (`DEV` or `VITE_DEV_ROUTES=1`; absent from the production bundle): `__towerState`, a `__towerFrames` counter and `?perf=off`.
- Verified with a wheel scroll from 0 to 100 % at 1440 and 375, and touch swipes over a floor sheet: t reaches 1 through all 8 acts, the canvas keeps rendering, and there are no console errors.
- Removed `src/content/landing.js`: nothing imported it. The only mention left is a console hint in `scripts/mascot.mjs`.

## Visual overhaul: realism and smoothness (4 Dec 2026)

- **Jargon removed.** The drum reads `01 / 02 / 03 / MD` (no more `PH`). The captions name places: `40.7128° N · VANTARIS TOWER · SUNSET`, `ELEVATION 180M`, `APPROACHING TOWER · 600M`, `ROOFTOP DECK · ELEVATION 570M` (the deck is at 570 m and the bubble reads 572–573 M, so 600M would contradict it), the floors, then `SUMMIT PENTHOUSE · MANAGING DIRECTOR`. Nothing covers the opening shot. The manifesto shows from 6 % to the crash zoom at 10 %.
- **Vale as a figure** (`ValeFigure.tsx`, landing-only; the app's `ValeModel` is untouched).
  - Chrome head (metalness 1, roughness 0.06, clearcoat), matte visor and two emissive eyes. Neck, V-torso, arms posed point to point (shoulder → elbow → wrist, so nothing crosses the torso), and hands.
  - Outfits, one per desk: fleece vest with a lanyard badge and a coffee cup; Oxford shirt with rolled sleeves and a watch; navy blazer with an open collar; three-piece suit with tie and pocket square.
  - The MD has his hands joined behind his back on the rooftop and faces the camera in the penthouse.
  - Each figure is merged by material: about 8 draw calls.
- **Scene.**
  - The south mullions (the black bars over floors 01–03) are now fine hairlines every 3 m.
  - The cabin is panoramic: extra-clear glass, brushed posts, a light ceiling and a control panel. Its glass uses no transmission pass.
  - Trading floors: dark glass desks, screens of fine curves, cove light.
  - Dark tiled deck on the rooftop.
  - A new penthouse at y 580: polished stone, ceiling light lines, floor-to-ceiling glass. The camera reaches it by a hard cut at t 0.811.
  - A far-bank city across the river (1,720 buildings), so the rooftop and the penthouse look out on a lit skyline.
  - The buildings reflect the sky (Fresnel) and catch the setting sun. Their windows have depth, and any window under 2 px fades to the facade's average light, which removes moiré.
- **Performance.**
  - Snap removed; Lenis with `scrub: 0.8`.
  - DPR is at most 1.5 (1.25 on phones).
  - The CubeCamera city render and MeshReflectorMaterial are gone. The tower now reflects a 128 px cube of the sky alone, re-rendered only when the sky moves on a step. The river is an analytic shader: ripples, sky, the tower by ray–cylinder test, city shimmer and sun glint.
  - Post-processing is one Bloom (mipmapBlur, threshold 1.1) with the tone mapping merged into the same pass. Noise and Vignette are gone (the vignette is now CSS).
  - Shaders are compiled during loading. Lights never hide behind `<Near>`, so the light count stays constant and nothing recompiles mid-scroll.
  - A custom fps guard steps down: bloom off, then DPR 1. Only after 5 s under 20 fps does it switch to the posters.
- Measured on the QA build. Draw calls: 49–98 desktop, 63–92 mobile (budgets 250 / 120). Triangles: ≤ 125 k. Initial JS for `/`: 600.7 KB, unchanged.
- Continuous wheel scroll from 0 to 100 % on the production build at 1440 and 375: all 8 acts in order and no console errors. The captures were inspected.
- Stills regenerated: `public/tower/act-1..7.webp`, the poster and the OG image.

## Modelled 3D assets: Blender, Poly Haven, gltf-transform (4 Dec 2026)

- **Tools.**
  - Homebrew isn't installed, and installing it needs an administrator password, so it couldn't be done unattended. Blender 4.5.17 LTS comes from the official DMG (checksum verified) into `~/Applications`; uv 0.13 from its official installer into `~/.local/bin`; `blender-mcp` via `uv tool install`.
  - The `blender` connector is registered in Claude Code (local config). It needs Blender's add-on running in the GUI, so the build runs headless (`blender --background --python`).
  - `@gltf-transform/cli@4.5.1` (devDependency, pinned).
- **Poly Haven (CC0).**
  - `public/hdri/nyc-sunset.hdr` is `sunset_jhbcentral`, 1k: a pink twilight over rooftops, no gold. It only lights the scene (reflections and ambient light); the visible background stays our own sky, so no real place appears.
  - `public/textures/steel-rough.jpg` and `steel-normal.jpg` are the roughness and normal maps of `blue_metal_plate`. There's no clean brushed steel on Poly Haven (almost all rusty), so the colour comes from the tokens.
- **Models** (`node scripts/build-3d-assets.mjs` → Blender `scripts/build-3d-assets.py` → gltf-transform → `public/models/`).
  - **Vale**, five figures (`vale-analyst`, `-associate`, `-vp`, `-md-rooftop`, `-md-penthouse`). Lofted surfaces (elliptical rings, a super-ellipse for the chest) with Subdivision Surface and smooth shading.
    - Chrome helmet with a matte visor, two emissive eyes and ear pods. V torso, rounded shoulders, chrome arms posed point to point (biceps, elbow, forearm, hand with thumb).
    - Each desk's clothes are lofted over the body: the Analyst's fleece vest with collar, zip, lanyard, badge and cup; the Associate's Oxford shirt with tie, sleeves rolled above the elbow and a watch; the VP's blazer with lapels and an open collar; the MD's three-piece (V-cut jacket, lapels, buttoned vest, tie, pocket square).
    - The MD has his hands joined behind his back on the rooftop and faces the camera in the penthouse. One mesh per material, about 0.5–0.6 MB per Vale.
  - **Tower** (`vantaris-tower.glb`, 105 KB): a dark-steel exoskeleton (corner columns, belt trusses at each setback, X-bracing in 25 m modules) and the crown's platinum blades.
    - On the south face the bracing leaves an open band at each trading floor, so nothing crosses the view of floors 01–03.
    - The rail moves 1.1 m out to clear it.
  - **Cabin** (`elevator-cabin.glb`, 21 KB): extra-clear glass, brushed posts, a light ceiling and a control panel.
- **Compression: quantisation, not Draco.** The production CSP (`vercel.json`: no `'wasm-unsafe-eval'`, no `blob:` workers) would block a Draco decoder (WASM in a blob worker), and that header is out of scope. Quantisation (KHR_mesh_quantization) is read by three.js with no decoder. Meshoptimizer simplification is held to 0.05 % of the bounds (~1 mm on a Vale).
- **Integration.**
  - The materials are rebuilt from tokens.css by mesh name.
  - The HDRI lights the chrome through `<Environment>` with vertical Lightformers and an ice rim (`--prism-ice`). `environmentIntensity` follows the sky: 1 → 0.62 → 0.42.
  - `ContactShadows` sit under the rooftop trio, each floor's Vale and the penthouse MD. Each one renders only while its scene is on screen, for 6 frames, then keeps its texture.
  - Each Vale is drawn only within 90 m of the camera and on its own side of the penthouse cut.
  - The wind gets gusts (two slow LFOs on gain and filter); it plays when `SOUND · ON` is active.
- **Realism.**
  - Night lit windows: 0.8 → 0.5 (an office tower at night, not a checkerboard). Offices light by bay of three windows and by floor.
  - Two in three towers over 140 m get a stepped crown.
  - The distant glass is darkened.
- **Copy.** The rooftop caption reads `ROOFTOP DECK · ELEVATION 600M`, as asked again. The bubble reads `TOWER 600 M // DECK {y} M` so the two numbers don't contradict each other.
- **Checks.** Continuous wheel scroll on the production build at 1440 and 375: all 8 acts, no console errors. Captures inspected; stills, poster and OG image regenerated.

## Tower v4: collision-free camera, the app's Vale head, GLSL shaders (4 Dec 2026)

- **The black screen at « DECK 543 M ».** Measured first:
  - `scripts/check-camera.mjs` (`npm run check:camera`) samples the camera over the whole scroll: 4,001 points × 3 aspect ratios. It shows the old path never entered the tower; the new one doesn't either.
  - The black frames came from where the camera was looking. On the rail between floors, it faced the tower's dark glass and bracing 13 m away. Crossing the portal, it faced the unlit terrace.
- **Camera fixes.**
  - Between floors, the panoramic cabin turns its gaze out over the river toward the far bank's lit skyline, then back to the floor on arrival. The turn is a quaternion slerp that passes east across the neighbouring towers.
  - The approach enters the crown through the south portal above the glass railing, keeping under the slab. A new keyframe, KF3d, makes the 180° turn toward the river sweep west across the city (peak ~90° per 1 % of scroll).
  - Rooftop: `(-13, 572.3, 9) → (6, 571.4, 48)`, 55 mm. The three Vales stand together at the railing, seen from 3/4 behind.
  - Camera, target, focal length and cabin are damped (`THREE.MathUtils.damp`, λ = 9), with a snap on both hard cuts and in captures.
  - The SplitFlap flips discretely when the floor changes, so there is nothing continuous to damp there.
- **Vale's head.** The app's Vale has no separate helmet: it is the procedural pebble of `src/vale/valeShape.ts`, with its visor band and eyes painted by the material's shader. Remodelling it in Blender would only have produced an approximation. Instead, the landing mounts that exact geometry and shader (`makeValeBody` / `makeValeMaterial`) on each body's chrome neck, 32 cm wide, with the app's blink. The MD's eyes on the summit use the shader's own `uEyeGlow`. No app file was modified.
- **Blender** (`node scripts/build-3d-assets.mjs`).
  - The bodies lose their old helmet and gain chrome hands with five stylised fingers (two phalanges each, slightly curled).
  - The Analyst holds a trading tablet with a lit screen instead of the cup.
  - The cabin gains a cold-white LED band around its ceiling, a floor indicator, call buttons and thin mullions.
  - Hoist cables and the counterweight's cable follow the cabin at runtime.
- **GLSL.**
  - *Interior mapping* on the city's lit windows: the view ray, in each building's own axes, is cast into a 3 × 4 m room 3.5–7 m deep. The room has a ceiling with light panels, a back wall with desks and screens in silhouette, side walls and a floor; its perspective shifts as the camera moves. Glass Fresnel is applied on top.
  - Far away (under ~3 px per window), windows regroup into cells 2ⁿ larger, each at most one point of light that twinkles. This replaces the facade average that made the grey blocks at 2 km in the penthouse view.
  - *Atmosphere*: in-scattering that thins with altitude (320 m scale height) and grows with distance, shared by the city and the river. It tints toward the horizon sky, and at sunset toward the copper sun in its direction. At night it is the deep blue halo `--sky-1` (#0E1A2E), never grey. The sunset sky now reaches `--void` at the zenith.
  - *River*: five travelling wave trains (9–140 m, wind-sea speeds) plus two octaves of value noise with analytic gradient, faded with distance. City-light streaks are keyed by the reflected ray's azimuth, so they run toward the viewer and break up with the ripples. Fresnel is kept.
- **Penthouse.**
  - Coffered platinum ceiling on a 3 m grid, with a grazing light line along each beam.
  - The polished black stone floor reflects the MD: his figure is mirrored inside the slab (which is now 2.2 m deep) under a stone that is 80 % opaque. This costs no extra render pass.
  - The slab's underside (the terrace ceiling) carries light lines every 3 m.
- **Lighting and post-processing.**
  - The HDRI, three Lightformers and the ice rim light (`--prism-ice`) were already in place.
  - ACES Filmic tone mapping and a selective Bloom (luminance threshold 1.1: only the eyes, lights and LEDs) are unchanged.
- **Checks.** Captures at 10 scroll positions (0, 8, 18, 26, 32, 44, 60, 76, 92 and 100 %) at 1440 and 375 on build + preview (`qa/tw/pct.mjs`), each one inspected.

## Décisions prises par défaut

- The v4 prompt puts the elevator rail at « x = +26 ». It stays at x = 12, z = 26.6: on the south face, it is the rail the floor shots are framed from. Moving it to the east corner would have meant re-framing all three floors. The cables and counterweight run along the existing rail.
- Vale's head is the app's code itself, not a copy remodelled in Blender (« reproduis cette géométrie exacte »): the most exact reproduction is the same geometry and the same shader.

- The 3D prompt asks for an « ambre » sunset and a « bronze fumé » exoskeleton. Both conflict with the standing rule (no gold, yellow or amber), so the sunset stays copper and peach (`--sunset-warm`, `--prism-peach`) and the exoskeleton is dark steel (`--steel-700`).

- The first deal on Floor 01 keeps the existing landing → `/start` handoff (graded on the page, closed on the server by `/start` for the real XP, `PENDING_KEY`). Signing in as a guest on the landing itself would make the router (`Gate`) leave `/` for `/start` mid-scroll, and changing the router's app logic is out of scope.

- The forbidden word appears only in the standard platform tags already on `main`: `apple-mobile-web-app-*` and `apple-touch-icon` in `index.html`. Those are browser API names, not copy, and removing them would break the iOS home-screen icon and title. No visible text contains it.
- Two non-landing files changed, both for the mono font switch only (the one effect the prompt allows): the share plaque (`src/exercise/plaqueImage.ts`) and the field glyph atlas (`src/fx/field/glyphAtlas.ts`). Each now names IBM Plex Mono instead of Martian Mono.

## Défauts connus

- Software rendering (SwiftShader, used in CI captures) runs at 1–8 fps; real-GPU smoothness needs a check on a physical device.
- **Penthouse depth of field: not shipped.** Postprocessing's DepthOfField reads the depth buffer, which the scene's `logarithmicDepthBuffer` encodes differently. The shader blur I tried (windows merged into blocks of light) read as grey stone, so it was removed.
- The plans sheet in the penthouse scrolls on its own at 900 px of height; a wheel at the end of the page scrolls it, by design (`allowNestedScroll`).
