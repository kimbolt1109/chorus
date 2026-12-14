import { expect, test, type Page } from "@playwright/test";

import { readE2EState } from "./support";

const RANGES = ["Today", "7 days", "30 days", "90 days", "All"] as const;

interface Fit {
  pageScrollWidth: number;
  windowWidth: number;
  wrapperScrollWidth: number;
  wrapperClientWidth: number;
  /** How far the usage page's edges sit outside its scroll wrapper, in px (0 when inside). */
  leftOutside: number;
  rightOutside: number;
  /** The widest descendants of the page that stick out of it, for the failure message. */
  offenders: string[];
  /** Text drawn over other text: limit chips over a figure, a model id under its figures. */
  overlaps: string[];
}

/** Reads how well the usage page fits the column it is drawn in. */
async function measureFit(page: Page): Promise<Fit> {
  return page.evaluate(() => {
    const usage = document.querySelector<HTMLElement>(".usage-page");
    const wrapper = usage?.parentElement;
    if (!usage || !wrapper) throw new Error("The usage page is not on screen");
    const box = usage.getBoundingClientRect();
    const frame = wrapper.getBoundingClientRect();
    const offenders: string[] = [];
    for (const element of usage.querySelectorAll<HTMLElement>("*")) {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && (rect.right > frame.right + 0.5 || rect.left < frame.left - 0.5)) {
        offenders.push(
          `${element.tagName.toLowerCase()}.${element.className} ${Math.round(rect.left)}..${Math.round(rect.right)}`,
        );
      }
    }
    // A limit chip drawn over a number hides it without making the page any wider.
    const overlaps: string[] = [];
    for (const row of usage.querySelectorAll<HTMLElement>(".usage-tool")) {
      const numbers = [...row.querySelectorAll<HTMLElement>(".usage-num")].filter(
        (number) => number.textContent !== "",
      );
      for (const chip of row.querySelectorAll<HTMLElement>(".usage-chip")) {
        const a = chip.getBoundingClientRect();
        for (const number of numbers) {
          const b = number.getBoundingClientRect();
          if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
            overlaps.push(`"${chip.textContent ?? ""}" over "${number.textContent ?? ""}"`);
          }
        }
      }
    }
    // A long model id must wrap inside its own column, not run under the figures beside it.
    for (const row of usage.querySelectorAll<HTMLElement>(".usage-kv")) {
      const cells = [...row.children].filter((cell) => cell.textContent !== "");
      const boxes = cells.map((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return { cell, rect: range.getBoundingClientRect() };
      });
      for (const [index, a] of boxes.entries()) {
        for (const b of boxes.slice(index + 1)) {
          const crossesX = a.rect.left < b.rect.right && b.rect.left < a.rect.right;
          const crossesY = a.rect.top < b.rect.bottom && b.rect.top < a.rect.bottom;
          if (crossesX && crossesY) {
            overlaps.push(`"${a.cell.textContent ?? ""}" over "${b.cell.textContent ?? ""}"`);
          }
        }
      }
    }
    return {
      overlaps,
      pageScrollWidth: document.documentElement.scrollWidth,
      windowWidth: window.innerWidth,
      wrapperScrollWidth: wrapper.scrollWidth,
      wrapperClientWidth: wrapper.clientWidth,
      leftOutside: Math.max(0, frame.left - box.left),
      rightOutside: Math.max(0, box.right - frame.right),
      offenders: offenders.slice(0, 8),
    };
  });
}

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
] as const;

for (const viewport of VIEWPORTS) {
  test(`the usage page fits its column in every range at ${viewport.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto(`${readE2EState().baseURL}/usage?demo`);
    const period = page.getByRole("group", { name: "Period" });
    await expect(period).toBeVisible();

    for (const label of RANGES) {
      await period.getByRole("button", { name: label, exact: true }).click();
      await expect(period.getByRole("button", { name: label, exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.getByRole("region", { name: "Everything on this PC" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "By tool" })).toBeVisible();
      // The demo carries long coverage notes on two tools; they are what makes a narrow page wide.
      const notes = page.locator(".usage-tool__sub", { hasText: "Includes " });
      await expect(notes.first()).toBeVisible();
      expect(await notes.count()).toBeGreaterThanOrEqual(2);

      const fit = await measureFit(page);
      const where = `${label} at ${viewport.width} px: ${JSON.stringify(fit)}`;
      expect(fit.pageScrollWidth, where).toBeLessThanOrEqual(fit.windowWidth);
      expect(fit.wrapperScrollWidth, where).toBeLessThanOrEqual(fit.wrapperClientWidth);
      expect(fit.leftOutside, where).toBeLessThanOrEqual(0.5);
      expect(fit.rightOutside, where).toBeLessThanOrEqual(0.5);
      expect(fit.overlaps, where).toEqual([]);
    }
  });
}

test("the usage page scrolls to its footer", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${readE2EState().baseURL}/usage?demo`);
  await expect(page.getByRole("heading", { name: "By tool" })).toBeVisible();
  const rescan = page.getByRole("button", { name: /^(Rescan|Scanning…)$/ });
  // The footer starts below the fold, and a wheel scroll has to bring it up: focusing it would
  // scroll even a clipped page, which is not what a person with a mouse can do.
  await expect(rescan).not.toBeInViewport();
  await page.mouse.move(720, 450);
  await page.mouse.wheel(0, 4000);
  await expect(rescan).toBeInViewport({ ratio: 1 });
});
