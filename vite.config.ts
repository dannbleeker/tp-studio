/// <reference types="vitest" />
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { visualizer } from 'rollup-plugin-visualizer';
import { defineConfig, type Plugin } from 'vite';
import checker from 'vite-plugin-checker';
import { VitePWA } from 'vite-plugin-pwa';
import {
  FLYING_LOGIC_FILE_EXTENSIONS,
  FLYING_LOGIC_FILE_MIME,
} from './src/services/pwa/fileHandlerTypes';

const here = path.dirname(fileURLToPath(import.meta.url));

// ── Offline strategy: one source of truth ──────────────────────────────
//
// Three places have to agree on which emitted chunks are "on-demand
// vendor": the precache `globIgnores` (keep them OUT of install), the
// `runtimeCaching` regex (cache them when they're finally fetched), and
// the warm-up manifest (tell the app which URLs to pull on idle). They
// drifted silently before — a chunk added to one list and not the others
// is invisible until a user is offline. Derive all three from this array
// so that can't happen.
const ON_DEMAND_VENDOR_CHUNKS = ['jspdf', 'html2canvas', 'pptxgen', 'MarkdownPreview'] as const;

const ON_DEMAND_VENDOR_GLOBS = ON_DEMAND_VENDOR_CHUNKS.map((name) => `assets/${name}*.js`);

const ON_DEMAND_VENDOR_PATTERN = new RegExp(`/assets/(${ON_DEMAND_VENDOR_CHUNKS.join('|')})`);

// The practitioner book, copied into `public/` by
// `scripts/build-docs-bundle.mjs`. Name-stable (not content-hashed), so
// unlike the chunks above these can be listed literally. Filtered against
// the filesystem at build time because a `vite build` run without the
// `prebuild` step won't have them, and a manifest entry that 404s would
// make the warm-up look broken.
const DEFERRED_BOOK_FILES = [
  'Causal-Thinking-with-TP-Studio.pdf',
  'Causal-Thinking-with-TP-Studio.epub',
];

/** Read at runtime by `src/services/pwa/offlineWarmup.ts`. */
const OFFLINE_WARMUP_MANIFEST = 'offline-warmup.json';

/**
 * Emit `offline-warmup.json` listing the content-hashed URLs the app
 * should fetch on idle. The hashes only exist after the bundle is
 * generated, so the list cannot be authored by hand or by the runtime —
 * it has to be handed down from the build.
 *
 * Two tiers, and the ordering is the point: `assets` are the chunks that
 * make a *feature* work offline (export, markdown preview) and are a few
 * hundred KB; `deferred` is ~5 MiB of book. A single flat list would let
 * the book's download delay the chunks behind it.
 *
 * `sizes` maps each of those paths to its approximate transfer size, so the
 * About panel can say what pressing "Download now" will cost BEFORE it is
 * pressed — the one number that decides whether to spend a two-minute wifi
 * window or a tethered connection on it. It has to come from the build:
 * asking the network (a `HEAD` per file) is exactly the metered round trip
 * the figure exists to let the user avoid. Readers treat `sizes` as
 * optional, so a deploy made before it existed still warms and still counts.
 */
function offlineWarmupManifest(): Plugin {
  return {
    name: 'tp-studio:offline-warmup-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter((fileName) => ON_DEMAND_VENDOR_PATTERN.test(`/${fileName}`))
        .sort();
      const deferred = DEFERRED_BOOK_FILES.filter((name) =>
        existsSync(path.join(here, 'public', name))
      );
      const sizes: Record<string, number> = {};
      for (const name of assets) {
        const entry = bundle[name];
        const source = entry?.type === 'chunk' ? entry.code : (entry?.source ?? '');
        // Gzipped, not raw: GitHub Pages serves these compressed, and the raw
        // length would overstate the download by ~3x for JS — an over-estimate
        // is still a lie to someone budgeting a short window.
        sizes[name] = gzipSync(Buffer.from(source)).length;
      }
      for (const name of deferred) {
        // On-disk size for the book: PDF and EPUB are already-compressed
        // containers, so the wire size is the file size, and gzipping ~5 MiB
        // at every build to learn that would be waste.
        sizes[name] = statSync(path.join(here, 'public', name)).size;
      }
      this.emitFile({
        type: 'asset',
        fileName: OFFLINE_WARMUP_MANIFEST,
        source: `${JSON.stringify({ assets, deferred, sizes }, null, 2)}\n`,
      });
    },
  };
}

