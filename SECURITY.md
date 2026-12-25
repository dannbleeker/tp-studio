# TP Studio — Security

This document describes TP Studio's threat model, the mitigations in
place, known limitations, and how to report a vulnerability. It is
written for someone reviewing the app for production use inside a
business — and for future maintainers landing security-relevant
changes (so the trade-offs already considered don't have to be
re-derived from scratch).

Last reviewed: Session 177 (2026-06-05) — full refresh verified CLEAN across all 8 areas
(import/persistence trust boundary, evidence URL-scheme allowlist, markdown/HTML sanitization,
share-link decompression cap, localStorage/IndexedDB/File-System-Access, PWA scope + CSP, no secrets,
dependency CVEs); fixed F1 (revision restore now validates through `importFromJSON`). Re-verified clean
after the cross-doc links / `cloudType` / edge-rewire / edge-picker work — the import trust boundary
holds for every new optional field (`links` / `cloudType` / `coreProblem` strictly validated, malformed
entries dropped, prototype-pollution keys rejected), and cross-doc `links` are inert navigation metadata
(resolve only against already-open tabs via no-op-guarded `switchTab`/`selectEntity`, not a read/write
vector). `pnpm audit --prod`: no known vulnerabilities. Standing accepted-no-action: dagre unmaintained
(monitor `@dagrejs/dagre`), deprecated `unescape()` in `htmlExport` (no security impact). Findings +
walked-clean list in section 6 below. See CHANGELOG for full history.

---

## 1. What TP Studio is

A single-page PWA for drawing Theory of Constraints diagrams:
Evaporating Clouds, Current Reality Trees, Goal Trees, etc.

- Pure client app. No backend, no auth, no telemetry, no analytics.
- All persistence stays on the user's own device: documents and
  preferences in `localStorage`, plus the handles of files linked via
  "Save to file" / "Open from file" in IndexedDB.
- The app is served as static files from GitHub Pages and an Apex
  CNAME at https://tp-studio.struktureretsundfornuft.dk/.
- A service worker pre-caches the static bundle so the app works
  offline. The SW never proxies user data anywhere.
- There is no signup, no account, no server-side session. The same
  bundle is delivered to every visitor.

What that means for the threat model: TP Studio is closer to a
calculator-shaped local app than a SaaS. The valuable asset is the
user's own diagram and the integrity of the bundle they downloaded;
there is no central data store to breach.

## 2. Trust boundaries

There are three places untrusted data can enter the app:

| # | Boundary                | Entered by                                           | Trust level |
|---|-------------------------|------------------------------------------------------|-------------|
| 1 | User chat input         | Entity titles, descriptions, group labels, etc.      | Untrusted, but only the same user can see it |
| 2 | Imported documents      | JSON / CSV / Mermaid / FlyingLogic file uploads      | Untrusted — can come from anywhere |
| 3 | Share-link URL fragment | `#!share=<gzipped JSON>` pasted from outside         | Untrusted — anyone with the link can hand-craft the fragment |

The boundaries the app is **not** crossing:

- The app loads no third-party scripts, fonts, analytics, ads, or CDNs.
- The app makes no outbound `fetch()` to any other origin.
- No server-side state — there is no database to inject into and no
  account to take over.

One exception sits beside the app: the public project dashboard
(`public/dashboard.html`) is a separate static page that loads Chart.js
from jsDelivr (pinned version with an SRI hash) and fetches repository
data from `api.github.com` and `raw.githubusercontent.com`. It does not
read user documents.

Because every input source above only ever affects the rendering
user's own session, the worst a hostile payload can do is harm the
user that loaded it (e.g. crash their tab, render malicious
markdown). It cannot pivot to other users.

## 3. Mitigations in place

### 3.1 Content Security Policy

