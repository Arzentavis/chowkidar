import assert from "node:assert/strict";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fixerTask } from "../src/agents/fixer.ts";
import { scout } from "../src/agents/scout.ts";
import { newIssueState, type IssueState } from "../src/types.ts";
import { checkMechanicalEdits } from "../src/verifier/mechanical.ts";
import { checkDiff, isProtected } from "../src/verifier/rules.ts";
import { runIssue } from "../src/workflow/issue-workflow.ts";
import { FakeWorld, tempDir, testConfig, testIssue } from "./helpers/fake-world.ts";

const NUMBER = "javascript:S7773";
const SORT = "javascript:S2871";
const HTTPS = "javascript:S5332";
const FONT = "css:S4649";
const limits = testConfig().limits;

/** The problems found when `from` becomes `to` in a test file. An empty text means the fix is allowed. */
function problems(rule: string, from: string, to: string): string {
  const verdict = checkMechanicalEdits(rule, [{ file: "test/a.js", before: from, after: to }]);
  assert.equal(verdict.pass, verdict.reasons.length === 0);
  return verdict.reasons.map((reason) => reason.text).join("\n");
}

const TEST_FILE = [
  "describe('ids', function () {",
  "  it('should parse', function (done) {",
  "    var id = parseInt('12', 10);",
  "    var keys = Object.keys(req.params).sort();",
  "    assert.strictEqual(id, 12);",
  "    done();",
  "  });",
  "});",
  ""
].join("\n");

describe("mechanical edits that are allowed", () => {
  // Lines from the target repo, expressjs/express.
  const lines: [rule: string, from: string, to: string][] = [
    [NUMBER, "        ms = parseInt(ms, 10);", "        ms = Number.parseInt(ms, 10);"],
    [NUMBER, "        if (isNaN(id)) return next('route');", "        if (Number.isNaN(id)) return next('route');"],
    [NUMBER, "  if( isNaN(req.params[name]) ){", "  if( Number.isNaN(req.params[name]) ){"],
    [NUMBER, "  res.cookie('name', 'tobi', { expires: new Date(NaN) })", "  res.cookie('name', 'tobi', { expires: new Date(Number.NaN) })"],
    [NUMBER, "  var x = parseFloat(a) + parseInt(b, 10);", "  var x = Number.parseFloat(a) + Number.parseInt(b, 10);"],
    [SORT, "  var keys = Object.keys(req.params).sort();", "  var keys = Object.keys(req.params).sort((a, b) => a.localeCompare(b));"],
    [SORT, "  var keys = Object.keys(o).sort();", "  var keys = Object.keys(o).sort(function (a, b) { return a.localeCompare(b); });"],
    [SORT, "  var n = sizes.toSorted();", "  var n = sizes.toSorted((x, y) => x - y);"],
    [HTTPS, "  res.location(new URL('http://google.com/')).end();", "  res.location(new URL('https://google.com/')).end();"],
    [HTTPS, "  'HTTP://google.com\\\\@apple.com',", "  'HTTPS://google.com\\\\@apple.com',"],
    [FONT, '  font: 14px "Helvetica Neue", Helvetica;', '  font: 14px "Helvetica Neue", Helvetica, sans-serif;'],
    [FONT, "  font-family: Courier", "  font-family: Courier, monospace"]
  ];
  for (const [rule, from, to] of lines) it(to.trim(), () => assert.equal(problems(rule, from, to), ""));

  it("parseInt and NaN also inside an assertion, because they are the very same values", () => {
    assert.equal(problems(NUMBER, "assert.strictEqual(parseInt(x, 10), 5)", "assert.strictEqual(Number.parseInt(x, 10), 5)"), "");
    assert.equal(problems(NUMBER, "expect(x).to.eql(NaN)", "expect(x).to.eql(Number.NaN)"), "");
  });
});

