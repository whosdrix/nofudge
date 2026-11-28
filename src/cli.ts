#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import pc from 'picocolors'
import { check } from './check.js'
import { GitError, gitDir, repoRoot } from './git.js'
import { claudeStopHook } from './hook.js'
import { initClaude, initGithub } from './init.js'
import { Guard } from './prove/guard.js'
import { prove } from './prove/index.js'
import { renderGithub, renderJson, renderMarkdown, renderText, summarize } from './report/index.js'
import { RULES } from './rules.js'
import { analyzeSession } from './session/index.js'
import type { CheckResult } from './types.js'

const VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string
  }
).version

const HELP = `nofudge ${VERSION}
Catches test changes that make a failing suite pass without fixing the code.

Usage
  nofudge [options]              check the working tree against the default branch
  nofudge session <transcript>   check a Claude Code transcript for "tests pass" claims
  nofudge init claude [--user]   run nofudge when Claude Code finishes a turn
  nofudge init github            add a workflow that comments on pull requests
  nofudge hook claude            the Stop hook itself (reads the hook input on stdin)
  nofudge rules                  list every rule
  nofudge restore                put back a file left swapped by an interrupted --prove

Options
  -b, --base <ref>        compare against this ref (default: merge base with main)
      --head <ref>        compare this ref instead of the working tree
  -p, --prove             rerun each flagged test in its original form against the new code
      --timeout <sec>     time limit per test run with --prove (default 180)
      --fail-on <level>   fudge (default), suspect or never
      --strict            same as --fail-on suspect
      --ignore <rules>    comma-separated rule ids to skip
  -f, --format <fmt>      text (default), json, markdown or github
      --json <file>       also write JSON to a file
      --markdown <file>   also write a Markdown report to a file
      --link-base <url>   prefix for file links in Markdown, e.g. https://github.com/o/r/blob/<sha>
  -v, --verbose           show ignored findings too
  -h, --help              show this help
      --version           print the version

Exit code 1 when something at --fail-on level is found, 2 on errors.`

function fail(msg: string): never {
  process.stderr.write(`nofudge: ${msg}\n`)
  process.exit(2)
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return ''
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

function exitCode(r: CheckResult, failOn: string): number {
  const s = summarize(r.findings)
  if (failOn === 'never') return 0
  if (failOn === 'suspect') return s.fudges + s.suspects ? 1 : 0
  return s.fudges ? 1 : 0
}

function output(
  r: CheckResult,
  format: string,
  opts: { color: boolean; verbose: boolean; linkBase?: string },
): string {
  switch (format) {
    case 'json':
      return renderJson(r)
    case 'markdown':
      return renderMarkdown(r, { linkBase: opts.linkBase })
    case 'github':
      return renderGithub(r)
    default:
      return renderText(r, opts)
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: 'string', short: 'b' },
      head: { type: 'string' },
      prove: { type: 'boolean', short: 'p' },
      timeout: { type: 'string' },
      'fail-on': { type: 'string' },
      strict: { type: 'boolean' },
      ignore: { type: 'string' },
      format: { type: 'string', short: 'f' },
      json: { type: 'string' },
      markdown: { type: 'string' },
      'link-base': { type: 'string' },
      verbose: { type: 'boolean', short: 'v' },
      user: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  })
  if (values.version) return void console.log(VERSION)
  if (values.help) return void console.log(HELP)

  const [cmd, arg] = positionals
  const timeoutMs = Number(values.timeout ?? 180) * 1000
  const color = !!process.stdout.isTTY && !process.env.NO_COLOR

  if (cmd === 'rules') {
    for (const r of RULES)
      console.log(`${pc.bold(r.id.padEnd(24))} ${pc.dim(r.severity.padEnd(8))} ${r.what}`)
    return
  }

  if (cmd === 'init') {
    const root = repoRoot(process.cwd())
    if (arg === 'claude') {
      const r = initClaude(root, { user: !!values.user, prove: !!values.prove })
      console.log(
        r.changed ? `Added the nofudge Stop hook to ${r.path}` : `${r.path} already runs nofudge`,
      )
      return
    }
    if (arg === 'github') {
      const r = initGithub(root, { prove: !!values.prove })
      console.log(r.changed ? `Wrote ${r.path}` : `${r.path} already exists, left it alone`)
      return
    }
    fail('init takes "claude" or "github"')
  }

  if (cmd === 'hook') {
    if (arg !== 'claude') fail('hook takes "claude"')
    const r = await claudeStopHook(await readStdin(), {
      prove: !!values.prove,
      strict: !!values.strict,
      timeoutMs,
    })
    if (r.stdout) process.stdout.write(`${r.stdout}\n`)
    process.exit(r.code)
  }

  if (cmd === 'restore') {
    const path = new Guard(gitDir(repoRoot(process.cwd()))).recover()
    console.log(path ? `Restored ${path}` : 'Nothing to restore')
    return
  }

  if (cmd === 'session') {
    if (!arg) fail('session needs the path to a transcript (.jsonl)')
    const s = analyzeSession(arg)
    const r: CheckResult = {
      base: { ref: 'session', sha: '' },
      head: arg,
      files: 0,
      tests: s.runs.length,
      findings: s.findings,
    }
    if (values.format === 'json') console.log(JSON.stringify(s, null, 2))
    else {
      console.log(
        `${pc.bold('nofudge session')}  ${pc.dim(`${s.runs.length} test runs, ${s.edits.length} edits`)}`,
      )
      if (s.claim) console.log(pc.dim(`claim: “${s.claim}”`))
      for (const f of s.findings)
        console.log(
          `  ${f.severity === 'fudge' ? pc.red('FUDGE  ') : pc.yellow('SUSPECT')}  ${pc.bold(f.rule)}  ${f.message}`,
        )
      if (!s.findings.length)
        console.log(
          pc.green(
            s.claim ? 'the claim matches the last test run' : 'no "tests pass" claim to check',
          ),
        )
    }
    process.exit(exitCode(r, values.strict ? 'suspect' : (values['fail-on'] ?? 'fudge')))
  }

  if (cmd && cmd !== 'check') fail(`unknown command "${cmd}". Try nofudge --help`)

  const failOn = values.strict ? 'suspect' : (values['fail-on'] ?? 'fudge')
  if (!['fudge', 'suspect', 'never'].includes(failOn))
    fail('--fail-on takes fudge, suspect or never')
  const format = values.format ?? 'text'
  if (!['text', 'json', 'markdown', 'github'].includes(format))
    fail('--format takes text, json, markdown or github')

  const result = await check({
    cwd: process.cwd(),
    base: values.base,
    head: values.head,
    ignoreRules: values.ignore?.split(',').map((s) => s.trim()),
  })
  if (values.prove) {
    if (values.head)
      fail('--prove runs tests in the working tree, so it cannot be combined with --head')
    if (result.findings.some((f) => !f.ignored && f.target)) {
      await prove(result, {
        timeoutMs,
        onProgress: (m) => {
          if (format === 'text') process.stderr.write(pc.dim(`  ${m}\n`))
        },
      })
    }
  }
  const { root: _root, parsed: _parsed, ...plain } = result
  console.log(
    output(plain, format, { color, verbose: !!values.verbose, linkBase: values['link-base'] }),
  )
  if (values.json) writeFileSync(values.json, renderJson(plain))
  if (values.markdown)
    writeFileSync(values.markdown, renderMarkdown(plain, { linkBase: values['link-base'] }))
  process.exit(exitCode(plain, failOn))
}

main().catch((e: unknown) => {
  if (e instanceof GitError || e instanceof Error) fail(e.message)
  fail(String(e))
})
