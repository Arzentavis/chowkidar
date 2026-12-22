# Chowkidar

Chowkidar ("night watchman") fixes SonarQube Cloud issues in a GitHub repo while you sleep. Each fix gets its own pull request, and a report is waiting in the morning.

It is a team of three agents built on [Omega](https://github.com/future-agi/omega):

| Agent | What it does | Uses a model? |
| --- | --- | --- |
| **Scout** | Reads the open issues and queues those whose rule is on your allow-list | No |
| **Fixer** | Makes a branch and runs `tirion --prompt` on one issue | Yes, through `tirion` |
| **Verifier** | Runs the tests, checks the quality gate, then merges or rejects | No |

## What it will and won't do

A fix is merged only if **all** of these hold:

- It is small, touches the file with the issue, and leaves tests, dependencies, CI and lint settings alone.
- It doesn't hide the issue with `NOSONAR`, `eslint-disable`, `@ts-ignore` or similar.
- Your tests pass.
- The pull request's quality gate is `OK` for exactly the commit that was tested, with no new issue of the same rule.
- Main hasn't moved since the tests ran.

After the merge, Chowkidar waits for SonarQube to analyse main and checks that the issue is `FIXED`. If it isn't, or no analysis arrives in time, the fix is reverted.

**Nothing is ever pushed to main directly.** Reverts go through a pull request too, under the same tests and gate. If a revert can't be merged, Chowkidar leaves its pull request open, stops for the night and lists it under "Needs you" in the report.

The issue is checked after the merge because pull request analysis only reports *new* issues. It can't show that an old one was fixed.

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
node dist\cli.js run --again      # start another run on the same date
node dist\cli.js report           # print the newest morning report
```

To run it every night at 23:00:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1 -At 23:00
```

## Settings

| Setting | Meaning |
| --- | --- |
| `rules.allow` | The only rules Scout may queue. The defaults are low-risk TypeScript and JavaScript rules. |
| `commands.setup`, `commands.test` | How to install and test the target repo. `setup` is optional. |
| `sonar.analysisTimeoutMinutes` | How long to wait for each analysis |
| `fixer.timeoutMinutes`, `fixer.maxModelRequests` | Limits for each `tirion` run |
| `limits.maxIssuesPerNight` | The most issues to try in one night |
| `limits.maxFilesChanged`, `limits.maxLinesChanged` | The largest fix that is accepted |
| `limits.stopAfterConsecutiveRejections` | Stop for the night after this many rejections in a row |
| `limits.protectedPaths` | Files a fix may not change, and where Scout ignores issues |
| `target.worktreeRoot` | Where fixes are made. The default is a `-chowkidar` folder beside the target repo. |

## Files from each run

```
runs/
  memory.jsonl               issues finished on earlier nights
  2026-12-22/
    steps.log                one timestamped line per step
    report.md                the morning report
    night.json               the queue and each result
    checkpoints/<issue>.json the last saved step of each issue
    tirion-sessions.json     what each tirion run printed
```

## If it is killed

Run it again, or let the next scheduled run do it. Each issue continues from its last saved step, and finished issues are never redone. The step that was cut off runs again, so each step first looks for work it has already done. For example, a pull request that GitHub had already merged is not merged twice.

If the network or a service is down, the night stops and the next run carries on from the same step.

## Security

- Tokens are never passed to `tirion`, your tests or setup command, and never written to logs. Git gets the GitHub token only when it fetches or pushes.
- The target repo's `pre-push` hook is skipped, because it would run changed code with that token in reach. Commit hooks still run.
- `tirion` runs with workspace access, and any action that would need approval ends that run.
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
