// Context integrity (brief requirement 5; rubric row "Context integrity"): pi-route must never rewrite a request.
// This test reads the plugin's own source and fails if any file registers a hook that can change what is sent.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : f.endsWith(".ts") ? [join(dir, f)] : []));

test("no source file registers before_provider_request, context or context_with_system", () => {
  const offenders: string[] = [];
  for (const f of files(SRC)) {
    const code = readFileSync(f, "utf8").replace(/\/\/.*$/gm, ""); // comments may name the hooks
    if (/\.on\(\s*["'`](before_provider_request|context|context_with_system)["'`]/.test(code)) offenders.push(f);
  }
  assert.deepEqual(offenders, []);
});

test("message_end and tool_result handlers never return a replacement", () => {
  const code = readFileSync(join(SRC, "index.ts"), "utf8");
  for (const ev of ["message_end", "tool_result"]) {
    const at = code.indexOf(`pi.on("${ev}"`);
    if (at < 0) continue;
    const body = code.slice(at, code.indexOf("\n  });", at));
    assert.ok(!/return\s*\{/.test(body), `${ev} handler returns an object`);
  }
});

test("the only message pi-route adds is the one HB-1 note, appended as a steer message (never a rewrite)", () => {
  let count = 0;
  for (const f of files(SRC)) {
    const code = readFileSync(f, "utf8").replace(/\/\/.*$/gm, "");
    const calls = code.match(/pi\.(sendMessage|sendUserMessage)\(/g) ?? [];
    count += calls.length;
    if (calls.length) assert.match(code, /deliverAs:\s*"steer"/, `${f} adds a message without deliverAs steer`);
  }
  assert.equal(count, 1);
});