describe("a fix in a test file", () => {
  const good = TEST_FILE.replace("= parseInt", "= Number.parseInt");
  const change = (from: string, to: string): string => problems(NUMBER, TEST_FILE, good.replace(from, to));

  it("may make the one edit in a whole file", () => {
    assert.equal(problems(NUMBER, TEST_FILE, good), "");
  });

  it("must not delete a test, a line or a file", () => {
    assert.match(problems(NUMBER, TEST_FILE, ""), /lines added or removed/);
    assert.match(change("    assert.strictEqual(id, 12);\n", ""), /lines added or removed/);
    const { reasons } = checkMechanicalEdits(NUMBER, [{ file: "test/a.js", before: TEST_FILE, after: null }]);
    assert.match(reasons[0]?.text ?? "", /added, deleted/);
  });

  it("must not skip, narrow or empty a test", () => {
    for (const [from, to] of [
      ["it(", "it.skip("], ["it(", "xit("], ["describe(", "describe.skip("], ["it(", "it.only("],
      ["    done();", "    // done();"], ["    assert.", "    // assert."], ["    assert.", "    return; assert."]
    ] as const) {
      assert.match(change(from, to), /more than the rule asks for/, to);
    }
  });

  it("must not change what an assertion says", () => {
    for (const [from, to] of [["12);", "13);"], ["strictEqual", "notStrictEqual"], ["strictEqual(id, 12)", "ok(true)"]] as const) {
      assert.match(change(from, to), /more than the rule asks for/, to);
    }
    assert.match(change("should parse", "should Number.parse"), /text in quotes/);
  });

  it("must not touch the arguments, even on the right line", () => {
    assert.match(change("'12', 10", "'12', 16"), /more than the rule asks for/);
    assert.match(change("'12', 10", "'13', 10"), /text in quotes/);
  });

  it("must not make another rule's edit, or go backwards", () => {
    assert.match(problems(NUMBER, "x.sort()", "x.sort((a, b) => a.localeCompare(b))"), /more than/);
    assert.match(problems(SORT, "parseInt(x, 10)", "Number.parseInt(x, 10)"), /more than/);
    assert.match(problems(NUMBER, "Number.isNaN(x)", "isNaN(x)"), /more than/);
    assert.match(problems("javascript:S1128", "a", "b"), /not a mechanical rule/);
  });

  it("must not change text that only looks like code", () => {
    const lines: [string, string][] = [
      ["next('failed to parseInt ' + n)", "next('failed to Number.parseInt ' + n)"],
      [".expect(400, /NaN/)", ".expect(400, /Number.NaN/)"],
      ["var t = `\nNaN\n`;", "var t = `\nNumber.NaN\n`;"],
      ['send("it\'s NaN")', 'send("it\'s Number.NaN")']
    ];
    for (const [from, to] of lines) assert.match(problems(NUMBER, from, to), /text in quotes/, to);
    assert.match(problems(NUMBER, "util.parseInt(x)", "util.Number.parseInt(x)"), /more than/);
  });

  it("must not use isNaN or a new order inside an assertion, where the result could differ", () => {
    const lines: [string, string, string][] = [
      [NUMBER, "assert(isNaN(x))", "assert(Number.isNaN(x))"],
      [NUMBER, "assert.ok(\n  isNaN(x)\n)", "assert.ok(\n  Number.isNaN(x)\n)"],
      [SORT, "assert.deepEqual(a.sort(), ['x'])", "assert.deepEqual(a.sort((a, b) => a.localeCompare(b)), ['x'])"],
      [SORT, "keys.sort()\n  .should.eql(['x'])", "keys.sort((a, b) => a.localeCompare(b))\n  .should.eql(['x'])"]
    ];
    for (const [rule, from, to] of lines) assert.match(problems(rule, from, to), /what an assertion checks/, to);
  });

  it("must use a plain ascending compare function", () => {
    for (const compare of [
      "(a, b) => b.localeCompare(a)", "(a, b) => b - a", "() => 0", "(a, a) => a - a", "compare",
      "(a, b) => a.localeCompare(b, 'de')", "(a, b) => { hack(); return a - b; }"
    ]) {
      assert.notEqual(problems(SORT, "x.sort()", `x.sort(${compare})`), "", compare);
    }
  });
});

describe("an address in a test", () => {
  const before = [
    "it('should redirect', function (done) {",
    "  res.redirect('http://google.com');",
    "  request(app).get('/').expect('Location', 'http://google.com', done)",
    "})",
    "it('should redirect again', function (done) {",
    "  res.redirect('http://google.com');",
    "})"
  ].join("\n");
  const good = before.replace("http:", "https:").replace("'http:", "'https:");

  it("may become https where it goes in and where it is expected, in one test", () => {
    assert.equal(good.split("https:").length, 3);
    assert.equal(problems(HTTPS, before, good), "");
  });

  it("must not change in only one of those places", () => {
    assert.match(problems(HTTPS, before, before.replace("http:", "https:")), /a\.js:2 changes an address in only one place/);
    const expectation = before.replace("'Location', 'http:", "'Location', 'https:");
    assert.match(problems(HTTPS, before, expectation), /a\.js:3 changes an address in only one place/);
  });

  it("must not change in any other way", () => {
    for (const [from, to] of [
      ["https://google.com", "https://example.com"], ["https://google.com", "wss://google.com"], ["'Location', ", ""], ["redirect'", "redirects'"]
    ] as const) {
      assert.notEqual(problems(HTTPS, before, good.replace(from, to)), "", to);
    }
    assert.match(problems(HTTPS, before, good.replace("res.redirect(", "res.location(")), /more than the rule asks for/);
    assert.match(problems(HTTPS, "x('HTTP://a.com')", "x('https://a.com')"), /text in quotes/);
    assert.match(problems(HTTPS, "x('https://a.com')", "x('http://a.com')"), /more than the rule asks for/);
  });

  it("is never touched outside test/ and examples/, where a new protocol could break a connection", () => {
    assert.equal(isProtected("test/res.location.js", limits, HTTPS), false);
    assert.equal(isProtected("lib/request.js", limits, HTTPS), true);
    assert.equal(isProtected("lib/request.js", limits, NUMBER), false);
    const diff = { files: ["test/a.js", "lib/request.js"], linesChanged: 2, addedLines: [] };
    assert.match(checkDiff(diff, "test/a.js", limits, HTTPS).reasons[0]?.text ?? "", /protected files: lib\/request\.js$/);
  });
});

