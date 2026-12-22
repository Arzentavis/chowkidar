import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";

// Runs the tests and writes coverage/lcov.info, the file SonarQube reads.
mkdirSync("coverage", { recursive: true });
const result = spawnSync(
  process.execPath,
  [
    "--test",
    "--experimental-test-coverage",
    "--test-coverage-include=src/**",
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=lcov",
    "--test-reporter-destination=coverage/lcov.info",
    "tests/**/*.test.ts"
  ],
  { stdio: "inherit" }
);
process.exitCode = result.status ?? 1;