// Session 111 — About TP Studio dialog needs build-time metadata
// (version, build date, copyright string). Read `package.json` once
// and compute the copyright years string from the current calendar
// year: "2026" through Dec 31 2026, then "2026–2027" from Jan 1 2027,
// "2026–2028" from Jan 1 2028, etc. Auto-rolls forward every January
// without any code edit — each new production build picks it up.
const pkg = JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8')) as {
  version: string;
};
const __APP_VERSION__ = pkg.version;
const __BUILD_DATE__ = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
const __COPYRIGHT_YEARS__ = (() => {
  const y = new Date().getFullYear();
  return y <= 2026 ? '2026' : `2026–${y}`;
})();

// Session 136 — surface the latest security-audit pointer in the
// About dialog so it auto-refreshes whenever SECURITY.md's "Last
// reviewed" line changes. Extract just the `Session N (YYYY-MM-DD)`
// segment of that line — the bullet keeps the trail short. The
// fallback covers the case where SECURITY.md is missing or the line
// shape changed; we don't want a missing audit string to fail the
// build.
const __SECURITY_AUDIT_LABEL__ = (() => {
  try {
    const md = readFileSync(path.join(here, 'SECURITY.md'), 'utf8');
    const m = md.match(/^Last reviewed:\s*(Session\s+\d+\s*\([\d-]+\))/m);
    return m ? m[1] : 'see Security & threat model';
  } catch {
    return 'see Security & threat model';
  }
})();

