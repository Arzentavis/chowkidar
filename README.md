# Chowkidar

Chowkidar, a night watchman for SonarQube debt.

- **Repo:** https://github.com/Arzentavis/chowkidar
- **SonarQube Cloud project:** https://sonarcloud.io/project/overview?id=Arzentavis_chowkidar
- **Target repo, all pull requests:** https://github.com/Arzentavis/express/pulls?q=is%3Apr
- **Demo video:** **https://youtu.be/R4W9VK_bweU**

## Judge this in 60 seconds

**The 6-hour run.** It started on 22 Dec 2026 at 21:59 IST and ended on 23 Dec at 04:32 IST. That is 6 h 32 min unattended, with 23 Scout polls.

| Tried | Merged | Rejected | Reverted | Skipped |
| ---: | ---: | ---: | ---: | ---: |
| 28 | 27 | 1 | 0 | 15 |

Scout's first poll found 43 eligible issues. All 43 are accounted for: 27 merged, 1 rejected, and 15 that needed no pull request because a neighbouring fix had already cleared them. The one rejected fix changed an address at line 13 of test/res.redirect.js but not at line 18, so the Verifier refused it. Pull request #28 then changed both.

The 15 skipped issues had already been cleared by a neighbouring fix. Evidence: [steps.log](runs/2026-12-22-6/steps.log) and [report.md](runs/2026-12-22-6/report.md). The report says 22:00 to 04:29, because it leaves out the startup checks and the writing of the report.

**The target.** We ran it on our fork of expressjs/express, which has 1,290 tests. Over all our runs it opened 36 pull requests. All 36 are merged, each with a green SonarQube quality gate. A rejected fix never got a pull request.

We read all 36 merged pull requests by hand. All 36 were correct.

