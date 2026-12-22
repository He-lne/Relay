// Creates .dev.vars for local runs if missing (random pepper, MODE=dev). Never touches a deployed Worker.
import { existsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
if (!existsSync(".dev.vars")) {
  writeFileSync(".dev.vars", `MODE=dev\nPEPPER=${randomBytes(32).toString("base64")}\n`);
  console.log("Created .dev.vars for local development.");
}