`index.html` ships a `<meta http-equiv="Content-Security-Policy">`
header that pins the app to its own origin:

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; connect-src 'self'; font-src 'self';
manifest-src 'self'; worker-src 'self'; object-src 'none';
base-uri 'self'; form-action 'none'
```

- `script-src 'self'` — no inline scripts; no external CDN scripts
  can be loaded even if injected.
- `style-src 'self' 'unsafe-inline'` — React Flow writes
  `style="transform:..."` on pan/zoom, so inline styles are
  required. Inline styles do **not** widen `script-src`.
- `connect-src 'self'` — even if an XSS escapes other mitigations,
  it cannot exfiltrate the document to a third-party endpoint.
- `object-src 'none'`, `base-uri 'self'`, `form-action 'none'` —
  shut common XSS escalation paths.

### 3.2 Markdown sanitization

Entity descriptions and group descriptions support Markdown. The
pipeline is:

1. `micromark` + `micromark-extension-gfm` parses Markdown to HTML.
2. `DOMPurify` sanitizes the HTML with a conservative allow-list.
3. The sanitized HTML is injected via `dangerouslySetInnerHTML`.

`DOMPurify` drops `<script>`, event handlers (`onclick=` etc.),
`javascript:` URLs, and similar XSS vectors by default. Markdown
links must use a safe scheme. After sanitizing, the renderer adds
`target="_blank"` with `rel="noopener noreferrer"` to external links, so
the opened page gets no `window.opener` handle.

### 3.3 SVG / HTML export sanitization

The static-HTML viewer export (`htmlExport.ts`) renders the diagram
into a self-contained HTML file. All document text (titles,
descriptions, author, assumption text) is HTML-escaped and shown as
plain text; Markdown is not rendered there. The viewer is a passive
read-only page with no executable scripts of its own (the embedded
document data is an `application/json` block).

### 3.4 Share-link payload defenses

Share links encode the document into the URL fragment as gzip +
URL-safe-base64. The decode path enforces three defenses:

1. **Hard cap on decompressed size**
   (`SHARE_LINK_MAX_DECOMPRESSED_BYTES = 5 MB`). A tiny gzip payload
   can expand to gigabytes (the "zip bomb" pattern); without a cap,
   `Response.text()` would happily allocate the whole stream and
   crash the tab. The decoder reads chunks and aborts when total
   bytes exceed the ceiling. The cap is 40× the largest realistic
   diagram.

2. **JSON-schema validation**
   (`importFromJSON` → `validateAndNormalizeDoc`). The decompressed
   text must parse as JSON and match the expected document shape
   (entities, edges, diagramType, etc.). Unexpected fields are
   stripped; missing required fields cause a hard reject.

3. **Browse Lock auto-engages**. After a successful share-link load,
   Browse Lock is turned on so the receiver cannot accidentally
   commit edits to the foreign document. The user must explicitly
   toggle the lock off to make changes.

### 3.5 Browse Lock authorization

Mutating commands wrap their handlers in `withWriteGuard()`. When
Browse Lock is on, the guard surfaces a toast and refuses to apply
the change. The Selection Toolbar also hides write-verbs while
Browse Lock is on so write affordances disappear instead of
greying-out.

This is a UX guardrail, not a privilege boundary — there is only
one user. But it makes accidental edits to share-linked or
example-loaded documents harder.

### 3.6 Dependency hygiene

- `pnpm audit --prod` is clean as of Session 135 (was 19
  vulnerabilities in `jspdf` 2.5.2 in Session 98; fixed by bumping to
  4.2.1; re-verified clean on the 2026-05-25 audit refresh).
- All dependencies are pinned via `pnpm-lock.yaml`.
- The build is deterministic from the lockfile.
- No dependencies load remote code at runtime.

### 3.7 Repo / supply-chain hygiene

- No `.env` files committed; the app has no secrets to keep.
- GitHub Actions are referenced by major-version tag; the one
  third-party action that receives repository secrets
  (`dawidd6/action-send-mail`) is pinned to a commit SHA.
  `peter-evans/create-pull-request` runs by tag and gets the job's
  short-lived `GITHUB_TOKEN`.
- The `gh-pages` deploy step uploads from `dist/` only, not source.
- `simple-git-hooks` runs `lint-staged` pre-commit; commits without
  passing Biome are rejected locally.

## 4. Known limitations

These are gaps the maintainer has thought about and accepted, with
the reasoning recorded so the trade-off isn't re-litigated:

- **`frame-ancestors` cannot be set via `<meta>`.** Per the CSP
  spec, `frame-ancestors` only works as an HTTP header. GitHub
  Pages does not let us set arbitrary response headers, so embedding
  the app in a hostile iframe (clickjacking) is best-effort
  defended. Since the app has no auth or destructive remote actions,
  the clickjacking attack surface is small — the worst an attacker
  can achieve is tricking the user into editing their own local
  document.

- **`style-src 'unsafe-inline'`.** React Flow's pan/zoom relies on
  inline `style="transform: ..."`. Dropping `'unsafe-inline'` would
  break canvas interaction. Inline styles cannot execute scripts;
  the relaxation does not affect `script-src`.

- **No SRI (subresource integrity) on the bundle.** Vite splits the
  app into many chunks; SRI would require generating hashes for
  each. The bundle is same-origin so this is one defense-in-depth
  layer we have not adopted.

- **`localStorage` is per-origin, not per-user.** Anyone with
  physical access to the browser can read or tamper with stored
  documents. This is the standard web-app trust model; users with
  sensitive diagrams should treat the browser profile the same as
  any other local document store.

- **Test hook in production bundle**. The `__TP_TEST__` global is
  only installed when the URL carries `?test=1`. It exposes
  helpers for Playwright to drive the canvas. Even with the URL
  flag set, the hooks only operate against the same-tab Zustand
  store — they cannot exfiltrate data or affect other tabs.

## 5. Reporting a vulnerability

TP Studio is an open-source side project. If you find a security
issue, please:

1. **Do not file a public GitHub issue.**
2. Email the maintainer (Dann Pedersen) directly — see the GitHub
   profile linked from the repo for current contact.
3. Include a description, reproduction steps, and (if known) the
   affected version / commit SHA.

The maintainer aims to acknowledge reports within 7 days. Because
the app has no backend and no users to notify, the remediation path
is: fix on `main` → push → CI green → deployed via GitHub Pages
automatically. Disclosure happens in CHANGELOG and a release tag.

## 6. Audit history

- **Session 135 (2026-05-25)** — Refresh against ~213 commits since
  Session 98. New code surfaces walked: Phase 1A/B/C entity-state +
  what-if speculation overlay, action-eligibility computation,
  `importedFrom` cross-doc reference, perf #26/#27 persistence changes
  (compact `JSON.stringify` instead of pretty, in-memory `lastCommittedRaw`
  cache, compact live-draft), `verbCommandRuns` lazy-catalogue registry,
  PWA `Check for updates` palette command, the six-slice canvas a11y
  push (ariaLabel stamping, focus rings, keyboard nav + edge creation).
  Findings:
  - **P3 (fixed)** — `clearLocalStorage()` did not reset the in-memory
    `lastCommittedRaw` cache introduced in perf #27. A subsequent
    `saveToLocalStorage()` would have written the stale pre-clear payload
    into the backup slot. Unreachable from the UI (no production caller)
    but a real cache/state mismatch; fix is a one-line `lastCommittedRaw
    = null` in `clearLocalStorage`, regression test added.
  - **Walked clean (no findings):**
    - `pnpm audit --prod`: 0 vulnerabilities.
    - No new `dangerouslySetInnerHTML`, `fetch`, `XMLHttpRequest`,
      `postMessage`, `eval`, or `new Function()` introduced in src/ since
      2026-05-15.
    - CSP `<meta>` policy (3.1) unchanged.
    - New persistence validators (`validateImportedFromRef`,
      `isAssumptionKind`, `Group.archived`, `Entity.state`,
      `validateCustomEntityClass`) are strict, with explicit type checks
      + emit-or-omit shape; reject shadowing built-in entity types.
    - `importedFrom.{sourceTitle,docId,importedAt}` render only as JSX
      text (React-escaped), never as `innerHTML`.
    - `runVerbCommand(id, store)` only invoked with `verb.paletteCommandId`
      from the compile-time `selectionVerbs` registry — not from any
      doc-derived string.
    - `speculationOverlay` lives only in the UI slice; not in
      `StoredPrefs`, not in `persistence.ts`, not in `exportToJSON` — no
      hypothetical-state-leak path.
    - `ariaLabel` strings built via string concatenation and passed into
      React's `aria-label` attribute (escaped).
    - PWA `checkForUpdate` only invokes
      `navigator.serviceWorker.getRegistration().update()` — same-origin,
      no user-controlled input.

- **Session 98 (2026-05-15)** — Full 12-area security audit. Findings:
  - **P0 (fixed)** — 19 CVEs in `jspdf` 2.5.2 (2 critical: Local
    File Inclusion + HTML Injection in New Window). Resolved by
    bumping to 4.2.1.
  - **P1 (fixed)** — No CSP. Added meta-tag policy locking the app
    to same-origin.
  - **P1 (fixed)** — Unbounded decompression in `parseShareHash`.
    Added 5 MB ceiling with chunked-read enforcement.
  - **P2 (deferred)** — Inert `<a href="#" onclick="return false;">`
    in the exported HTML viewer. Looks like an event handler to a
    skim audit but is functionally equivalent to a `<span>`. Will
    be cleaned up opportunistically.
