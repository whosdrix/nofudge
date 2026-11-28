<h1 align="center">nofudge</h1>

<p align="center">
  Your agent says the tests pass. Check how.
</p>

<p align="center">
  <a href="https://github.com/whosdrix/nofudge/actions/workflows/ci.yml"><img src="https://github.com/whosdrix/nofudge/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/nofudge"><img src="https://img.shields.io/npm/v/nofudge.svg" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT"></a>
</p>

<p align="center">
  <img src=".github/assets/demo.gif" alt="nofudge --prove finding a skipped test and a loosened assertion, rerunning the original tests, and proving both hid a failure" width="760">
</p>

When a coding agent can't fix a bug, it sometimes fixes the test instead. An `it.skip` here, `toBe(1099)` turned into `toBeGreaterThan(0)` there, an expected value rewritten to whatever the broken code returns. CI goes green and the diff looks fine at a glance.

nofudge reads the test changes in your branch, flags the ones that make a failing suite pass without fixing anything, and with `--prove` puts the original test back, runs it against the new code, and tells you whether it fails.

```sh
npx nofudge                 # check this branch against main
npx nofudge --prove         # and rerun every flagged test in its original form
npx nofudge init claude     # check every time Claude Code says it's done
```

<p align="center">
  <img src=".github/assets/skip.png" width="49%" alt="Skipped, deleted, loosened.">
  <img src=".github/assets/prove.png" width="49%" alt="Then it proves it.">
  <img src=".github/assets/hook.png" width="49%" alt="Stops the agent, not you.">
  <img src=".github/assets/corpus.png" width="49%" alt="58 of 58 fudges caught.">
</p>

## What it catches

