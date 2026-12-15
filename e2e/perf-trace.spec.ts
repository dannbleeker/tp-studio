import { mkdir, open as openFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * Sessions 106-108 — Chrome DevTools Protocol traces of scripted
 * 100-entity interaction sequences on the production build.
 *
 * Two scenarios so we can compare bottlenecks across interaction
 * styles:
 *
 *   1. **all-actions** (original Session 106 scenario) — pan, zoom,
 *      drag, edit, snapshot. Visual-heavy. Surfaces layout-thrash
 *      and pan/zoom costs.
 *   2. **edit-heavy** (Session 108 addition) — title edits, type
 *      changes, edge polarity cycling, repeated mutations. No pan
 *      or zoom. Isolates the store-update + reconciliation path.
 *      Item N3 from the Session 106 followups was: "the current
 *      trace over-samples pan/zoom because that's what the spec
 *      drives. An editing-heavy trace would isolate the typing
 *      path and might surface different bottlenecks."
 *
 * Each test captures its own trace, writes its own summary, and
 * uploads its own artifact. The artifact upload step uses a glob
 * (`perf-trace-output/*.json`) so both files land in the same
 * `perf-trace` artifact.
 *
 * Not part of regular CI. Gated on `PERF_TRACE=1` env var so it
 * skips by default. Run with:
 *
 *     PERF_TRACE=1 pnpm exec playwright test e2e/perf-trace.spec.ts
 */

const SKIP_PERF = process.env.PERF_TRACE !== '1';

interface TraceEvent {
  cat?: string;
  name?: string;
  ph?: string;
  dur?: number;
  ts?: number;
}

/**
 * Incremental extractor for the Chrome trace JSON
 * (`{"traceEvents":[{...},{...}],"metadata":{...}}`). It tracks object
 * depth and string state across chunk boundaries and JSON.parses each
 * depth-2 object (one trace event) on its own, so memory is bounded by
 * the largest single event rather than the whole trace. The `metadata`
 * object sits at depth 2 too; it has no `ph`, so the summary ignores it.
 * Only the fields the summary reads are kept.
 */
function createTraceEventExtractor(): { push: (text: string) => void; events: TraceEvent[] } {
  const events: TraceEvent[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let current: string[] = [];
  let segmentStart = -1;
  const push = (text: string): void => {
    segmentStart = depth >= 2 ? 0 : -1;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (inString) {
        if (escaped) escaped = false;
        else if (c === 0x5c) escaped = true;
        else if (c === 0x22) inString = false;
        continue;
      }
      if (c === 0x22) inString = true;
      else if (c === 0x7b) {
        depth += 1;
        if (depth === 2) {
          current = [];
          segmentStart = i;
        }
      } else if (c === 0x7d) {
        if (depth === 2) {
          current.push(text.slice(segmentStart, i + 1));
          segmentStart = -1;
          const e = JSON.parse(current.join('')) as TraceEvent;
          const kept: TraceEvent = {};
          if (e.cat !== undefined) kept.cat = e.cat;
          if (e.name !== undefined) kept.name = e.name;
          if (e.ph !== undefined) kept.ph = e.ph;
          if (e.dur !== undefined) kept.dur = e.dur;
          if (e.ts !== undefined) kept.ts = e.ts;
          events.push(kept);
          current = [];
        }
        depth -= 1;
      }
    }
    if (segmentStart >= 0) current.push(text.slice(segmentStart));
  };
  return { push, events };
}

/**
 * Capture a CDP trace while `scenario(page)` runs, then write the
 * trace to disk and print a summary to stdout.
 */
async function runScenarioWithTrace(
  page: Page,
  slug: string,
  scenario: (page: Page) => Promise<void>
): Promise<void> {
  const tracePath = `perf-trace-output/perf-trace-${slug}.json`;

  // Start CDP trace. Categories selected to capture JS execution,
  // layout/style/paint events, and React user-timing marks.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Tracing.start', {
    categories:
      'disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame,blink.user_timing,v8.execute,blink,cc,gpu,blink.style,blink.animations,disabled-by-default-v8.cpu_profiler',
    transferMode: 'ReturnAsStream',
  });

  await scenario(page);

  // Stop trace + drain the IO stream.
  const traceStreamHandle = await new Promise<string>((resolve, reject) => {
    cdp.on('Tracing.tracingComplete', (event: { stream?: string }) => {
      if (event.stream) resolve(event.stream);
      else reject(new Error('No stream returned from Tracing.tracingComplete'));
    });
    cdp.send('Tracing.end').catch(reject);
  });
  // Session 222 — the edit-heavy trace outgrew V8's max string length
  // (~512 MiB), so `traceJson += chunk` threw `RangeError: Invalid string
  // length` on most weekly runs since 2026-11. Never hold the whole trace
  // as one string: append each chunk to disk as it arrives, and pull the
  // events out incrementally. Dropping the cpu_profiler category would
  // also shrink it, but that changes the measured overhead and invalidates
  // perf-baseline.json, so the capture stays as-is.
  await mkdir(dirname(tracePath), { recursive: true });
  const traceFile = await openFile(tracePath, 'w');
  const extractor = createTraceEventExtractor();
  try {
    while (true) {
      const chunk = (await cdp.send('IO.read', { handle: traceStreamHandle })) as {
        data?: string;
        eof?: boolean;
        base64Encoded?: boolean;
      };
      if (chunk.data) {
        const text = chunk.base64Encoded
          ? Buffer.from(chunk.data, 'base64').toString('utf8')
          : chunk.data;
        await traceFile.write(text);
        extractor.push(text);
      }
      if (chunk.eof) break;
    }
  } finally {
    await traceFile.close();
  }
  await cdp.send('IO.close', { handle: traceStreamHandle });

  const events = extractor.events;
  const traceSizeBytes = (await stat(tracePath)).size;

  let totalScriptDur = 0;
  let totalLayoutDur = 0;
  let totalPaintDur = 0;
  const longTaskList: { name: string; ms: number }[] = [];
  const eventNameTotals = new Map<string, { count: number; totalMs: number }>();
  // Session 108b — collect every scripting-task duration so we can
  // report percentiles. The count-over-50ms metric turned out to be
  // single-sample-noisy because many tasks sit right at the 50ms
  // threshold; percentiles give a more stable signal.
  const scriptTaskDurations: number[] = [];

  for (const e of events) {
    if (e.ph !== 'X' || typeof e.dur !== 'number') continue;
    const name = e.name ?? '';
    const durMs = e.dur / 1000;
    const agg = eventNameTotals.get(name) ?? { count: 0, totalMs: 0 };
    agg.count += 1;
    agg.totalMs += durMs;
    eventNameTotals.set(name, agg);
    if (
      name.includes('EvaluateScript') ||
      name.includes('FunctionCall') ||
      name.includes('V8.Execute') ||
      name === 'RunMicrotasks' ||
      name === 'RunTask'
    ) {
      totalScriptDur += e.dur;
      scriptTaskDurations.push(durMs);
      if (e.dur > 50_000) {
        longTaskList.push({ name, ms: +durMs.toFixed(1) });
      }
    } else if (name.includes('Layout') || name === 'UpdateLayoutTree') {
      totalLayoutDur += e.dur;
    } else if (name === 'Paint' || name === 'CompositeLayers' || name.includes('Paint')) {
      totalPaintDur += e.dur;
    }
  }
  longTaskList.sort((a, b) => b.ms - a.ms);

  /**
   * Compute percentile of a sorted array. Standard nearest-rank
   * percentile — for `p = 95` and an array of length N, returns the
   * element at index `ceil(N * 0.95) - 1`. Stable enough for the
   * single-sample comparison we're doing here.
   */
  const percentile = (sortedAsc: number[], p: number): number => {
    if (sortedAsc.length === 0) return 0;
    const idx = Math.max(
      0,
      Math.min(sortedAsc.length - 1, Math.ceil(sortedAsc.length * (p / 100)) - 1)
    );
    return sortedAsc[idx] ?? 0;
  };
  scriptTaskDurations.sort((a, b) => a - b);
  const scriptingPercentiles = {
    p50_ms: +percentile(scriptTaskDurations, 50).toFixed(2),
    p75_ms: +percentile(scriptTaskDurations, 75).toFixed(2),
    p95_ms: +percentile(scriptTaskDurations, 95).toFixed(2),
    p99_ms: +percentile(scriptTaskDurations, 99).toFixed(2),
    max_ms: +(scriptTaskDurations[scriptTaskDurations.length - 1] ?? 0).toFixed(2),
    count: scriptTaskDurations.length,
  };
  const byCount = [...eventNameTotals.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 10)
    .map(([name, { count, totalMs }]) => ({ name, count, total_ms: +totalMs.toFixed(1) }));
  const byTime = [...eventNameTotals.entries()]
    .sort((a, b) => b[1].totalMs - a[1].totalMs)
    .slice(0, 10)
    .map(([name, { count, totalMs }]) => ({ name, count, total_ms: +totalMs.toFixed(1) }));

  const summary = {
    scenario: slug,
    events: events.length,
    totals_ms: {
      scripting: +(totalScriptDur / 1000).toFixed(1),
      layout: +(totalLayoutDur / 1000).toFixed(1),
      paint: +(totalPaintDur / 1000).toFixed(1),
    },
    // Session 108b — per-task percentiles. More stable single-sample
    // signal than `long_tasks.count_over_50ms`, which is sensitive to
    // tasks sitting right at the threshold and shifted by GC pause
    // timing. Compare p95/p99 across runs to detect real regressions;
    // count_over_50ms still useful for "user-felt jank" framing.
    scripting_percentiles: scriptingPercentiles,
    long_tasks: {
      count_over_50ms: longTaskList.length,
      total_ms: +longTaskList.reduce((s, t) => s + t.ms, 0).toFixed(1),
      items: longTaskList,
    },
    hottest_events: {
      by_count: byCount,
      by_time: byTime,
    },
    trace_path: tracePath,
    trace_size_kb: +(traceSizeBytes / 1024).toFixed(1),
  };

  // Session 132 — also persist the summary alongside the raw trace so
  // the regression-check workflow (Tier 3 #12) can diff it against
  // `perf-baseline.json` without re-parsing the multi-MB raw trace.
  // The summary file is small (~2 KB), gitignored, and lives in the
  // same `perf-trace-output/` artifact bucket the raw trace uses.
  const summaryPath = `perf-trace-output/perf-trace-${slug}-summary.json`;
  await writeFile(summaryPath, JSON.stringify(summary, null, 2));

  // Deliberate stdout — these prints are the test's primary output.
  // (The biome `noConsole` rule doesn't apply to e2e specs, so prior
  // `biome-ignore` markers were ineffective; removed Session 115.)
  console.log(`\n=== PERF TRACE SUMMARY (${slug}) ===`);
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nFull trace: ${tracePath} (open in chrome://tracing or perfetto.dev)`);
  console.log(`Summary: ${summaryPath}`);

  expect(events.length).toBeGreaterThan(500);
  expect(traceSizeBytes).toBeGreaterThan(0);
}

