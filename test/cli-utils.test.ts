import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArguments } from "../src/cli.js";
import { redactSecrets } from "../src/utils.js";

test("parses the documented monitor options", () => {
  const parsed = parseArguments(["--task", "abc", "--all", "--no-follow", "--redact", "--json", "--codex-home", "/tmp/codex"]);
  assert.equal(parsed.command, "monitor");
  assert.equal(parsed.options.task, "abc");
  assert.equal(parsed.options.all, true);
  assert.equal(parsed.options.follow, false);
  assert.equal(parsed.options.codexHome, "/tmp/codex");
});

test("rejects conflicting and invalid options", () => {
  assert.throws(() => parseArguments(["--last", "--task", "abc"]), /either --task or --last/);
  assert.throws(() => parseArguments(["--limit", "-1"]), /non-negative integer/);
  assert.throws(() => parseArguments(["--unknown"]), /Unknown option/);
});

test("redacts common secrets without changing ordinary terminal output", () => {
  const input = "Authorization: Bearer abc123 api_key=secret-value normal output sk-abcdefghijklmnop";
  const output = redactSecrets(input);
  assert.doesNotMatch(output, /abc123|secret-value|sk-abcdefghijklmnop/);
  assert.match(output, /normal output/);
});
