// Scans the production build (.next/static) for JavaScript syntax and CSS that older iOS Safari
// (15.x / 16.0–16.3) cannot run. A single unsupported syntax node makes Safari reject the whole chunk,
// which leaves the installed Home Screen app blank. Run after `next build`: `node scripts/check-legacy-ios.mjs`.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as acorn from "acorn";
import * as walk from "acorn-walk";

const ROOT = ".next/static";

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

const problems = [];
const report = (file, msg) => problems.push(`${file}: ${msg}`);

for (const file of files(ROOT).filter((f) => f.endsWith(".js"))) {
  const src = readFileSync(file, "utf8");
  let ast;
  try {
    // Safari 15 supports ES2022 except class static blocks (16.4) and RegExp lookbehind (16.4).
    ast = acorn.parse(src, { ecmaVersion: 2022, sourceType: "script", allowHashBang: true });
  } catch {
    try {
      ast = acorn.parse(src, { ecmaVersion: 2022, sourceType: "module", allowHashBang: true });
    } catch (e) {
      report(file, `does not parse as ES2022 (${e.message})`);
      continue;
    }
  }
  walk.full(ast, (node) => {
    if (node.type === "StaticBlock") report(file, `class static block at ${node.start} (Safari 16.4+)`);
    if (node.type === "Literal" && node.regex) {
      if (/\(\?<[=!]/.test(node.regex.pattern)) report(file, `RegExp lookbehind /${node.regex.pattern.slice(0, 60)}/ (Safari 16.4+)`);
      if (node.regex.flags.includes("v")) report(file, `RegExp v flag (Safari 17+)`);
    }
  });
}

for (const file of files(ROOT).filter((f) => f.endsWith(".css"))) {
  const css = readFileSync(file, "utf8");
  // Every oklch()/lab()/color-mix() declaration must have a plain sRGB fallback before it, so we only
  // flag custom properties whose sole value is a modern color function (they resolve to "invalid" on 15.x).
  const bare = css.match(/--[\w-]+:\s*oklch\([^)]*\)/g) ?? [];
  if (bare.length) report(file, `${bare.length} custom properties defined only with oklch() (Safari 15.4+), e.g. ${bare[0]}`);
  const unprefixed = css.match(/(?<![-\w])backdrop-filter:/g)?.length ?? 0;
  const prefixed = css.match(/-webkit-backdrop-filter:/g)?.length ?? 0;
  if (unprefixed > prefixed) report(file, `backdrop-filter without -webkit- prefix (Safari < 18)`);
}

if (problems.length) {
  console.error(`Found ${problems.length} older-iOS compatibility problem(s):\n` + problems.map((p) => `  - ${p}`).join("\n"));
  process.exit(1);
}
console.log("OK: build output has no syntax or CSS that older iOS Safari (15+) cannot run.");