export default defineConfig(({ command, mode }) => ({
  define: {
    __APP_VERSION__: JSON.stringify(__APP_VERSION__),
    __BUILD_DATE__: JSON.stringify(__BUILD_DATE__),
    __COPYRIGHT_YEARS__: JSON.stringify(__COPYRIGHT_YEARS__),
    __SECURITY_AUDIT_LABEL__: JSON.stringify(__SECURITY_AUDIT_LABEL__),
  },
  // Session 85 / #18 — vite-plugin-checker runs `tsc --noEmit` (and
  // Biome lint) in a worker alongside the dev server and surfaces
  // errors as a browser overlay. Without it, type errors are only
  // caught at `pnpm build` time (or by the editor's own tsserver,
  // which can lag). Dev-only — `pnpm build` already runs `tsc
  // --noEmit` ahead of `vite build`, so adding the checker plugin
  // there would just duplicate the work. The `command === 'serve'`
  // guard keeps the build step's plugin list untouched.
  plugins: [
    // Session 118 enabled the React Compiler (`babel-plugin-react-
    // compiler`). Session 119 disabled it again after the perf-trace
    // comparison against Session 108's baseline showed mixed results:
    //
    //   • all-actions p95: 5.68 → 3.09 ms (−45%, win)
    //   • edit-heavy p95: 9.10 → 17.21 ms (+89%, loss)
    //   • +24 KB gz on the eager index chunk
    //   • Two CI e2e regressions (delete-flow + chapter14 screenshot
    //     both timed out on `getByRole('button')` clicks — the kind of
    //     interaction the Compiler's auto-memoization could perturb)
    //
    // For our specific workload — a doc-editing app where rapid
    // small mutations are the hot path — the Compiler's instrumentation
    // overhead doesn't pay back the win it delivers on rarer
    // interaction patterns. The plugin install + this config stays in
    // the tree as a one-line opt-in for a future re-evaluation when
    // either the Compiler matures further or our hot path shifts.
    //
    // To re-enable: uncomment the `babel.plugins` line below.
    react({
      // babel: {
      //   plugins: [['babel-plugin-react-compiler', { target: '19' }]],
      // },
    }),
    // Session 126 — Tailwind v4 Vite plugin. Replaces v3's
    // postcss-plugin + autoprefixer pair. Reads the CSS-first config
    // from `src/styles/index.css`'s `@theme` block.
    tailwindcss(),
    // Session 114 — `rollup-plugin-visualizer` emits a
    // `dist/bundle-stats.html` treemap. Session 135 / Perf #14 — gate it
    // behind `--mode analyze` (run via `pnpm visualize`) so the normal
    // `pnpm build` (and CI) skip the treemap emit entirely rather than
    // paying ~50 ms + writing a ~1.6 MB HTML file on every build. Using
    // Vite's `--mode` keeps this cross-platform (no shell env-var
    // syntax). The HTML file is gitignored.
    ...(mode === 'analyze'
      ? [
          visualizer({
            filename: 'dist/bundle-stats.html',
            gzipSize: true,
            brotliSize: true,
            template: 'treemap',
          }),
        ]
      : []),
    ...(command === 'serve'
      ? [
          checker({
            typescript: true,
            biome: { command: 'check', flags: '' },
            // Overlay defaults to on; setting it explicit makes the
            // intent obvious and pins the contract if future plugin
            // versions flip the default.
            overlay: { initialIsOpen: false },
          }),
        ]
      : []),
    // Emits `offline-warmup.json` next to the bundle. Must run in the same
    // build as VitePWA below, which globs it off disk at `closeBundle`.
    offlineWarmupManifest(),
    // Session 89 — PWA wiring. `registerType: 'prompt'` means we
    // surface an explicit "New version available" toast (via
    // `src/services/pwaUpdate.ts`) instead of force-reloading the
    // tab when a new SW lands. The precache glob covers every asset
    // type the build emits today (JS / CSS / HTML / icons / fonts);
    // `navigateFallback` makes the SW behave correctly for an SPA so
    // any deep link served by GitHub Pages falls back to index.html.
    // Dev-mode SW is disabled — the plugin's defaults caused a
    // confusing reload loop in earlier prototypes and we have no
    // reason to debug the SW flow during normal dev.
    VitePWA({
      registerType: 'prompt',
      workbox: {
        // Session 136 added `.pdf` + `.epub` here so the book artifacts
        // (`docs/guide/Causal-Thinking-with-TP-Studio.{pdf,epub}`, copied
        // into `public/` by `scripts/build-docs-bundle.mjs`) pre-cached on
        // install instead of waiting for a first online open. The goal was
        // right — offline-from-first-launch — but the mechanism was wrong,
        // and it has now been reverted. Why:
        //
        // Workbox precaching is ALL-OR-NOTHING. Every entry in the manifest
        // is fetched during the SW `install` event; if any single request
        // fails — flaky network, tab closed early, corporate proxy hiccup —
        // `install` rejects, the worker never activates, and the origin ends
        // up with NO cache at all. The next offline open is then the
        // browser's "No internet access" page, which is strictly worse than
        // the problem Session 136 set out to fix.
        //
        // The book was sized at "~1 MB" when that decision was made. It has
        // since grown to 3.27 MiB (PDF) + 2.02 MiB (EPUB) — measured against
        // the live sw.js — which is 5.29 of the precache's 5.94 MiB, i.e.
        // 89% of a ~6 MiB all-or-nothing install for two documents most
        // visitors never open. Dropping them takes the install to ~0.65 MiB
        // across ~92 entries: a far narrower failure window.
        //
        // The offline story is preserved, just moved off the install-
        // critical path: the `CacheFirst` rule below still caches the book
        // on first open, and `src/services/pwa/offlineWarmup.ts` pulls it in
        // on idle after first paint (second tier, behind the export chunks).
        //
        // `json` is here for `offline-warmup.json` — the warm-up manifest
        // emitted by `offlineWarmupManifest()` above, which the app must be
        // able to read while offline for the warm-up to ever re-run.
        globPatterns: ['**/*.{js,css,html,svg,png,webp,ico,woff2,json}'],
        // A tripwire, not headroom. Session 136 raised this to 4 MiB to let
        // the book in, which meant the PDF tripling in size was silently
        // absorbed rather than flagged. Nothing precached today comes close
        // to 1 MiB (the largest is the ~375 KB index chunk), so this ceiling
        // sits ~2.7x above the real high-water mark: comfortable for normal
        // growth, loud the moment a multi-MiB artifact tries to rejoin the
        // install manifest. Workbox warns and skips an oversize file rather
        // than failing the build, so the failure mode is "that file isn't
        // precached" — visible in the build log — not a silently bloated
        // install.
        maximumFileSizeToCacheInBytes: 1024 * 1024,
        // Session 114 — exclude the bundle-stats.html treemap emitted
        // by rollup-plugin-visualizer (~1.6 MB, dev-only artifact).
        // Session 132 / Tier 3 #31 — also exclude the PDF-export
        // vendors. jspdf and html2canvas (plus svg2pdf until Session 225) added
        // up to ~672 KB raw (~220 KB gz) of bytes that 95% of users
        // never touch on first visit. They're lazy-loaded behind the
        // export menu and runtime-cached below so the first export
        // still works offline once the user has performed it once.
        // The win is the cold first-visit precache download for
        // users who never export.
        //
        // Session 134 — pptxgen joins the vendor exclusion list when
        // PowerPoint export shipped (~368 KB raw / ~123 KB gz). Same
        // logic: lazy-loaded behind the Export… picker; runtime-cached
        // below for offline use after first invocation.
        //
        // Session 135 / Perf #34 added the MarkdownPreview chunk to the
        // same set: micromark + the GFM extensions + DOMPurify (~75 KB raw
        // / ~25 KB gz), lazy-loaded behind the description markdown-preview
        // toggle that most first-time visitors never open. (The small
        // dialog chunks — CommandPalette, PatternLibrary, Walkthrough —
        // stay precached: core UX, a few KB each, so deferring them would
        // risk offline-first breakage for no meaningful bandwidth gain.)
        // `stats*.json` is left out so the dashboard shows today's numbers: precached,
        // they stayed at whatever they were when the app was last updated.
        globIgnores: [
          'bundle-stats.html',
          'stats.json',
          'stats-history.json',
          ...ON_DEMAND_VENDOR_GLOBS,
        ],
        navigateFallback: '/index.html',
        // The SPA fallback must NOT swallow the standalone .html pages hosted
        // alongside the app shell (dashboard.html, user-guide.html, notices.html,
        // security.html). They're precached and served by GitHub Pages directly;
        // without this denylist the service worker rewrites a *navigation* to any
        // of them into index.html (the app) — which is exactly what made
        // `/dashboard.html` open the editor instead of the dashboard. The app's
        // own deep links are extensionless (root + query/hash), so denying every
        // `.html` path from the fallback is safe and future-proofs any new page.
        // `.pdf` / `.epub` joined the denylist once the book left `globPatterns`
        // and became a runtime-cached download. Route order in the generated
        // worker is what makes this necessary: workbox emits the NavigationRoute
        // FIRST, and the Router matches in registration order, so the SPA
        // fallback claimed the book before the CacheFirst rule below ever saw
        // it. Clicking "PDF" or "EPUB" therefore opened a second copy of the app
        // — verified in a real browser against the production build, where a
        // *navigation* to the book returned `text/html` (index.html byte for
        // byte) while a `fetch()` of the same URL returned the real 3,427,524
        // byte `application/pdf`. Only navigations were affected, which is why
        // the runtime cache looked healthy and nothing in the build complained.
        navigateFallbackDenylist: [/^\/api\//, /\.html$/, /\.(?:pdf|epub)$/],
        // Session 114 — runtime-cache the practitioner book. It is now
        // 3.27 MiB (PDF) + 2.02 MiB (EPUB), and deliberately out of the
        // precache `globPatterns` so the first-visit install isn't bloated
        // by documents most users won't immediately open. But when a user
        // does open one
        // (from the AboutDialog), workbox now caches the response so
        // subsequent visits — including offline ones — serve from the
        // SW. `CacheFirst` because the PDF only changes when we
        // rebuild + redeploy, in which case Vite's hashed-asset
        // pipeline normally invalidates the cache; for a name-stable
        // path like this one we cap the cache age explicitly so
        // stale-but-valid responses don't linger forever.
        //
        // Session 132 / Tier 3 #31 — same pattern applied to the
        // PDF-export vendor chunks. The chunks are content-hashed by
        // Vite, so a redeploy emits a new filename and the SW fetches
        // the new chunk on demand; the cached old one ages out.
        runtimeCaching: [
          {
            // Fresh when online, last seen when not. See `globIgnores`.
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && /\/stats(-history)?\.json$/.test(url.pathname),
            handler: 'NetworkFirst',
            options: { cacheName: 'tp-studio-stats-v1', expiration: { maxEntries: 2 } },
          },
          {
            // The book, in both formats. `.epub` joined `.pdf` here when the
            // pair came back out of the precache — without it the EPUB would
            // have been the one artifact with no offline path at all.
            // Name-stable paths (no content hash), so the age cap below is
            // what eventually propagates a rebuilt book; the hashed-asset
            // pipeline can't do it for us here.
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\.(pdf|epub)$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              // Kept at `-pdf-v1` deliberately even though it now holds the
              // EPUB too: renaming would orphan the cache every existing
              // install already filled, leaving dead bytes behind in exactly
              // the storage budget this session is trying to protect.
              cacheName: 'tp-studio-pdf-v1',
              expiration: {
                // 4 = PDF + EPUB + one rebuilt pair ageing out.
                maxEntries: 4,
                // 30 days; long enough to be useful offline, short
                // enough that a rare rebuild eventually propagates.
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
            },
          },
          {
            // Hashed asset filenames keep this regex stable across rebuilds.
            // Built from the same constant as `globIgnores` and the warm-up
            // manifest so a sixth on-demand chunk can't be excluded from the
            // precache without also being runtime-cached and warmed.
            //
            // Passed as a RegExp *value*, NOT wrapped in a callback. workbox
            // serialises a function `urlPattern` by stringifying its source
            // into `sw.js`, which silently drops the closure — a callback
            // reading `ON_DEMAND_VENDOR_PATTERN` compiles to a dangling
            // identifier, throws `ReferenceError` inside the worker, and the
            // route never matches. The failure is invisible from the build
            // (and even from the warm-up, which sees `response.ok` because
            // the throw falls through to the network): the only symptom is
            // that nothing is ever cached. A RegExp is serialised as a
            // literal, so it survives. `check-service-worker.mjs` asserts the
            // generated worker carries the real pattern.
            //
            // A RegExp urlPattern is tested against the full URL, and workbox
            // only honours a cross-origin match that starts at index 0. This
            // pattern begins with `/assets/`, so a third-party URL can never
            // satisfy it — the same same-origin guarantee the callback gave.
            urlPattern: ON_DEMAND_VENDOR_PATTERN,
            handler: 'CacheFirst',
            options: {
              cacheName: 'tp-studio-export-vendor-v1',
              expiration: {
                // The idle warm-up now fetches all five chunks in one pass,
                // so the old ceiling of 10 held barely two deploys' worth of
                // hashed names before evicting a chunk a user had already
                // paid for. 20 = four deploys of headroom.
                maxEntries: 20,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
            },
          },
        ],
      },
      manifest: {
        name: 'TP Studio',
        short_name: 'TP Studio',
        description:
          'Theory of Constraints diagramming tool — CRTs, FRTs, PRTs, TTs, Goal Trees, and Evaporating Clouds.',
        theme_color: '#6366f1',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icon-192-maskable.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: '/icon-512-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        // Double-click a Flying Logic file → launch the installed TP Studio and
        // hand it the file (consumed by `registerLaunchFileHandler`). Chromium
        // only; the association is offered when the user installs the PWA.
        file_handlers: [
          {
            action: '/',
            accept: { [FLYING_LOGIC_FILE_MIME]: [...FLYING_LOGIC_FILE_EXTENSIONS] },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.join(here, 'src'),
      // Session 89 — `virtual:pwa-register` is a virtual module
      // generated by `vite-plugin-pwa`; vitest's transform pipeline
      // can't resolve it during unit tests. Alias it to a small stub
      // in tests/ so the import resolves without dragging the real
      // SW registration code into jsdom.
      ...(process.env.VITEST
        ? { 'virtual:pwa-register': path.join(here, 'tests', 'stubs', 'virtual-pwa-register.ts') }
        : {}),
    },
  },
  // Session 126 — Tailwind v4 ships its own Vite plugin
  // (`@tailwindcss/vite`) that replaces the v3 postcss-plugin + autoprefixer
  // pair. The plugin reads the CSS-first config from `src/styles/index.css`
  // (`@theme` block) and handles vendor-prefixing internally.
  build: {
    // Split heavy vendor libs into their own chunks so a feature commit
    // only invalidates one chunk's cache, and html-to-image (only used by
    // the PNG exporter) ships as a separate chunk that loads on demand.
    rollupOptions: {
      output: {
        // Session 125 — Vite 8 ships Rolldown by default; its manualChunks
        // API expects a function, not an object map. The function form is
        // also more flexible (we can match on path substrings, not just
        // exact package names). Each branch must return the same name we
        // used in the object form so `bundle-budget.json` continues to
        // measure the same chunks.
        //
        // Session 118 — `react-dom/client` matched explicitly. In React 19
        // the createRoot renderer lives at `react-dom/client`; without this,
        // `cjs/react-dom-client.production.js` (~93 KB gz) leaks into the
        // index chunk because the bundler doesn't auto-resolve subpath
        // exports into the parent package's chunk.
        //
        // Session 81 — `dagre` deliberately NOT pinned to the flow chunk so
        // it can be code-split. `useGraphPositions` lazy-loads
        // `@/domain/layout` via `await import()`, which lets the bundler
        // place dagre in its own chunk that only loads when an auto-layout
        // diagram (non-EC) is first laid out. ~25 KB gz off the eager
        // critical path.
        manualChunks: (id) => {
          if (id.includes('node_modules/react-dom/') || id.includes('node_modules/react/')) {
            return 'react';
          }
          if (id.includes('node_modules/@xyflow/react/')) return 'flow';
          // Session 135 / Perf #13 — `lucide-react` is deliberately NOT
          // pinned to its own chunk anymore. The old `return 'icons'`
          // forced *every* imported icon — including ones used only by
          // lazy dialogs (Settings / History / Export) — into a single
          // chunk that the eager index pulls in, so the whole catalogue
          // loaded on first paint. Letting Rollup co-locate each icon
          // with its consuming chunk pushes lazy-only icons into their
          // lazy chunks and keeps just the eagerly-used glyphs in index;
          // measured eager index dropped ~16 KB gz (86 → 70).
          return undefined;
        },
      },
    },
  },
  // Session 84 — persist Vitest's transform cache across runs so the
  // dev-loop `pnpm test:watch` and the explicit `pnpm test` skip
  // recompiling unchanged files. ~50s cold run drops to ~5–10s warm.
  // The cache dir is gitignored alongside `dist/` and `coverage/`.
  //
  // Session 125 — vitest 4 moved this from `test.cache.dir` to the top-level
  // Vite `cacheDir`. Using the Vite key directly avoids the v4 deprecation
  // warning while keeping the same on-disk location.
  cacheDir: 'node_modules/.cache/vitest',
  test: {
    environment: 'jsdom',
    globals: false,
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'src/**/*.test.ts', 'src/**/*.test.tsx'],
    // Session 130 — flag slow tests so a future regression doesn't hide
    // inside the perf-bench files. The validators perf-bench runs ~6 s
    // (intentionally — it's a 10k-iteration report); 5000 ms is generous
    // enough to skip that one while catching unintended slowdowns in the
    // domain / store / component suites.
    slowTestThreshold: 5000,
    coverage: {
      // V8 is the bundled provider — no extra dep to install. JSON + text
      // covers both human reading and tooling consumers (codecov etc.).
      provider: 'v8',
      // `json-summary` produces `coverage/coverage-summary.json`, which
      // `scripts/pin-coverage-thresholds.mjs` reads to update the
      // measured floor. The plain `json` reporter (full details) is
      // kept for IDE consumers / external tools.
      reporter: ['text', 'json', 'json-summary', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.d.ts',
        'src/**/*.test.{ts,tsx}',
        'src/main.tsx', // entry shim — covered transitively
        'src/vite-env.d.ts',
      ],
      // Coverage thresholds are deliberately a *floor* — they fail CI
      // if coverage drops below these numbers. Workflow for tightening:
      //
      //   1. Run `pnpm test:coverage` locally.
      //   2. Read the bottom-of-output summary table (per-metric %).
      //   3. Replace the numbers below with (measured % − 2) so future
      //      drift is caught while leaving 2% slop for noise.
      //   4. Commit; CI now guards the new floor.
      //
      // Today's numbers are the conservative starting set — actual
      // measured coverage on a green run should exceed them. Bump after
      // the first CI run with `@vitest/coverage-v8` installed reports
      // the real baseline.
      thresholds: {
        lines: 94,
        statements: 92,
        functions: 92,
        branches: 82,
      },
    },
  },
}));
