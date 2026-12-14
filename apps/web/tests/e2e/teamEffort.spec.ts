import { expect, test } from "@playwright/test";

import { readE2EState } from "./support";

for (const width of [1440, 390]) {
  test(`OpenCode effort fits the Team picker and stays selected at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${readE2EState().baseURL}/?demo`);
    const expand = page.getByRole("button", { name: "Expand sidebar" });
    const start = page.getByRole("button", { name: "New team run" });
    await expect(expand.or(start).first()).toBeVisible();
    if (await expand.isVisible()) await expand.click();
    await start.click();
    const dialog = page.getByRole("dialog", { name: "New team run" });
    const builder = dialog.getByRole("button", { name: /^Builder 1 / });
    await builder.click();
    const search = page.getByRole("combobox", { name: "Search models" });
    await search.fill("muse");
    const list = page.getByRole("listbox", { name: "Models" });
    const row = list.getByRole("option", { name: /muse-ember.*OpenCode Go/i }).first();
    const max = row.getByRole("button", { name: /\bmax effort/i });
    await expect(max).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const title = row.locator(".model-picker__title");
    expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await max.click();
    await expect(builder).toHaveAccessibleName(/muse-ember(?=.*OpenCode Go)(?=.*\bmax\b)/i);
    expect(await builder.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await builder.click();
    await search.fill("muse");
    await expect(max).toHaveAttribute("aria-pressed", "true");
    await row.getByRole("button", { name: /default effort/i }).click();
    await expect(builder).not.toHaveAccessibleName(/\bmax\b/i);

    await builder.click();
    await search.fill("opencode");
    await expect(max).toBeVisible();
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect(await row.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    await max.click();
    await expect(builder).toHaveAccessibleName(/muse-ember.*\bmax\b/i);
  });
}
