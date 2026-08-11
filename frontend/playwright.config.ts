import { defineConfig, devices } from "@playwright/test";

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  retries: 0,
  reporter: "line",
  use: {
    baseURL: "http://127.0.0.1:3000",
    trace: "retain-on-failure",
    launchOptions: {
      ...(process.env.ZERODROP_BROWSER_EXECUTABLE
        ? { executablePath: process.env.ZERODROP_BROWSER_EXECUTABLE }
        : {}),
      args: [
        "--disable-features=WebRtcHideLocalIpsWithMdns",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-component-update",
        "--no-default-browser-check",
        "--no-first-run",
        "--no-proxy-server",
      ],
    },
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: [
    {
      command: "cargo run",
      cwd: "../backend",
      url: "http://127.0.0.1:8080/health",
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: `${npmCommand} run dev -- --hostname 127.0.0.1`,
      cwd: ".",
      url: "http://127.0.0.1:3000",
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});