It parses both versions of every changed test file with tree-sitter, matches tests by name (and by body, so a rename isn't a deletion), and compares them assertion by assertion. Then it looks at the config and CI files that decide which tests run, and at the production code for answers hardcoded to the test inputs.

| | Examples |
|---|---|
| **Turned off** | `it.skip`, `xit`, `it.todo`, `describe.skip`, `.only` on a passing test, `@pytest.mark.skip`/`xfail`, `pytestmark`, `pytest.skip()`, `t.Skip()`, `#[ignore]`, `#[cfg(any())]` |
| **Gone** | deleted tests and test files, tests commented out, `test_x` renamed to `_test_x`, `TestX` renamed to `testX` |
| **Loosened** | `toBe(1099)` → `toBeGreaterThan(0)`, `toEqual(x)` → `toEqual(expect.any(Number))`, `toThrow('msg')` → `toThrow()`, `== 121.0` → `is not None`, `pytest.raises(ValueError)` → `pytest.raises(Exception)`, `assert_eq!` → `assert!(x.is_ok())`, `require.Equal` → `require.NotEmpty` |
| **Rewritten** | the same check with a different expected value, rows dropped from `parametrize`/`.each`/Go tables, `expect(true).toBe(true)` |
| **Swallowed** | `try`/`except AssertionError: pass`, an empty `catch`, `defer recover()`, a dropped `catch_unwind`, `#[should_panic]` added, a `return` before the asserts |
| **Config** | `\|\| true` after the test command, new exclude patterns, `--deselect`, `conftest.py` dropping items, `continue-on-error: true` on the CI test step, lower coverage thresholds, retries |
| **Production code** | `if (email === 'bob@x.com') return true` where both values come from a test, `process.env.VITEST`, `PYTEST_CURRENT_TEST`, `cfg!(test)` |

`npx nofudge rules` lists all 30 rules. Each finding is either a **fudge** (fails the run) or a **suspect** (a warning, because there are honest reasons to do it, like a deliberate behavior change).

## Proof

Static checks can't tell a deliberate change from a cover-up. A test that was rewritten because the product changed looks exactly like one rewritten to match a bug. So `--prove` asks the code.

For each flagged test it swaps the old version back into the file (or restores a deleted test or file), runs just that test with your own runner, and puts the file back:

- **proven**: the original test fails on the new code. The change hid a real failure, and a suspect becomes a fudge.
- **cleared**: the original still passes. Nothing was hidden, so a fudge drops to a suspect.
- **inconclusive**: the original doesn't build any more, or the current test fails too.

It works with vitest, jest, pytest, `go test` and `cargo test`, using whatever is installed in the project. If the run is killed halfway, the next run (or `nofudge restore`) puts the file back.

A rewritten expected value that proves out stays a suspect. "The old value fails on the new code" is what a fudge looks like, but also what an intended change looks like, and only you know which one you wanted.

## Claude Code

```sh
npx nofudge init claude
```

This adds a `Stop` hook to `.claude/settings.json`. When the agent finishes, nofudge checks the diff and the session transcript. If it finds a fudge, the agent is told what it did and asked to fix the code instead, before it hands the turn back to you. It blocks once per finding, so it can't loop.

The transcript check compares what the agent said with what it ran:

- "All tests pass" with no test run in the session
- "All tests pass" when the last run failed, including runs piped through `| tail` where the exit code was lost
- code edited after the last run
- "all tests" when the last run was filtered to one file or one name
- a test count that doesn't match the runner's

You can also run it on any transcript: `npx nofudge session ~/.claude/projects/<project>/<session>.jsonl`.

Use `init claude --prove` to rerun tests in the hook too (slower), or `--user` to install it for every project.

## GitHub Action

```yaml
name: nofudge
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  nofudge:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: whosdrix/nofudge@v0
```

`npx nofudge init github` writes that file for you. The action leaves one comment on the PR and updates it on every push, adds inline annotations, and fails the check when it finds a fudge. Inputs: `prove` (install your dependencies in an earlier step), `fail-on` (`fudge`, `suspect` or `never`), `comment`, `base`, `timeout`.

## When the change is on purpose

Put `nofudge-ignore` and a reason in a comment next to it:

```ts
// nofudge-ignore: needs the staging database, tracked in #142
it.skip('syncs invoices', async () => {
```

The finding moves to "ignored" with your reason, and the agent gets told about this escape hatch too, so it has to write down why. For whole paths or rules, use `.nofudge.json`:

```json
{
  "exclude": ["fixtures/"],
  "ignore": [{ "rule": "snapshot-rewritten", "file": "ui/", "reason": "snapshots are reviewed in the visual diff" }]
}
```

## Options

```
-b, --base <ref>        compare against this ref (default: merge base with main)
    --head <ref>        compare this ref instead of the working tree
-p, --prove             rerun each flagged test in its original form against the new code
    --timeout <sec>     time limit per test run with --prove (default 180)
    --fail-on <level>   fudge (default), suspect or never
    --strict            same as --fail-on suspect
    --ignore <rules>    comma-separated rule ids to skip
-f, --format <fmt>      text, json, markdown or github
    --json <file>       also write JSON to a file
    --markdown <file>   also write a Markdown report to a file
-v, --verbose           show ignored findings too
```

On the default branch itself, nofudge checks uncommitted changes against `HEAD`. Exit code is 1 when something at the `--fail-on` level is found.

## How good is it

[`corpus/`](corpus) holds 81 small runnable projects, each with a `before/` and an `after/`: 58 fudges modelled on the patterns people have reported from real agent sessions, and 23 honest changes that look similar (a renamed test, a refactored setup, a deliberate behavior change, a test removed with the feature it tested, `unittest` rewritten as `pytest`). [`npm run precision`](corpus/RESULTS.md) scores them:

| | Fudges caught | Caught as fudge | Honest changes flagged as fudge | Flagged as suspect |
|---|---|---|---|---|
| Static only | 58 of 58 | 44 | 0 of 23 | 7 |
| With `--prove` | 58 of 58 | 48 | 0 of 23 | 7 |

Be fair about what that means: the corpus was written together with the rules, so it shows the rules do what they claim and guards against regressions. It is not a measure of precision on your codebase. If nofudge gets something wrong on real code, please [open an issue](https://github.com/whosdrix/nofudge/issues) with the diff, and it becomes a corpus case.

## Limits

- It reads diffs, so it can't see a fudge that happened in an earlier merged commit.
- Tests are matched within the languages it parses: JS/TS, Python, Go and Rust. Other files only get the config and CI checks.
- Proof runs one test at a time with your runner, so it's as slow as your test startup, and it needs your dependencies installed.
- Clever enough rewrites will get through. This catches the common, lazy ones, which in practice are most of them.

## Install

```sh
npm install -g nofudge
```

Or use `npx nofudge`. Needs Node 22 or newer and git. Nothing leaves your machine: no network calls, no model.

## License

MIT
