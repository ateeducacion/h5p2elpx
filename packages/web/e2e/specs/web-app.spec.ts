import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { validateElpx } from "@ateeducacion/h5p2elpx-core";
import { H5P_FIXTURES } from "../helpers/core-build";

// Our own page, as built (playwright.config.ts serves it): these tests need no eXeLearning.
test.use({ baseURL: `http://localhost:${Number(process.env.E2E_PORT ?? 4173) + 1}` });

test.beforeEach(async ({ page }) => {
  // The result panel frames the online editor.
  await page.route(
    (url) => url.hostname !== "localhost",
    (route) => route.abort()
  );
  await page.goto("/", { waitUntil: "networkidle" });
});

async function convertInPage(page: Page, file: Parameters<Page["setInputFiles"]>[1]) {
  await page.locator('input[type="file"]').setInputFiles(file);
  const worker = page.waitForEvent("worker");
  await page.getByRole("button", { name: "Convert to .elpx" }).click();
  await worker;
}

test("web app: converts a file and downloads a sound .elpx", async ({ page }) => {
  await convertInPage(page, resolve(H5P_FIXTURES, "accordion.h5p"));
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download accordion.elpx" }).click();
  const elpx = new Uint8Array(await readFile(await (await download).path()));
  expect(await validateElpx(elpx)).toMatchObject({ ok: true, stats: { pages: 1, iDevices: 1 } });
});

test("web app: says why a file cannot be converted", async ({ page }) => {
  const buffer = Buffer.from("not a zip");
  await convertInPage(page, { name: "a.h5p", mimeType: "application/zip", buffer });
  await expect(page.locator(".error-banner")).toContainText("Corrupted zip");
});
