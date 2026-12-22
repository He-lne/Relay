// Rewrites public/_headers from shared/securityHeaders.ts (run: npm run headers). A test fails if they drift.
import { writeFileSync } from "node:fs";
import { PAGE_HEADERS, renderHeadersFile } from "../shared/securityHeaders.ts";

writeFileSync(new URL("../public/_headers", import.meta.url), renderHeadersFile(PAGE_HEADERS));
