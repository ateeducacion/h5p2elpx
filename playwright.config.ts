import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 4173);
const BASE_URL = `http://localhost:${PORT}`;
const APP_URL = `http://localhost:${PORT + 1}`;

export default defineConfig({
  testDir: "./packages/web/e2e/specs",
  testMatch: /.*\.spec\.ts$/,
  timeout: 45_000,
  expect: { timeout: 7_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    video: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] }
    }
  ],
  webServer: [
    {
      command: `bun run packages/web/e2e/server.ts`,
      env: { PORT: String(PORT) },
      url: BASE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      stdout: "pipe",
      stderr: "pipe"
    },
    {
      // The web app itself, built (web-app.spec.ts).
      command: `bun run web:build && bun run --cwd packages/web preview --port ${PORT + 1} --strictPort`,
      url: APP_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000
    }
  ]
});
