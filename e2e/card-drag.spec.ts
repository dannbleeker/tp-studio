import { expect, type Page, test } from '@playwright/test';

/**
 * Session 227 — dragging cards with a real mouse. React Flow runs controlled and
 * d3 owns the pointer, so only a browser can tell whether a card follows the
 * hand, stays where it is dropped, or springs back.
 */

type Point = { x: number; y: number };

const card = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);

const centreOf = async (page: Page, id: string): Promise<Point> => {
  const box = await card(page, id).boundingBox();
  if (!box) throw new Error(`node ${id} has no box`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

const near = (a: Point, b: Point, slack = 8) =>
  Math.abs(a.x - b.x) <= slack && Math.abs(a.y - b.y) <= slack;

/** Wait until the layout and the camera have come to rest. */
const settle = async (page: Page, ids: string[]) => {
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify(await Promise.all(ids.map((id) => centreOf(page, id))));
      const settled = now === last;
      last = now;
      return settled;
    })
    .toBe(true);
};

const drag = async (page: Page, from: Point, to: Point) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // The card starts to follow once the pointer has left the click slack.
  await page.mouse.move(from.x + 6, from.y);
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
};

const edges = (page: Page) =>
  page.evaluate(() => document.querySelectorAll('.react-flow__edge').length);

/** Two causes under one effect, and a loose card. */
const seed = async (page: Page, type: 'freeform' | 'crt') => {
  const ids = await page.evaluate((diagramType) => {
    window.__TP_TEST__!.newDocument(diagramType);
    const created = window.__TP_TEST__!.seed({
      titles: ['A', 'B', 'Effect', 'Loose'],
      clear: false,
    });
    window.__TP_TEST__!.connect(created[0]!, created[2]!);
    window.__TP_TEST__!.connect(created[1]!, created[2]!);
    return created;
  }, type);
  await page.waitForSelector('.react-flow__edge-path', { state: 'attached' });
  await page.evaluate(() => window.__TP_TEST__!.fitView());
  await settle(page, ids);
  return { a: ids[0]!, b: ids[1]!, effect: ids[2]!, loose: ids[3]! };
};

