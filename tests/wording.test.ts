import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkWording, wordingPrompt } from "../src/report/wording.ts";
import { newIssueState, type IssueState } from "../src/types.ts";
import type { NightState } from "../src/workflow/night-run.ts";
import { testIssue } from "./helpers/fake-world.ts";

function night(...results: Partial<IssueState>[]): NightState {
  return {
    runId: "n", startedAt: "s", endedAt: "e", status: "running", stopReason: null,
    queue: results.map((result, index) => {
      const issue = testIssue(index + 1);
      return { issue, error: null, result: { ...newIssueState("n", issue), ...result } };
    })
  };
}

const rejected: Partial<IssueState> = {
  outcome: "rejected",
  rejection: { step: "verifier_tests", reasons: [{ text: "Tests failed: exit code 1", retryable: false }] }
};
const reply = (greeting: unknown, item1?: unknown): string => JSON.stringify({ greeting, rejected: item1 === undefined ? {} : { item1 } });

describe("checkWording", () => {
  it("accepts plain sentences, also inside a code fence, and files them by issue", () => {
    const text = `\`\`\`json\n${reply("The night went fine.", "The tests did not pass.")}\n\`\`\``;
    assert.deepEqual(checkWording(text, night(rejected)), {
      greeting: "The night went fine.",
      rejected: { [testIssue(1).key]: "The tests did not pass." }
    });
  });

  const bad: [string, string, RegExp][] = [
    ["a digit", "We tried 3 fixes.", /a number/],
    ["a number word", "Two fixes were tried.", /a count/],
    ["a sweeping claim", "None of the fixes worked.", /a count/],
    ["a link", "See https://example.test for more.", /a link/],
    ["a path", "The fix in src/app was bad.", /a path/],
    ["markup", "The night was **great**.", /markup/],
    ["a file name", "The change to app.ts was bad.", /a file or rule name/],
    ["a merge that did not happen", "The fix was merged.", /did not happen/],
    ["extra lines", "Fine.\nMore.", /more than one line/],
    ["too much text", "word ".repeat(100), /too long/],
    ["no text", " ", /missing/]
  ];
  for (const [name, text, problem] of bad) {
    it(`refuses ${name}, in the greeting and in a reason`, () => {
      assert.throws(() => checkWording(reply(text, "The tests did not pass."), night(rejected)), problem);
      assert.throws(() => checkWording(reply("A quiet night.", text), night(rejected)), problem);
    });
  }

  it("refuses a missing issue, an unknown issue and a reply that is not JSON", () => {
    assert.throws(() => checkWording(reply("A quiet night."), night(rejected)), /item1 is missing/);
    assert.throws(() => checkWording(reply("A quiet night.", "It was slow."), night({ outcome: "merged" })), /not rejected/);
    assert.throws(() => checkWording("Sorry, I cannot help.", night(rejected)), /not JSON/);
  });

  it("allows the word merged when something was merged", () => {
    assert.equal(checkWording(reply("A fix was merged."), night({ outcome: "merged" })).greeting, "A fix was merged.");
  });
});

it("the prompt gives the model reasons, but no issue keys, files or links to repeat", () => {
  const prompt = wordingPrompt(night({ ...rejected, prUrl: "https://github.example/pull/7" }));
  assert.match(prompt, /Tests failed: exit code 1/);
  for (const hidden of [testIssue(1).key, testIssue(1).file, "github.example"]) assert.equal(prompt.includes(hidden), false, hidden);
});
