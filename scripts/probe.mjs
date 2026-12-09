#!/usr/bin/env node
// Cross-language contract test.
//
// The kernel is Rust, the plugin is JavaScript, and the only thing they agree on
// is a byte layout. This script speaks that layout from the other side: if a
// header stops being JSON, a length prefix drifts, or a payload loses a byte,
// this fails before a user ever sees it.
//
//   node scripts/probe.mjs [path-to-adgc]
//
// Exit code 0 means every check passed.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const bin = resolve(process.argv[2] ?? "target/release/adgc" + (process.platform === "win32" ? ".exe" : ""));
// Not the system temp directory: a confined host can refuse it for a child
// process even when the caller could write there.
const scratchParent = join(process.cwd(), "_tmp");
mkdirSync(scratchParent, { recursive: true });
const archive = mkdtempSync(join(scratchParent, "probe-"));

class Conn {
  constructor(child) {
    this.child = child;
    this.buffer = Buffer.alloc(0);
    this.pending = [];
    this.decodeFailure = null;
    child.stdout.on("data", (chunk) => this.#feed(chunk));
    child.on("exit", (code) => {
      while (this.pending.length > 0) {
        const waiter = this.pending.shift();
        waiter.reject(new Error("adgc exited with code " + code));
      }
    });
  }

  #feed(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 4) return;
      const total = this.buffer.readUInt32BE(0);
      if (this.buffer.length < 4 + total) return;
      const body = this.buffer.subarray(4, 4 + total);
      this.buffer = this.buffer.subarray(4 + total);
      const headerLen = body.readUInt16BE(0);
      const header = JSON.parse(body.subarray(2, 2 + headerLen).toString("utf8"));
      const payload = body.subarray(2 + headerLen);
      const waiter = this.pending.shift();
      if (!waiter) {
        this.decodeFailure = "response without a request";
        return;
      }
      waiter.resolve({ header, payload });
    }
  }

  request(header, payload = Buffer.alloc(0)) {
    const head = Buffer.from(JSON.stringify(header), "utf8");
    if (head.length > 65535) throw new Error("header too large");
    const total = 2 + head.length + payload.length;
    const frame = Buffer.alloc(4 + total);
    frame.writeUInt32BE(total, 0);
    frame.writeUInt16BE(head.length, 4);
    head.copy(frame, 6);
    payload.copy(frame, 6 + head.length);
    return new Promise((resolvePromise, rejectPromise) => {
      this.pending.push({ resolve: resolvePromise, reject: rejectPromise });
      this.child.stdin.write(frame);
    });
  }

  close() {
    this.child.stdin.end();
  }
}

const results = [];
function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, ok: true, detail });
  } catch (error) {
    results.push({ name, ok: false, detail: error.message });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const child = spawn(bin, ["serve"], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, ADGC_ARCHIVE: archive },
});
const conn = new Conn(child);

const hello = await conn.request({ id: 1, method: "hello" });
check("hello answers with a protocol version", () => {
  assert(hello.header.ok === true, "not ok");
  assert(hello.header.proto === 1, "proto " + hello.header.proto);
  assert(typeof hello.header.version === "string", "no version");
});

const slimInput = Buffer.from("line\u001b[31m one\u001b[0m\r\n".repeat(400), "utf8");
const slim = await conn.request(
  {
    id: 2,
    method: "slim",
    threshold_tokens: 200,
    head_lines: 5,
    tail_lines: 3,
    items: [{ id: "a", len: slimInput.length, is_error: false }],
  },
  slimInput,
);
check("slim returns shorter bytes and a mode", () => {
  assert(slim.header.ok === true, "not ok: " + JSON.stringify(slim.header));
  assert(slim.header.items.length === 1, "item count");
  assert(slim.header.items[0].mode !== "none", "nothing changed: " + slim.header.items[0].mode);
  assert(slim.payload.length === slim.header.items[0].len, "declared length mismatch");
  assert(slim.header.after < slim.header.before, "no tokens saved");
});

