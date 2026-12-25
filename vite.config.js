import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { transform } from 'esbuild';

// Vite 8 transforms app code with Oxc, so `esbuild.drop` alone misses the
// bundled dependencies: strip console/debugger from every output chunk too.
function dropConsole() {
  return {
    name: 'vantaris-drop-console',
    apply: 'build',
    async renderChunk(code, chunk) {
      if (!chunk.fileName.endsWith('.js')) return null;
      const out = await transform(code, { drop: ['console', 'debugger'], legalComments: 'none', minify: true, target: 'es2020', format: 'esm' });
      return { code: out.code, map: null };
    },
  };
}

// Preload the two font files every screen needs (Archivo, IBM Plex Mono), so text paints in the right
// face on first render (fontsource hashes the names, so this runs after bundling).
const CRITICAL_FONTS = /(archivo-latin-wdth-normal|ibm-plex-mono-latin-(?:500|600)-normal)-[\w-]+\.woff2$/;
function preloadFonts(base) {
  return {
    name: 'vantaris-preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {});
        const fonts = files
          .filter((file) => CRITICAL_FONTS.test(file))
          .map((file) => ({
            tag: 'link',
            attrs: { rel: 'preload', href: `${base}${file}`, as: 'font', type: 'font/woff2', crossorigin: '' },
            injectTo: 'head',
          }));
        // The landing page is the first screen for new visitors: fetch its small
        // chunk in parallel with the app shell instead of after it (~6 KB gzip).
        const landing = files
          .filter((file) => /assets\/Landing-[\w-]+\.js$/.test(file))
          .map((file) => ({ tag: 'link', attrs: { rel: 'modulepreload', href: `${base}${file}`, crossorigin: '' }, injectTo: 'head' }));
        return [...fonts, ...landing];
      },
    },
  };
}

// Stamps the commit into <meta name="vantaris-build">, so a deploy can be checked against the merge SHA.
function buildFingerprint() {
  let sha = process.env.VERCEL_GIT_COMMIT_SHA;
  if (!sha) {
    try {
      sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
      sha = 'unknown';
    }
  }
  return { name: 'vantaris-build', transformIndexHtml: (html) => html.replace('%VANTARIS_BUILD%', sha) };
}

// Deals per career level, counted at build time from the practice content seed (scripts/content.json,
// the source of supabase/schema.sql): the landing shows the counts without shipping the problems.
function dealsPerLevel() {
  const content = JSON.parse(readFileSync('scripts/content.json', 'utf8'));
  const level = Object.fromEntries(content.modules.map((m) => [m.id, m.tier]));
  const out = {};
  for (const p of content.problems) out[level[p.module]] = (out[level[p.module]] ?? 0) + 1;
  return out;
}

// `vite build` → the real app (Supabase + Razorpay).
// `vite build --mode demo` → a self-contained preview with a local backend.
// The alias swaps the whole backend module, so the real build never contains
// the preview code or the answer key.
export default defineConfig(({ mode, command }) => {
  // QA_BASE=/ serves the preview build at the root so deep links work (scripts/shots.mjs).
  const base = process.env.QA_BASE ?? (mode === 'demo' ? './' : '/');
  const production = command === 'build' && mode === 'production';
  return {
    plugins: [react(), buildFingerprint(), preloadFonts(base), ...(production ? [dropConsole()] : [])],
    base,
    // /dev/* sign-off pages: in dev, local builds and Vercel previews, never in
    // a Vercel production deployment (the routes and their chunks drop out).
    // Optional sculpts dropped in later (Tripo3D, Mixamo…): public/models/override-<name>.glb replaces
    // vale-<name>.glb for that figure (the app's Vale head still sits on its neck). Listed at build time, since a
    // missing file is answered by the SPA rewrite, not a 404.
    define: {
      __DEV_PAGES__: JSON.stringify(process.env.VERCEL_ENV !== 'production'),
      __DEALS_PER_LEVEL__: JSON.stringify(dealsPerLevel()),
      __VALE_OVERRIDES__: JSON.stringify(readdirSync('public/models').filter((f) => /^override-[\w-]+\.glb$/.test(f))),
    },
    resolve: {
      alias: {
        '@api-impl': fileURLToPath(new URL(mode === 'demo' ? './src/lib/api/demo.js' : './src/lib/api/real.js', import.meta.url)),
      },
    },
    // Production output carries no source maps, no comments, no license
    // banners, and no console or debugger statements.
    esbuild: production ? { drop: ['console', 'debugger'], legalComments: 'none' } : { legalComments: 'none' },
    build: {
      target: 'es2020',
      sourcemap: false,
      minify: 'esbuild',
      cssMinify: 'esbuild',
      chunkSizeWarningLimit: 1000,
      rollupOptions: mode === 'demo' ? {} : {
        output: {
          manualChunks(id) {
            // Transpiler helpers (class fields…) stay in their own tiny chunk, so the
            // app shell never depends on the lazy three.js chunk through them.
            if (/node_modules\/(@oxc-project\/runtime|@babel\/runtime)\//.test(id) || id.startsWith('\0')) return 'runtime';
            if (id.includes('node_modules/@supabase')) return 'supabase';
            if (/node_modules\/(react|react-dom|react-router|scheduler)\//.test(id)) return 'react';
            if (id.includes('node_modules/motion') || id.includes('node_modules/framer-motion')) return 'motion';
            // Post-processing is the landing's alone: left to the bundler, it lands in the landing's 3D chunk.
            if (/node_modules\/(postprocessing|@react-three\/postprocessing)\//.test(id)) return undefined;
            // Three.js only ever loads through a dynamic import (lazy 3D scenes).
            if (/node_modules\/(three|@react-three|react-reconciler|its-fine|zustand|suspend-react|react-use-measure)\//.test(id)) return 'three';
            return undefined;
          },
        },
      },
    },
    server: { port: 5173 },
  };
});