**SonarQube Cloud counts for the [fork](https://sonarcloud.io/project/overview?id=Arzentavis_express):**

| | First scan, 22 Dec 16:56 IST | After the run |
| --- | ---: | ---: |
| Security | 46 | 14 |
| Reliability | 29 | 9 |
| Maintainability | 12 | 0 |

**Our own repo.** The first scan of Chowkidar found 7 security issues. Now there are 0, and the gate is Passed.

**Pull the plug.** We closed the PowerShell window while a fix was being made. Then we opened a new window and ran `node dist\cli.js run`. The log shows three cuts in that run: two during the fix step, and one just after a merge. Each time it carried on from the last checkpoint. Both fixes were merged once. Look for `carrying on from the last checkpoint` in [steps.log](runs/2026-12-22-5/steps.log).

To repeat it without any accounts, run the tests that kill a real process inside each agent. The outside services are simulated:

```powershell
npm.cmd ci
node --test tests/resume.test.ts tests/team.test.ts
```

To repeat it for real, [set it up](#set-up) and run `node dist\cli.js run --again`. Close the window with the X button when `steps.log` shows `fixer_fix: started`. Then open a new window and run `node dist\cli.js run`.

## How the two tools work together

- **Tirion** writes every code change.
- **SonarQube** finds the issues and checks each fix. Nothing merges until SonarQube passes it.
- **Omega** runs the team, the handoffs and the resume. The details are in [What Omega does here](#what-omega-does-here).

Chowkidar is a team of four [Omega](https://github.com/future-agi/omega) agents:

| Agent | What it does | Hands off to | Uses an LLM? |
| --- | --- | --- | --- |
| **Scout** | Reads the open issues and queues those whose rule is on your allow-list | Fixer | No |
| **Fixer** | Makes a branch and runs `tirion --prompt` on one issue | Verifier | Only `tirion`, to write the fix |
| **Verifier** | Runs the tests, checks the quality gate, then merges or rejects | Reporter | No |
| **Reporter** | Records each result and writes the morning report | – | Only `tirion`, to reword the report |

**Code decides; an LLM only writes the fix and rewords the report.** Omega asks a model what each agent does next. Here that "model" is a small set of fixed rules in `src/team/rules-provider.ts`: call the agent's own tool, then hand off to the next agent. No LLM chooses a tool, a handoff or an outcome.

## Known limits

- **The old issue is confirmed only after the merge.** On SonarQube's Free plan we can't confirm it on the pull request. If the issue is still there after the merge, Chowkidar reverts the fix automatically.
- **The fork's own gate on main is red.** It failed on one condition: 14.3% duplicated lines on 56 new lines, where the limit is 3%. There are 0 new issues. It turned red during the 6-hour run, at 22:36 IST. Our fixes touched lines inside test blocks that were already near-copies, all in `test/res.location.js`. Each pull request passed its own gate.
- **The http-to-https rule changes sample addresses inside tests.** The [rules for these edits](#fixes-in-test-and-examples) are below.
- **The 6-hour run fixed nothing after its first 70 minutes.** The last fix finished at 23:09 IST. After that the queue was empty and Scout polled.
- **We have not seen a real usage-limit outage.** The code handles one, and [we tested it](tests/outage.test.ts) with simulated services.

## Built during the event

We built everything in this repo on 22 and 23 Dec 2026. The target is a fork we made on 22 Dec.

## AI tools used

- **Tirion** wrote all the code.
  - Chowkidar itself: Claude Opus 5.6.
  - The fixer, pull requests 1 to 7: Claude Opus 5.6.
  - The fixer, pull requests 8 to 36, which include the whole 6-hour run: Claude Haiku 5.5 at low effort.
  - The wording of the morning report: Claude Opus 5.6.
- **Claude** helped with planning, review, account setup in the browser, drafting documents and editing the demo video. We drafted the plan, the prompts and the reviews with it, and decided what to accept.

By hand, we:

- created the GitHub repo, the SonarQube Cloud project and the two tokens
- pasted the prompts into Tirion and answered its questions
- approved the rule list, which Tirion proposed
- started the runs, including the 6-hour one. Tirion started one, `2026-12-22-4`, when we asked it to retry two rejected fixes.
- closed the terminal window for the pull-the-plug test
- recorded the video

## Team

We are three students. We built this together in one room, on one laptop, over two days. That is why every commit shows Arka's GitHub account. We read the rules together, picked the idea together, and talked through our prompts and the commands we typed before anyone pressed Enter.

Arka Prabha Bauri: It was my laptop, so I did the typing. I installed Tirion and Omega, made the GitHub repo, and set up SonarQube Cloud and the two tokens. I forked Express and ran its 1,290 tests before we let any agent touch it. I pasted our prompts into Tirion, answered its questions, and followed the commands as they ran. I closed the terminal window in the pull-the-plug tests. I started the night run at 21:59 and left the laptop alone until morning.

Aryan Raj: I sat with Arka through the build and worked out the commands and the answers to Tirion's questions with him. In the morning I checked the run log and the report against what GitHub and SonarQube showed, and we committed them. I read pull requests #1 to #18 on the Express fork by hand to check the fixes were right. I recorded the screen clips and the voice for the video, and edited it.

Akash Deep: I worked through the commands and the decisions with Arka and Aryan, and kept an eye on the pull requests and the SonarQube results as they came in. I read pull requests #19 to #36 by hand to check the fixes were right. I followed our README on a second computer and wrote down what was unclear. I wrote the feedback form on Tirion and Omega, and the posts. I opened every link signed out before we submitted.

## What it will and won't do

A fix is merged only if **all** of these hold:

- It is small, touches the file with the issue, and leaves tests, examples, dependencies, CI and lint settings alone. Four mechanical rules are an [exception](#fixes-in-test-and-examples).
- It doesn't hide the issue with `NOSONAR`, `eslint-disable`, `@ts-ignore` or similar.
- Your tests pass.
- The pull request's quality gate is `OK` for exactly the commit that was tested, with no new issue of the same rule.
- Main hasn't moved since the tests ran.

After the merge, Chowkidar waits for SonarQube to analyse main and checks that the issue is `FIXED`. If it isn't, or no analysis arrives in time, the fix is reverted.

**Nothing is ever pushed to main directly.** Reverts go through a pull request too, under the same tests and gate. If a revert can't be merged, Chowkidar leaves its pull request open, stops for the night and lists it under "Needs you" in the report.

The issue is checked after the merge because pull request analysis only reports *new* issues. It can't show that an old one was fixed.

## Fixes in test/ and examples/

These folders are protected, except for four rules whose fix is always the same small edit:

| Rule | The only edit allowed |
| --- | --- |
| `S7773` | `Number.parseInt`, `Number.parseFloat`, `Number.isNaN` and `Number.NaN` instead of the global names |
| `S2871` | A plain ascending compare function for `sort()` or `toSorted()` |
| `S5332` | `https://` instead of `http://` in a sample address |
| `css:S4649` | A generic family, such as `sans-serif`, at the end of a font list |

The Verifier's rules compare the file before and after, line by line. Undoing the edit must give back the old file exactly, so a fix can't delete, skip, add or rewrite a test, or change an assertion or any quoted text. Inside an assertion, `isNaN` and `sort()` are left alone too, because there the result could differ.

`S5332` is the one exception to that: the address is quoted text, and often an expected value. Only the `s` may be added, and it must be added everywhere that address appears in the same test, so what goes in and what is expected still match. This rule is never fixed outside these folders, because in shipped code a new protocol can break a connection.

One case can't be seen this way: `Number.isNaN` doesn't convert its argument, so a result that is stored first and asserted later could change. Your tests still have to pass.

The rules and folders are set by `limits.mechanicalRules` and `limits.mechanicalPaths`. Other protected files in those folders, such as `package.json`, stay protected.

## The morning report

The report opens with a one-line greeting, the times in IST and UTC, and how many eligible issues are still open: those that Scout would queue on another night. Then come the counts and these lists:

- **Needs you:** an unproven fix that is still on main, why the night stopped early, and issues that won't be tried again. It is always there, even when nothing needs you.
- **Rejected** and **Reverted:** each fix with its reason in plain words. Long tool output is shortened.
- **Rejected, then cleared by a later fix:** rejected fixes whose issue is no longer open. Reporter asks SonarQube again just before it writes the report. They still count as rejected, but they don't need you. If SonarQube can't be asked, the issue stays under "Needs you".
- **Merged**, **Skipped** and **Not finished**.

A reverted fix counts as reverted, not as rejected, so tried = merged + rejected + reverted.

Code writes every count, list, link and reason from the facts in `night.json`. `tirion` may word the greeting and add one plain sentence per rejected or reverted fix. Its text is dropped, and you get the plain report, if `tirion` is unavailable or the text contains a number, a counting word, a link, a path, a file or rule name, an unknown issue, or a merge that didn't happen.

Those checks can't catch every misleading sentence, so the original reason always stays above the reworded one. Set `report.useModel` to `false` to never ask a model.

## What Omega does here

| Omega feature | What it does in Chowkidar |
| --- | --- |
| `agent`, `tool` | Define the four agents and their tools |
| `defineTeam`, `omega_handoff` | Put the agents in a fixed order. Each step is set to `handoffs: "route"`, so Omega starts the next agent from the previous agent's handoff. |
| `AgentWorkflowRunner` | Runs the team, and the 11 steps inside Fixer and Verifier. Makes a checkpoint after every agent and every step, and resumes from it. |
| `FileDurableRunStore`, `DurableRunController`, `DurableRunWorker` | Keep the night's jobs (polls, issues, the report), run them one at a time, and pick up a job that was cut off |
| `SubagentSupervisor`, `LocalSandbox` | Start `tirion` with a time limit and a minimal environment, and record each session |
| `createMemoryEventLog` | Remembers finished issues from earlier nights |

What Chowkidar's own code does:

- **Every decision:** which issues are safe, the verifier rules, merging, reverting and when to stop.
- **Saving checkpoints:** Omega creates them and resumes from them; Chowkidar writes them to disk.
- **Never merging twice:** each merge first asks GitHub whether the pull request is already merged.
- **Starting the team:** Omega's durable worker runs single agents and doesn't follow handoffs. Each issue job therefore runs a small launcher agent, `chowkidar`, whose only tool starts or resumes the team. It isn't a member of the team.
- **Watch mode:** the timing of polls. Omega has no part in it, except that each poll is one of its jobs.

### Omega on Windows

| What goes wrong | What Chowkidar does |
| --- | --- |
| `FileMemoryStore` locks with symlinks, which Windows refuses without Developer Mode | Uses the event log from the same package |
| `FileDurableRunStore` fails with `EPERM` while another program, such as a virus scanner, holds its file | Repeats the operation for up to about nine seconds |
| A timeout stops only the direct process, not what it started | Gives `tirion` its own, earlier `--timeout`, so it can clean up itself |
| Workers don't get `USERPROFILE`, `LOCALAPPDATA` and similar variables, so `tirion` can't find its sign-in | Passes those variables by name |
| Files that Omega marks as owner-only get no such protection | Keeps tokens out of them. They have the normal permissions of your folder. |

One limit isn't about Windows: with its tool journal on, Omega refuses to repeat a tool that a kill cut off. The journal is switched off, because Chowkidar's tools are written to be repeated.

## Before you start

- Windows with Node.js 22.18 or later, Git, and `tirion` installed and signed in
- A target repo on GitHub, cloned on this PC, that allows squash merges
- A SonarQube Cloud project for it that analyses **pull requests and main**, by automatic analysis or by your CI. The Free plan is enough.

## Set up

```powershell
npm.cmd ci
npm.cmd run build
Copy-Item .env.example .env
```

1. Put your two tokens in `.env`. Chowkidar reads them only from there.
2. In `chowkidar.config.json`, set `target.path`, `github.repository`, `sonar.projectKey` and your test commands.
3. Check everything without touching any issue. This runs your tests on main and sends `tirion` one tiny prompt, to prove it is signed in. Every night starts with the same check.

   ```powershell
   node dist\cli.js preflight
   ```

For a first run, set `limits.maxIssuesPerNight` to 1.

## Use

```powershell
node dist\cli.js run              # carry on with an unfinished night, or start tonight's
node dist\cli.js run --hours 6.5  # keep watching for new issues for 6.5 hours
node dist\cli.js run --again      # start another run on the same date
node dist\cli.js report           # show the newest night's counts and where its report is
```

Without `--hours`, the night ends when the queue is empty. With it, Scout polls SonarQube again whenever the queue is empty and 15 minutes have passed, and logs each poll. When the time is up, no new fix starts, but one that is under way is finished. `limits.maxIssuesPerNight` counts for the whole night. Three rejections in a row, or a revert that needs you, still end the night early.

While it runs, Chowkidar tells Windows every 30 seconds that the PC is in use, so it doesn't go to sleep when idle. It changes no power settings. Closing the lid or choosing Sleep still works.

To run it every night at 23:00:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1 -At 23:00 -Hours 6.5
```

## Settings

| Setting | Meaning |
| --- | --- |
| `rules.allow` | The only rules Scout may queue. The defaults are low-risk TypeScript, JavaScript and CSS rules. |
| `target.path` | The clone of the target repo. It must be in the same parent folder as Chowkidar, or deeper. |
| `commands.setup`, `commands.test` | How to install and test the target repo. `setup` is optional. Each is one program with its arguments: there is no shell, so `&&`, `\|` and `>` are refused. On Windows, tools that are `.cmd` files must be run through `npm` or `npx`. |
| `sonar.organization`, `sonar.projectKey` | The SonarQube Cloud project of the target. `organization` is optional. |
| `sonar.analysisTimeoutMinutes` | How long to wait for each analysis |
| `fixer.model`, `fixer.effort` | The model and reasoning effort for fixes, for example `claude-haiku-5-5` and `low`. Leave one out to use `tirion`'s own setting. The report's wording always uses `tirion`'s own settings. |
| `fixer.timeoutMinutes`, `fixer.maxModelRequests` | Limits for each `tirion` run |
| `watch.pollMinutes` | Time between polls with `--hours`. The default is 15. |
| `report.useModel` | Whether `tirion` may reword the report. The default is `true`. |
| `limits.maxIssuesPerNight` | The most issues to try in one night |
| `limits.maxFilesChanged`, `limits.maxLinesChanged` | The largest fix that is accepted |
| `limits.stopAfterConsecutiveRejections` | Stop for the night after this many rejections in a row |
| `limits.protectedPaths` | Files a fix may not change, and where Scout ignores issues |
| `limits.mechanicalRules`, `limits.mechanicalPaths` | The rules that may be fixed in protected folders, and which of the `protectedPaths` they open. Rules must be in `rules.allow` too. |
| `target.worktreeRoot` | Where fixes are made. The default is a `-chowkidar` folder beside the target repo. |

## Files from each run

```
runs/
  memory.jsonl               issues finished on earlier nights
  2026-12-22/
    steps.log                one timestamped line per step, poll and handoff (committed)
    report.md                the morning report (committed)
    night.json               the queue and each result (committed)
    queue.json               Omega's durable store: the night's jobs
    team/<issue>.json        the last agent that finished, for each issue
    checkpoints/<issue>.json the last step that finished, for each issue
    tirion-sessions.json     what each tirion run printed (Omega encrypts it)
```

Git keeps only `steps.log`, `report.md` and `night.json`. Everything else in `runs/` is ignored, because it holds raw output. Chowkidar never commits these files itself.

Timestamps in `steps.log` and `night.json` are in UTC, which the `Z` at the end stands for. IST is 5 hours 30 minutes ahead, so `22:15Z` is 03:45 IST the next day. The report shows both.

Every line in `steps.log` names an agent. `chowkidar` stands for the program itself, for example during preflight:

```
2026-12-22T22:15:00.000Z [night] scout: poll 2: 4 open, 1 new
2026-12-22T22:15:01.000Z [AZ6m...] scout: handoff to fixer
2026-12-22T22:15:02.000Z [AZ6m...] fixer: fixer_fix: started
```

## If it is killed

Run it again, or let the next scheduled run do it. Omega finds the job that was cut off, the team continues with the agent that was working, and that agent continues from its last saved step. Finished issues are never redone, and a night started with `--hours` keeps its original end time. The step that was cut off runs again, so each step first looks for work it has already done. For example, a pull request that GitHub had already merged is not merged twice.

## If something outside is down

This covers the network, SonarQube, GitHub, and a usage limit of `tirion`'s model plan. The job is parked, and what happens next depends on how you started:

- **With `--hours`,** the problem and the time of the next try are logged, and the job is tried again every 15 minutes from the step that failed. That goes on until the time is up, also when the outage is there from the start.
- **Without `--hours`,** the night stops, and the next run carries on from the same step.

A parked fix is finished before others are started. If SonarQube answers but doesn't analyse a pull request in time, that fix is rejected and may be tried again on another night. Such rejections don't count towards the three in a row.

Three things still end a night early, because waiting doesn't help: three fixes in a row that failed for another reason, a revert that needs you, and a wrong setup found at the start, such as a refused token or tests that already fail on main.

## Security

- Tokens are never passed to `tirion`, your tests or setup command. Git gets the GitHub token only when it fetches or pushes.
- The committed run files can quote output from your tests and `tirion`. Every value in `.env`, secret-looking environment variables and common token formats are masked as `[redacted]` first. A secret of your target repo with an unusual format could still get through if its tests print it, so look over the files before you push them. They also contain local folder paths.
- Paths from the command line, the config and saved state are normalised, with links followed, and must stay inside an allowed folder. A `--config` file must be in Chowkidar's own folder.
- Programs are started with a list of arguments and never through a shell. Text from outside loses its control characters before it is logged.
- The target repo's `pre-push` hook is skipped, because it would run changed code with that token in reach. Commit hooks still run.
- For a fix, `tirion` runs with workspace access, and any action that would need approval ends that run. For the report, it runs in an empty folder with every tool denied. It is sent the rejection reasons, which can quote your test output, with secrets masked in the same way.
- Your tests run model-written code as your Windows user, before anyone has reviewed it. Keep the allow-list narrow, and use tokens limited to this one repo and project.

## Develop

```powershell
npm.cmd run check       # types, lint (with Sonar's own rules) and tests
npm.cmd run coverage    # tests, plus coverage/lcov.info for SonarQube
```

The Verifier's rules are plain functions in `src/verifier/rules.ts`, tested in `tests/verifier-rules.test.ts`.

Omega comes only from the `@future-agi` packages. The `@omega` scope on npm belongs to someone else, and a test fails if anything from it is installed.

## License

MIT