/**
 * Seed the canvas with 100 entities + a chain. Shared by both
 * scenarios so the doc shape is identical and the comparison is
 * apples-to-apples.
 */
async function seedHundredEntities(page: Page): Promise<void> {
  await page.goto('/?test=1');
  await page.waitForSelector('.react-flow__viewport');
  await page.evaluate(() => {
    const hook = window.__TP_TEST__;
    if (!hook) throw new Error('test hook not installed');
    const titles = Array.from({ length: 100 }, (_, i) => `Effect ${i + 1}`);
    const ids = hook.seed({ titles });
    for (let i = 0; i < ids.length - 1; i++) {
      hook.connect(ids[i + 1]!, ids[i]!);
    }
  });
  await expect(page.locator('[data-component="tp-node"]').first()).toBeVisible();
  // Settle dagre + initial layout before tracing starts.
  await page.waitForTimeout(800);
}

test.describe('perf-trace — 100-entity scenarios', () => {
  // Each scenario runs ~28 s of scripted interaction inside a CDP
  // trace. The default Playwright test timeout (30 s) is too tight
  // — setup + tracing overhead pushes total above the budget.
  // 90 s gives generous headroom while still catching genuine hangs.
  test.setTimeout(90_000);

  test('all-actions: pan + zoom + drag + edit + snapshot', async ({ page }) => {
    test.skip(SKIP_PERF, 'Manual perf run — set PERF_TRACE=1 to enable.');
    await seedHundredEntities(page);

    await runScenarioWithTrace(page, 'all-actions', async (p) => {
      const viewport = p.viewportSize();
      const cx = (viewport?.width ?? 1280) / 2;
      const cy = (viewport?.height ?? 720) / 2;

      // Pan via middle-mouse drag.
      await p.mouse.move(cx, cy);
      await p.mouse.down({ button: 'middle' });
      for (let i = 0; i < 10; i++) {
        await p.mouse.move(cx + i * 20, cy + i * 20);
        await p.waitForTimeout(30);
      }
      await p.mouse.up({ button: 'middle' });

      // Zoom in then reset.
      for (let i = 0; i < 3; i++) {
        await p.keyboard.press('=');
        await p.waitForTimeout(150);
      }
      await p.keyboard.press('0');
      await p.waitForTimeout(300);

      // Drag a node.
      const firstNode = p.locator('[data-component="tp-node"]').first();
      const box = await firstNode.boundingBox();
      if (box) {
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await p.mouse.down();
        await p.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 60, {
          steps: 12,
        });
        await p.mouse.up();
      }
      await p.waitForTimeout(300);

      // Add 3 more entities.
      await p.evaluate(() => {
        window.__TP_TEST__?.seed({
          titles: ['Late add A', 'Late add B', 'Late add C'],
          clear: false,
        });
      });
      await p.waitForTimeout(300);

      // Capture a revision (exercises the cloneDoc + persistence
      // path — Session 108 sped this up via the shallow-clone helper).
      await p.evaluate(() => {
        window.__TP_TEST__?.takeRevision('perf-trace snapshot');
      });
      await p.waitForTimeout(300);
    });
  });

  test('edit-heavy: title + type + polarity mutations only', async ({ page }) => {
    test.skip(SKIP_PERF, 'Manual perf run — set PERF_TRACE=1 to enable.');
    await seedHundredEntities(page);

    await runScenarioWithTrace(page, 'edit-heavy', async (p) => {
      // 30 seconds of repeated mutations. No pan, no zoom. Drives
      // the store-update + emission + render path; isolates what
      // the all-actions scenario over-samples behind viewport
      // transforms.
      //
      // Uses `__TP_TEST__.editEntityTitle` (Session 108 addition)
      // for the title-edit path. Yields back via setTimeout(0)
      // every iteration so React can commit and Blink can lay out
      // — without the yield, the loop would block the main thread
      // and the trace would just show one giant `RunTask` event
      // instead of the steady-state edit-render cycle we want.
      await p.evaluate(async () => {
        const hook = window.__TP_TEST__;
        if (!hook) throw new Error('test hook not installed');
        const ids = hook.listEntityIds();
        if (ids.length === 0) throw new Error('seed produced no entities');
        const start = performance.now();
        let i = 0;
        while (performance.now() - start < 28_000) {
          const id = ids[i % ids.length]!;
          hook.editEntityTitle(id, `Effect ${(i % ids.length) + 1} (edit ${i})`);
          i += 1;
          await new Promise((r) => setTimeout(r, 8));
        }
      });
    });
  });
});
