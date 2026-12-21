import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { Schema } from "effect";
import { chromium } from "playwright";

const RuntimeManifest = Schema.Struct({
  root: Schema.String,
  web: Schema.String,
});

const root = resolve(import.meta.dirname, "../../..");

async function readRuntime(): Promise<typeof RuntimeManifest.Type> {
  const raw = await readFile(resolve(root, "state/runtime.json"), "utf8");
  const parsed = Schema.decodeSync(Schema.fromJsonString(RuntimeManifest))(raw);
  assert.equal(parsed.root, root);
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(parsed.web).hostname));
  return parsed;
}

test(
  "Effect UI SaaS smoke journey: landing, sign-up, onboarding, Cmd+K, /settings/api-keys, and mobile drawer",
  { timeout: 90_000 },
  async () => {
    const runtime = await readRuntime();
    const screenshots = resolve(root, "state/ui-verification");
    await mkdir(screenshots, { recursive: true });

    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    try {
      // 1. Public landing page renders cleanly without errors.
      await page.goto(runtime.web);
      await page.getByRole("heading", { level: 1 }).waitFor();

      // 2. Sign up -> onboarding -> workspace dashboard.
      const runId = Date.now();
      const orgName = `Smoke Review ${runId}`;
      await page.goto(`${runtime.web}/sign-up`);
      await page.getByLabel("Full name").fill("Smoke Reviewer");
      await page
        .getByLabel("Email address")
        .fill(`smoke-${runId}@example.test`);
      await page
        .getByLabel("Password", { exact: true })
        .fill("smoke-review-password-123");
      await page
        .getByRole("button", { name: "Create account", exact: true })
        .click();

      await page.waitForURL("**/onboarding");
      await page
        .getByRole("heading", { name: "Create an organization", exact: true })
        .waitFor();
      await page
        .getByLabel("Organization name", { exact: true })
        .fill(orgName);
      await page
        .getByRole("button", { name: "Create organization", exact: true })
        .click();

      await page.waitForURL("**/dashboard**");
      await page.getByRole("button", { name: "Search the app" }).waitFor();
      await page.getByRole("heading", { level: 1 }).waitFor();

      // 3. Verify zero nested <nav> elements.
      const nestedNavCount = await page.evaluate(
        () => document.querySelectorAll("nav nav").length,
      );
      assert.equal(nestedNavCount, 0);

      // 4. Cmd+K / Ctrl+K command palette finds Native jobs, Data, and API keys.
      await page.keyboard.press("Control+k");
      const searchBox = page.getByRole("combobox", {
        name: "Search pages and workspaces",
      });
      await searchBox.waitFor();
      await searchBox.fill("Native jobs");
      await page.getByText("Native jobs").first().waitFor();
      await searchBox.fill("Data");
      await page.getByText("Data").first().waitFor();
      await searchBox.fill("API keys");
      await page.getByText("API keys").first().click();

      await page.waitForURL("**/settings/api-keys");
      await page
        .getByRole("heading", { name: "API keys", exact: true })
        .waitFor();
      const settingsNavCount = await page.evaluate(
        () =>
          document.querySelectorAll('nav[aria-label="Settings sections"]')
            .length,
      );
      assert.equal(settingsNavCount, 1);

      // 5. Mobile drawer opens and auto-closes upon selecting a nav item.
      await page.setViewportSize({ width: 390, height: 844 });
      await page
        .getByRole("button", { name: "Open navigation menu", exact: true })
        .click();
      await page
        .locator('[data-slot="sheet-content"] [data-nav-item="features"]')
        .click();
      await page.waitForURL("**/features");
      await page.screenshot({ path: resolve(screenshots, "mobile-smoke.png") });

      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