test.describe('dragging cards', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/?test=1');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/?test=1');
    await page.waitForFunction(() => Boolean(window.__TP_TEST__));
  });

  test('a Freeform card stays where it is dropped, and undo puts it back', async ({ page }) => {
    const { a, b, effect, loose } = await seed(page, 'freeform');
    const start = await centreOf(page, a);
    const others = await Promise.all([b, effect, loose].map((id) => centreOf(page, id)));
    const to = { x: start.x - 380, y: start.y - 150 };
    await drag(page, start, to);
    await settle(page, [a, b, effect, loose]);
    expect(near(await centreOf(page, a), to)).toBe(true);
    const after = await Promise.all([b, effect, loose].map((id) => centreOf(page, id)));
    after.forEach((p, i) => expect(near(p, others[i]!)).toBe(true));

    await page.keyboard.press('Control+z');
    await expect.poll(async () => near(await centreOf(page, a), start)).toBe(true);
  });

  test('a marquee selection moves together, in one undo step', async ({ page }) => {
    const { a, b, loose } = await seed(page, 'freeform');
    const [pa, pb] = [await centreOf(page, a), await centreOf(page, b)];
    await page.mouse.click(pa.x, pa.y);
    await page.keyboard.down('Shift');
    await page.mouse.click(pb.x, pb.y);
    await page.keyboard.up('Shift');
    await drag(page, pb, { x: pb.x + 30, y: pb.y + 200 });
    await settle(page, [a, b, loose]);
    expect(near(await centreOf(page, a), { x: pa.x + 30, y: pa.y + 200 })).toBe(true);
    expect(near(await centreOf(page, b), { x: pb.x + 30, y: pb.y + 200 })).toBe(true);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => near(await centreOf(page, a), pa)).toBe(true);
    expect(near(await centreOf(page, b), pb)).toBe(true);
  });

  test('a plain drag does nothing in a logic tree', async ({ page }) => {
    const { a } = await seed(page, 'crt');
    const start = await centreOf(page, a);
    await drag(page, start, { x: start.x + 60, y: start.y + 180 });
    await settle(page, [a]);
    expect(near(await centreOf(page, a), start)).toBe(true);
  });

  test('Alt + drag puts a card in the middle of an arrow', async ({ page }) => {
    const { a, effect, loose } = await seed(page, 'crt');
    const [pa, pe, pl] = [
      await centreOf(page, a),
      await centreOf(page, effect),
      await centreOf(page, loose),
    ];
    await page.keyboard.down('Alt');
    // Alt pressed but dropped on nothing: back it goes.
    await drag(page, pl, { x: pl.x - 400, y: pl.y - 100 });
    await settle(page, [loose]);
    expect(near(await centreOf(page, loose), pl)).toBe(true);
    expect(await edges(page)).toBe(2);

    await drag(page, pl, { x: (pa.x + pe.x) / 2, y: (pa.y + pe.y) / 2 });
    await page.keyboard.up('Alt');
    await expect.poll(() => edges(page)).toBe(3);
    await settle(page, [a, effect, loose]);
    // In between now, on a row of its own.
    const [ya, ye, yl] = await Promise.all(
      [a, effect, loose].map(async (id) => (await centreOf(page, id)).y)
    );
    expect(yl!).toBeLessThan(ya!);
    expect(yl!).toBeGreaterThan(ye!);
  });

  test('Alt + click still connects, and an unsteady click still selects', async ({ page }) => {
    const { a, loose } = await seed(page, 'freeform');
    const [pa, pl] = [await centreOf(page, a), await centreOf(page, loose)];
    await page.mouse.move(pa.x, pa.y);
    await page.mouse.down();
    await page.mouse.move(pa.x + 3, pa.y + 1);
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => window.__TP_TEST__!.getSelection()))
      .toMatchObject({ kind: 'entities', ids: [a] });
    expect(near(await centreOf(page, a), pa)).toBe(true);
    await page.keyboard.down('Alt');
    await page.mouse.click(pl.x, pl.y);
    await page.keyboard.up('Alt');
    await expect.poll(() => edges(page)).toBe(3);
  });

  test('a right-button or Space drag that starts on a card still pans the canvas', async ({
    page,
  }) => {
    const { a, loose } = await seed(page, 'freeform');
    const [pa, pl] = [await centreOf(page, a), await centreOf(page, loose)];
    await page.mouse.move(pl.x, pl.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(pl.x - 40, pl.y - 20, { steps: 4 });
    await page.mouse.move(pl.x - 100, pl.y - 60, { steps: 4 });
    await page.mouse.up({ button: 'right' });
    const by = (p: Point) => ({ x: p.x - 100, y: p.y - 60 });
    // Both moved: the canvas did, not the card.
    await expect.poll(async () => near(await centreOf(page, loose), by(pl))).toBe(true);
    expect(near(await centreOf(page, a), by(pa))).toBe(true);

    // So does Space + drag.
    await page.keyboard.down('Space');
    await drag(page, by(pl), pl);
    await page.keyboard.up('Space');
    await expect.poll(async () => near(await centreOf(page, loose), pl)).toBe(true);
    expect(near(await centreOf(page, a), pa)).toBe(true);
  });

  test('deleting the card while holding it at the edge stops the canvas scrolling', async ({
    page,
  }) => {
    const { loose } = await seed(page, 'freeform');
    const at = await centreOf(page, loose);
    await page.mouse.click(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 8, at.y);
    const canvas = (await page.locator('.react-flow').boundingBox())!;
    await page.mouse.move(canvas.x + 5, at.y, { steps: 5 });
    await page.keyboard.press('Delete');
    await expect(card(page, loose)).toHaveCount(0);
    await page.mouse.move(canvas.x + 4, at.y + 1);
    await page.mouse.up();
    const viewport = () =>
      page.locator('.react-flow__viewport').evaluate((el) => (el as HTMLElement).style.transform);
    await page.waitForTimeout(300);
    const stopped = await viewport();
    await page.waitForTimeout(300);
    expect(await viewport()).toBe(stopped);
  });
});
