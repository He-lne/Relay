// Runs Playwright. On NixOS the browsers come from nixpkgs (version must match @playwright/test).
import { execFileSync, spawnSync } from "node:child_process";

const env = { ...process.env };
if (!env.PLAYWRIGHT_BROWSERS_PATH) {
  try {
    const out = execFileSync(
      "nix",
      [
        "--extra-experimental-features",
        "nix-command flakes",
        "build",
        "nixpkgs#playwright-driver.browsers",
        "--no-link",
        "--print-out-paths",
      ],
      { encoding: "utf8" },
    );
    env.PLAYWRIGHT_BROWSERS_PATH = out.trim().split("\n")[0];
    env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
  } catch {
    console.warn("nix not available: using Playwright's own browsers (run `npx playwright install chromium` once).");
  }
}
const res = spawnSync("npx", ["playwright", "test", ...process.argv.slice(2)], { stdio: "inherit", env });
process.exit(res.status ?? 1);
