import { expect, type Page, test } from '@playwright/test';

/**
 * Session 225 — real mouse gestures against the real React Flow. The canvas used
 * to drop React Flow's `select` changes, so a click selected the PREVIOUS target
 * and arrows could not be selected at all. jsdom has no pointer geometry, so only
 * a browser can see that.
 */

const selection = (page: Page) => page.evaluate(() => window.__TP_TEST__!.getSelection());

const centreOf = async (page: Page, id: string): Promise<{ x: number; y: number }> => {
  const box = await page.locator(`.react-flow__node[data-id="${id}"]`).boundingBox();
  if (!box) throw new Error(`node ${id} has no box`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Two causes side by side under one effect, so neither card's floating toolbar
 *  covers the other card. Returns the causes. */
const seedPair = async (page: Page): Promise<[string, string]> => {
  const ids = await page.evaluate(() => {
    const created = window.__TP_TEST__!.seed({ titles: ['A', 'B', 'Effect'] });
    window.__TP_TEST__!.connect(created[0]!, created[2]!);
    window.__TP_TEST__!.connect(created[1]!, created[2]!);
    return created;
  });
  await page.waitForSelector('.react-flow__edge-path', { state: 'attached' });
  await page.evaluate(() => window.__TP_TEST__!.fitView());
  // Wait for the layout and the camera to come to rest.
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify([await centreOf(page, ids[0]!), await centreOf(page, ids[1]!)]);
      const settled = now === last;
      last = now;
      return settled;
    })
    .toBe(true);
  return [ids[0]!, ids[1]!];
};

test.describe('canvas selection with a real mouse', () => {
  test.beforeEach(async ({ page }) => {
    // Tall enough that the first-run hints panel stays clear of the cards.
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/?test=1');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/?test=1');
    await page.waitForFunction(() => Boolean(window.__TP_TEST__));
  });

  test('each click selects the card under the pointer', async ({ page }) => {
    const [a, b] = await seedPair(page);
    for (const id of [a, b, a]) {
      const at = await centreOf(page, id);
      await page.mouse.click(at.x, at.y);
      await expect.poll(() => selection(page)).toMatchObject({ kind: 'entities', ids: [id] });
      await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
      // Outlast the double-click window, or the next click opens the editor.
      await page.waitForTimeout(600);
    }
  });

  test('a click on an arrow selects the arrow', async ({ page }) => {
    await seedPair(page);
    const at = await page.evaluate(() => {
      const path = document.querySelector<SVGPathElement>('.react-flow__edge-path')!;
      const p = path
        .getPointAtLength(path.getTotalLength() * 0.35)
        .matrixTransform(path.getScreenCTM()!);
      return { x: p.x, y: p.y };
    });
    await page.mouse.click(at.x, at.y);
    await expect.poll(async () => (await selection(page)).kind).toBe('edges');
  });

  test('small dialogs open centred', async ({ page }) => {
    await page.keyboard.press('Control+k');
    const box = await page.getByRole('dialog').boundingBox();
    expect(Math.abs(box!.x + box!.width / 2 - 800)).toBeLessThan(2);
  });

  test('right-click on a card opens the menu for that card', async ({ page }) => {
    const [a, b] = await seedPair(page);
    const first = await centreOf(page, a);
    await page.mouse.click(first.x, first.y);
    const at = await centreOf(page, b);
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await expect(page.getByRole('menuitem', { name: /delete/i }).first()).toBeVisible();
    await expect.poll(() => selection(page)).toMatchObject({ kind: 'entities', ids: [b] });
  });

  test('the arrow keys leave the canvas alone behind a dialog', async ({ page }) => {
    const [a] = await seedPair(page);
    const at = await centreOf(page, a);
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => selection(page)).toMatchObject({ kind: 'entities', ids: [a] });
    await page.evaluate(() => window.__TP_TEST__!.openHelp());
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').getByRole('heading').first().click();
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(200);
    expect(await selection(page)).toMatchObject({ kind: 'entities', ids: [a] });
  });

  test("a group picked by its title answers to the group's keys", async ({ page }) => {
    const [a] = await seedPair(page);
    const at = await centreOf(page, a);
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => selection(page)).toMatchObject({ kind: 'entities', ids: [a] });
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder(/command/i).fill('group selected entities');
    await page.keyboard.press('Enter');
    const title = page.locator('.react-flow__node-tpGroup button');
    await title.click();
    await expect.poll(() => selection(page)).toMatchObject({ kind: 'groups' });
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.react-flow__node-tpCollapsedGroup')).toHaveCount(1);
  });

  test('side-by-side compare holds the keyboard', async ({ page }) => {
    await page.evaluate(() => window.__TP_TEST__!.seed({ titles: ['A'] }));
    await page.evaluate(() => {
      window.__TP_TEST__!.openSideBySide(window.__TP_TEST__!.takeRevision('one')!);
    });
    const dialog = page.getByRole('dialog', { name: 'Side-by-side compare' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Tab');
    // Tab may leave for the browser's own bar, never for the page behind.
    expect(
      await dialog.evaluate((el) => {
        const at = document.activeElement;
        return el.matches(':modal') && (at === document.body || el.contains(at));
      })
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('copies the clicked card even when page text was highlighted before', async ({ page }) => {
    const [a] = await seedPair(page);
    await page.getByText('Click to add a correctly-typed entity.').click({ clickCount: 3 });
    expect(await page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(false);
    const at = await centreOf(page, a);
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => selection(page)).toMatchObject({ ids: [a] });
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await expect.poll(() => page.locator('.react-flow__node').count()).toBe(4);
  });
});