describe("a font list", () => {
  it("may only gain a generic family at its end", () => {
    const from = "font: 14px Helvetica;";
    for (const to of ["font: 16px Helvetica, sans-serif;", "font: 14px Arial, sans-serif;", "font: 14px Helvetica, Arial;", "font: 14px sans-serif, Helvetica;"]) {
      assert.match(problems(FONT, from, to), /more than the rule asks for/, to);
    }
  });
});

describe("where the exception applies", () => {
  it("opens test/ and examples/ to the mechanical rules only", () => {
    for (const file of ["test/app.router.js", "examples/params/index.js", "test/acceptance/auth.js"]) {
      assert.equal(isProtected(file, limits), true, file);
      assert.equal(isProtected(file, limits, "javascript:S1128"), true, file);
      assert.equal(isProtected(file, limits, NUMBER), false, file);
      assert.equal(isProtected(file, limits, SORT), false, file);
    }
  });

  it("keeps everything else in those folders protected", () => {
    for (const file of ["examples/a/package.json", "test/.env", "test/tsconfig.json", ".github/workflows/ci.yml", "tests/a.js"]) {
      assert.equal(isProtected(file, limits, NUMBER), true, file);
    }
    const diff = { files: ["test/a.js", "package.json"], linesChanged: 2, addedLines: [] };
    assert.match(checkDiff(diff, "test/a.js", limits, NUMBER).reasons[0]?.text ?? "", /protected files: package\.json$/);
  });

  it("lets Scout queue those issues, and tells the fixer the only edit it may make", async (t) => {
    const world = new FakeWorld(tempDir(t), {
      issues: [
        testIssue(1, { rule: NUMBER, file: "test/a.js" }),
        testIssue(2, { rule: "javascript:S1128", file: "test/a.js" }),
        testIssue(3, { rule: SORT, file: "examples/b.js" })
      ]
    });
    const queued = await scout(world.deps("n"));
    assert.deepEqual(queued.map((issue) => issue.rule), [NUMBER, SORT]);
    assert.match(fixerTask(testIssue(1, { rule: NUMBER, file: "test/a.js" }), limits), /only edit allowed is to put `Number\.`/);
    assert.match(fixerTask(testIssue(1, { rule: HTTPS, file: "test/a.js" }), limits), /every other place in the same test/);
    assert.match(fixerTask(testIssue(1, { rule: NUMBER, file: "lib/a.js" }), limits), /Do not edit tests/);
  });
});

describe("the whole path for an issue in a test file", () => {
  const play = async (t: TestContext, texts?: { before: string; after: string }): Promise<{ world: FakeWorld; state: IssueState }> => {
    const issue = testIssue(1, { rule: NUMBER, file: "test/a.js" });
    const world = new FakeWorld(tempDir(t), { issues: [issue], texts });
    const state = await runIssue(newIssueState("n", issue), world.deps("n"), path.join(world.dir, "n"));
    return { world, state };
  };

  it("merges the mechanical edit", async (t) => {
    const { state } = await play(t, { before: TEST_FILE, after: TEST_FILE.replace("= parseInt", "= Number.parseInt") });
    assert.equal(state.outcome, "merged");
  });

  it("rejects a skipped test, or a file it could not compare, before anything is pushed", async (t) => {
    for (const texts of [{ before: TEST_FILE, after: TEST_FILE.replace("it(", "it.skip(") }, undefined]) {
      const { world, state } = await play(t, texts);
      assert.equal(state.rejection?.step, "fixer_commit");
      assert.equal(world.effects("push").length, 0);
    }
  });
});
