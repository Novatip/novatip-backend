/**
 * scripts/check-workflow-keys.ts
 *
 * Fails if a GitHub Actions workflow declares the same mapping key twice at
 * the same level (e.g. two `services:` keys under one job), which makes
 * GitHub reject the whole workflow file before any step runs.
 *
 *   npx tsx scripts/check-workflow-keys.ts [workflow.yml ...]
 */

import { readFileSync } from "fs";

interface Frame {
  indent: number;
  keys: Set<string>;
}

function findDuplicateKeys(source: string): string[] {
  const problems: string[] = [];
  const stack: Frame[] = [];
  let blockIndent: number | null = null;

  source.split("\n").forEach((raw, i) => {
    if (raw.trim() === "" || raw.trim().startsWith("#")) return;
    const indent = raw.length - raw.trimStart().length;

    // Skip the body of a block scalar (`run: |`), which may contain "key:".
    if (blockIndent !== null) {
      if (indent > blockIndent) return;
      blockIndent = null;
    }

    let text = raw.trimStart();
    let keyIndent = indent;
    if (text.startsWith("- ")) {
      // A list item opens a fresh mapping for its inline key.
      while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) {
        stack.pop();
      }
      text = text.slice(2);
      keyIndent = indent + 2;
      stack.push({ indent: keyIndent, keys: new Set() });
    }

    const match = text.match(/^([A-Za-z0-9_.-]+):(\s|$)/);
    if (!match?.[1]) return;

    while (stack.length > 0 && stack[stack.length - 1]!.indent > keyIndent) {
      stack.pop();
    }
    let frame = stack[stack.length - 1];
    if (!frame || frame.indent < keyIndent) {
      frame = { indent: keyIndent, keys: new Set() };
      stack.push(frame);
    }
    if (frame.keys.has(match[1])) {
      problems.push(`line ${i + 1}: duplicate key "${match[1]}"`);
    }
    frame.keys.add(match[1]);

    if (/:\s*[|>][+-]?\s*$/.test(text)) blockIndent = indent;
  });

  return problems;
}

const files = process.argv.slice(2);
if (files.length === 0) files.push(".github/workflows/ci.yml");

let failed = false;
for (const file of files) {
  for (const problem of findDuplicateKeys(readFileSync(file, "utf8"))) {
    console.error(`${file}: ${problem}`);
    failed = true;
  }
}

if (failed) process.exit(1);
console.log("No duplicate workflow keys found.");
