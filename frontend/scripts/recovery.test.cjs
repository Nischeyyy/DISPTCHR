const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");
const { readFileSync } = require("node:fs");
const source = readFileSync(require.resolve("../src/auth/navigation.ts"), "utf8");
const navigation = {};
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { exports: navigation });

test("recovery stays open for signed-out guards without exposing their tabs", () => {
  assert.equal(navigation.authRedirect("reset-password", false), null);
  assert.equal(navigation.authRedirect("reset-password", true), null);
  assert.equal(navigation.authRedirect("(tabs)", false), "/(auth)/login");
  assert.equal(navigation.authRedirect("wallet", false), "/(auth)/login");
  assert.equal(navigation.authRedirect("(auth)", true), "/(tabs)");
});

test("accept a pasted reset code or app link and reject partial or ambiguous inputs", () => {
  const token = "x".repeat(41) + "_-";
  assert.equal(navigation.resetCode(" " + token + "\n"), token);
  assert.equal(navigation.resetCode("disptchr://reset-password?token=" + token), token);
  for (const value of [undefined, [token, token], token.slice(1), token + "&x=1", "https://example.invalid/" + token]) {
    assert.equal(navigation.resetCode(value), "");
  }
});
