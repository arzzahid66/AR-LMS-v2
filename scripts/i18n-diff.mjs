// Diff message keys: en vs roman/ur.
// Usage: node scripts/i18n-diff.mjs [--missing <prefix>]
import { readFileSync } from "node:fs";

const dir = new URL("../apps/web/messages/", import.meta.url);

function parse(file) {
  const src = readFileSync(new URL(file, dir), "utf8");
  const map = new Map();
  const re = /^\s*"([^"]+)":\s*"((?:[^"\\]|\\.)*)",?\s*$/gm;
  let m;
  while ((m = re.exec(src))) map.set(m[1], m[2]);
  return map;
}

const en = parse("en.ts");
const roman = parse("roman.ts");
const ur = parse("ur.ts");
const placeholders = (s) =>
  [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join(",");

let failed = false;
for (const [name, loc] of [["roman", roman], ["ur", ur]]) {
  const missing = [...en.keys()].filter((k) => !loc.has(k));
  const extra = [...loc.keys()].filter((k) => !en.has(k));
  const badPh = [...loc.keys()].filter(
    (k) => en.has(k) && placeholders(en.get(k)) !== placeholders(loc.get(k)),
  );
  console.log(
    `${name}: ${loc.size}/${en.size} translated (${((100 * loc.size) / en.size).toFixed(1)}%), ` +
      `missing ${missing.length}, extra ${extra.length}, placeholder-mismatch ${badPh.length}`,
  );
  if (extra.length) { failed = true; console.log("  extra:", extra.join(", ")); }
  if (badPh.length) { failed = true; console.log("  bad placeholders:", badPh.join(", ")); }
  const byPrefix = {};
  for (const k of missing) {
    const p = k.split(".")[0];
    byPrefix[p] = (byPrefix[p] || 0) + 1;
  }
  console.log(
    "  missing by prefix:",
    Object.entries(byPrefix).sort((a, b) => b[1] - a[1])
      .map(([p, n]) => `${p}:${n}`).join(" ") || "(none)",
  );
}

const arg = process.argv.indexOf("--missing");
if (arg > -1) {
  const prefix = process.argv[arg + 1] || "";
  for (const k of en.keys()) {
    if (k.startsWith(prefix) && !roman.has(k)) console.log(`${k}\t${en.get(k)}`);
  }
}

process.exit(failed ? 1 : 0);