const errorInput = Buffer.from("fatal: nope\n".repeat(500), "utf8");
const untouched = await conn.request(
  { id: 3, method: "slim", items: [{ id: "e", len: errorInput.length, is_error: true }] },
  errorInput,
);
check("an error result is returned untouched", () => {
  assert(untouched.header.items[0].mode === "none", "mode " + untouched.header.items[0].mode);
  assert(untouched.payload.length === 0, "bytes were returned for an untouched item");
});

const nasty = Buffer.from([0xed, 0xa0, 0x80, 0xff, 0x00, 0x41, 0x0a]);
const put = await conn.request({ id: 4, method: "archive.put", session: "probe:h:session:abc", kind: "tool" }, nasty);
check("archive.put accepts bytes that are not valid UTF-8", () => {
  assert(put.header.ok === true, "not ok: " + JSON.stringify(put.header));
  assert(/^b[0-9a-f]{10}$/.test(put.header.block_id), "block id " + put.header.block_id);
});

const back = await conn.request({ id: 5, method: "archive.get", block_id: put.header.block_id, mode: "all" });
check("archive.get returns the same bytes", () => {
  assert(back.payload.equals(nasty), "byte mismatch");
});

const missing = await conn.request({ id: 6, method: "archive.get", block_id: "b0000000000" });
check("a missing block is an error, not a crash", () => {
  assert(missing.header.ok === false, "reported success");
  assert(missing.header.code === "unknown_block", "code " + missing.header.code);
});

const sessionBody = Buffer.from(
  Array.from({ length: 40 }, (_, i) => "row " + i + " token-xyz\n").join(""),
  "utf8",
);
await conn.request({ id: 7, method: "archive.put", session: "probe:h:session:abc", kind: "fold" }, sessionBody);
const page = await conn.request({ id: 8, method: "search", query: "token-xyz", context_lines: 1, max_hits: 3 });
check("search pages with a cursor", () => {
  assert(page.header.ok === true, "not ok");
  assert(page.header.hits.length === 3, "hits " + page.header.hits.length);
  assert(page.header.has_more === true, "has_more");
  assert(typeof page.header.cursor === "string", "no cursor");
});
const next = await conn.request({
  id: 9,
  method: "search",
  query: "token-xyz",
  context_lines: 1,
  max_hits: 3,
  cursor: page.header.cursor,
});
check("the second page starts after the cursor", () => {
  assert(next.header.hits[0].line === 4, "first line " + next.header.hits[0].line);
});

const fold = await conn.request({ id: 10, method: "prompt.fold", language: "Chinese", focus: "keep the port" });
check("prompt.fold returns a filled instruction and no payload", () => {
  assert(fold.header.ok === true, "not ok");
  const foldText = fold.header.rules + "\n\n" + fold.header.directive;
  assert(foldText.includes("Chinese"), "language missing");
  assert(foldText.includes("Stop when you run out of true things"), "instruction missing");
  assert(foldText.includes("keep the port"), "focus missing");
  assert(!foldText.includes("{language}"), "placeholder survived");
  assert(fold.payload.length === 0, "unexpected payload");
});

const bad = await conn.request({ id: 11, method: "nonsense" });
check("an unknown method is refused by name", () => {
  assert(bad.header.ok === false, "reported success");
  assert(bad.header.code === "unknown_method", "code " + bad.header.code);
});

const stats = await conn.request({ id: 12, method: "stats" });
check("stats counts what was archived", () => {
  assert(stats.header.blocks === 2, "blocks " + stats.header.blocks);
  assert(stats.header.raw_bytes >= nasty.length + sessionBody.length, "raw bytes");
});

conn.close();
await new Promise((done) => child.on("exit", done));
rmSync(archive, { recursive: true, force: true });

for (const result of results) {
  console.log((result.ok ? "PASS  " : "FAIL  ") + result.name + (result.ok ? "" : ": " + result.detail));
}
const failed = results.filter((result) => !result.ok).length;
console.log("\n" + (results.length - failed) + " passed, " + failed + " failed");
process.exit(failed === 0 ? 0 : 1);
