#!/usr/bin/env bun
// vendor the downloader core from delegate-fetch-js, which is
// the source of truth (oz, 2026-12-28: javascript runtime
// everywhere possible; one implementation, casu-dl is a shell
// over it, not a second copy to maintain by hand).
// usage: bun scripts/sync-vendor.mjs [path-to-delegate-fetch-js]
import {copyFileSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const src = process.argv[2] || join(here, "../../delegate-fetch-js");
const files = ["errors.js", "ssrf.js", "ip.js", "httpfetch.js",
  "adapters/base.js", "adapters/article.js", "adapters/media.js",
  "adapters/platforms/instagram.js"];
for (const f of files) {
  const from = join(src, "src", f);
  const to = join(here, "../src/vendor", f);
  mkdirSync(dirname(to), {recursive: true});
  const body = readFileSync(from, "utf8");
  writeFileSync(to, `// vendored from delegate-fetch-js/src/${f} — ` +
    `edit there, then bun scripts/sync-vendor.mjs\n` + body);
  console.log("vendored", f);
}
