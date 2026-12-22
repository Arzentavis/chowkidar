import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

// The @omega scope on npm belongs to someone else. Omega's own packages are published under @future-agi.
it("installs Omega from @future-agi and nothing from @omega", () => {
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as {
    packages: Record<string, { resolved?: string }>;
  };
  const names = Object.keys(lock.packages);
  assert.deepEqual(names.filter((name) => name.includes("node_modules/@omega/")), []);
  for (const name of ["omega-core", "omega-sdk", "omega-memory"]) {
    const entry = lock.packages[`node_modules/@future-agi/${name}`];
    assert.match(entry?.resolved ?? "", /^https:\/\/registry\.npmjs\.org\/@future-agi\//, name);
  }
});
