import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import type { Lang, Target } from '../types.js'

export interface RunResult {
  status: 'passed' | 'failed' | 'skipped' | 'missing' | 'error'
  detail: string
  command: string
}

export interface RunRequest {
  root: string
  lang: Lang
  file: string
  kind: Target['kind']
  /** Full unit name, or the names of every test in the file for a file target */
  names: string[]
  title: string
  timeoutMs: number
}

function nearest(root: string, file: string, marker: (dir: string) => boolean): string | null {
  let dir = dirname(join(root, file))
  for (;;) {
    if (marker(dir)) return dir
    if (dir === root || !dir.startsWith(root)) return null
    dir = dirname(dir)
  }
}

function exec(cmd: string[], cwd: string, timeoutMs: number) {
  const r = spawnSync(cmd[0] as string, cmd.slice(1), {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', PYTHONDONTWRITEBYTECODE: '1' },
  })
  const timedOut = r.error && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT'
  return {
    code: r.status,
    out: `${r.stdout ?? ''}`,
    err: `${r.stderr ?? ''}`,
    timedOut,
    spawnError: r.error && !timedOut ? r.error.message : null,
  }
}

const firstLine = (s: string, n = 140) => {
  const l =
    s
      .split('\n')
      .map((x) => x.trim())
      .find((x) => x && !/^(at |\^|~)/.test(x)) ?? ''
  return l.length > n ? `${l.slice(0, n - 1)}…` : l
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const titlePattern = (s: string) =>
  escapeRe(s).replace(/%[sdifjop#%]|\\\$\\\{\w+\\\}|\\\$\w+/g, '.*')

function binIn(root: string, from: string, name: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const p = join(dir, 'node_modules', '.bin', name)
    if (existsSync(p)) return p
    if (dir === root || dir === dirname(dir)) return null
  }
}

function jsRunner(root: string, pkgDir: string): 'vitest' | 'jest' | null {
  for (let dir = pkgDir; ; dir = dirname(dir)) {
    const p = join(dir, 'package.json')
    if (existsSync(p)) {
      const pkg = JSON.parse(readFileSync(p, 'utf8')) as Record<
        string,
        Record<string, string> | undefined
      >
      const deps = { ...pkg.dependencies, ...pkg.devDependencies }
      const test = pkg.scripts?.test ?? ''
      if (deps.vitest || /\bvitest\b/.test(test)) return 'vitest'
      if (deps.jest || /\bjest\b/.test(test)) return 'jest'
    }
    if (dir === root || dir === dirname(dir)) return null
  }
}

interface JestJson {
  testResults?: {
    status?: string
    message?: string
    assertionResults?: {
      ancestorTitles: string[]
      title: string
      status: string
      failureMessages?: string[]
    }[]
  }[]
}

function runJs(req: RunRequest): RunResult {
  const pkgDir = nearest(req.root, req.file, (d) => existsSync(join(d, 'package.json'))) ?? req.root
  const runner = jsRunner(req.root, pkgDir)
  if (!runner) return { status: 'error', detail: 'no vitest or jest in package.json', command: '' }
  const bin = binIn(req.root, pkgDir, runner)
  if (!bin)
    return {
      status: 'error',
      detail: `${runner} is not installed (run your package manager's install first)`,
      command: '',
    }
  const tmp = mkdtempSync(join(tmpdir(), 'nofudge-run-'))
  const outFile = join(tmp, 'out.json')
  const rel = relative(pkgDir, join(req.root, req.file)).split(sep).join('/')
  const filter = req.kind === 'file' ? [] : ['-t', titlePattern(req.title)]
  const cmd =
    runner === 'vitest'
      ? [bin, 'run', rel, '--reporter=json', `--outputFile=${outFile}`, ...filter]
      : [bin, rel, '--json', `--outputFile=${outFile}`, '--ci', '--watchAll=false', ...filter]
  const shown = [
    runner,
    ...cmd.slice(1).filter((a) => !a.startsWith('--outputFile') && !a.startsWith('--reporter')),
  ].join(' ')
  const r = exec(cmd, pkgDir, req.timeoutMs)
  try {
    if (r.timedOut)
      return { status: 'error', detail: `timed out after ${req.timeoutMs / 1000}s`, command: shown }
    if (!existsSync(outFile))
      return {
        status: 'error',
        detail: firstLine(r.err || r.out) || `${runner} exited with ${r.code}`,
        command: shown,
      }
    const json = JSON.parse(readFileSync(outFile, 'utf8')) as JestJson
    const results = (json.testResults ?? []).flatMap((t) => t.assertionResults ?? [])
    const suite = json.testResults?.[0]
    if (!results.length && suite?.status === 'failed')
      return { status: 'error', detail: firstLine(suite.message ?? ''), command: shown }
    const matchers = req.names.map(
      (n) => new RegExp(`^${titlePattern(n)}${req.kind === 'group' ? ' > ' : '$'}`),
    )
    const mine = results.filter((a) => {
      const full = [...a.ancestorTitles, a.title].join(' > ')
      return req.kind === 'file' || matchers.some((m) => m.test(full))
    })
    return summarize(
      mine.map((a) => ({ status: a.status, message: a.failureMessages?.[0] ?? '' })),
      shown,
    )
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

function summarize(items: { status: string; message: string }[], command: string): RunResult {
  if (!items.length)
    return { status: 'missing', detail: 'the runner did not report this test', command }
  const failed = items.find(
    (i) => i.status === 'failed' || i.status === 'fail' || i.status === 'error',
  )
  if (failed) return { status: 'failed', detail: firstLine(failed.message), command }
  if (items.every((i) => /skip|pending|todo|disabled|ignored/.test(i.status)))
    return { status: 'skipped', detail: 'skipped', command }
  return { status: 'passed', detail: '', command }
}

function python(root: string, dir: string): string[] {
  for (let d = dir; ; d = dirname(d)) {
    for (const v of ['.venv', 'venv']) {
      const p = join(d, v, 'bin', 'python')
      if (existsSync(p)) return [p]
    }
    if (existsSync(join(d, 'uv.lock'))) return ['uv', 'run', '--frozen', 'python']
    if (existsSync(join(d, 'poetry.lock'))) return ['poetry', 'run', 'python']
    if (d === root || d === dirname(d)) break
  }
  return [process.platform === 'win32' ? 'python' : 'python3']
}

function runPython(req: RunRequest): RunResult {
  const projectDir =
    nearest(req.root, req.file, (d) =>
      ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini', 'setup.py'].some((f) =>
        existsSync(join(d, f)),
      ),
    ) ?? req.root
  const rel = relative(projectDir, join(req.root, req.file)).split(sep).join('/')
  const tmp = mkdtempSync(join(tmpdir(), 'nofudge-run-'))
  const xml = join(tmp, 'junit.xml')
  const ids = req.kind === 'file' ? [rel] : req.names.map((n) => `${rel}::${n}`)
  const cmd = [
    ...python(req.root, projectDir),
    '-m',
    'pytest',
    ...ids,
    '-q',
    '-p',
    'no:cacheprovider',
    `--junitxml=${xml}`,
  ]
  const shown = `pytest ${ids.join(' ')}`
  const r = exec(cmd, projectDir, req.timeoutMs)
  try {
    if (r.timedOut)
      return { status: 'error', detail: `timed out after ${req.timeoutMs / 1000}s`, command: shown }
    if (r.spawnError) return { status: 'error', detail: r.spawnError, command: shown }
    if (r.code === 5)
      return { status: 'missing', detail: 'pytest collected nothing', command: shown }
    if (r.code !== 0 && r.code !== 1) {
      const msg = r.out.split('\n').find((l) => /^E\s+|Error/.test(l)) ?? r.err
      return {
        status: 'error',
        detail: firstLine(msg.replace(/^E\s+/, '')) || `pytest exited with ${r.code}`,
        command: shown,
      }
    }
    const junit = existsSync(xml) ? readFileSync(xml, 'utf8') : ''
    const cases = [...junit.matchAll(/<testcase\b[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g)].map(
      (m) => {
        const inner = m[2] ?? ''
        const fail = /<(failure|error)\b[^>]*message="([^"]*)"/.exec(inner)
        return {
          status: fail ? 'failed' : /<skipped\b/.test(inner) ? 'skipped' : 'passed',
          message: fail ? decode(fail[2] ?? '') : '',
        }
      },
    )
    if (!cases.length)
      return { status: r.code === 0 ? 'passed' : 'failed', detail: '', command: shown }
    return summarize(cases, shown)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

const decode = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#10;/g, '\n')
    .replace(/&amp;/g, '&')

function runGo(req: RunRequest): RunResult {
  const mod = nearest(req.root, req.file, (d) => existsSync(join(d, 'go.mod')))
  if (!mod) return { status: 'error', detail: 'no go.mod above this file', command: '' }
  const pkgDir = relative(mod, dirname(join(req.root, req.file)))
    .split(sep)
    .join('/')
  const pkg = pkgDir ? `./${pkgDir}` : '.'
  const pattern = `^(${req.names.map(escapeRe).join('|')})$`
  const cmd = ['go', 'test', '-count=1', '-json', '-run', pattern, pkg]
  const shown = `go test -run '${pattern}' ${pkg}`
  const r = exec(cmd, mod, req.timeoutMs)
  if (r.timedOut)
    return { status: 'error', detail: `timed out after ${req.timeoutMs / 1000}s`, command: shown }
  if (r.spawnError) return { status: 'error', detail: r.spawnError, command: shown }
  const state = new Map<string, { status: string; message: string }>()
  const output = new Map<string, string[]>()
  for (const l of r.out.split('\n')) {
    if (!l.startsWith('{')) continue
    try {
      const e = JSON.parse(l) as { Action: string; Test?: string; Output?: string }
      if (!e.Test || e.Test.includes('/')) continue
      if (e.Action === 'output') output.set(e.Test, [...(output.get(e.Test) ?? []), e.Output ?? ''])
      if (['pass', 'fail', 'skip'].includes(e.Action))
        state.set(e.Test, {
          status: e.Action === 'pass' ? 'passed' : e.Action === 'fail' ? 'failed' : 'skipped',
          message: '',
        })
    } catch {}
  }
  if (!state.size) {
    const build = [...r.out.split('\n'), ...r.err.split('\n')].map((l) => {
      try {
        return (JSON.parse(l) as { Output?: string }).Output ?? l
      } catch {
        return l
      }
    })
    const err = build.find((l) => /\.go:\d+:\d+:/.test(l))
    if (err)
      return { status: 'error', detail: `does not compile: ${firstLine(err)}`, command: shown }
    return { status: 'missing', detail: 'go test ran no matching test', command: shown }
  }
  for (const [name, s] of state) {
    if (s.status === 'failed') {
      const lines = (output.get(name) ?? [])
        .map((x) => x.trim())
        .filter((x) => x && !/^(=== RUN|--- FAIL|FAIL)/.test(x))
      s.message = lines[0] ?? ''
    }
  }
  return summarize([...state.values()], shown)
}

function rustModulePath(crate: string, file: string): { args: string[]; prefix: string } {
  const rel = relative(crate, file).split(sep).join('/')
  if (rel.startsWith('tests/')) {
    const stem = rel.slice(6).split('/')[0]?.replace(/\.rs$/, '') ?? ''
    return { args: ['--test', stem], prefix: '' }
  }
  const m = /^src\/(.+)\.rs$/.exec(rel)
  if (!m) return { args: [], prefix: '' }
  const parts = (m[1] as string).split('/')
  if (parts[0] === 'bin')
    return { args: ['--bin', (parts[1] ?? '').replace(/\.rs$/, '')], prefix: '' }
  if (parts.at(-1) === 'mod') parts.pop()
  if (parts.length === 1 && (parts[0] === 'lib' || parts[0] === 'main'))
    return { args: parts[0] === 'lib' ? ['--lib'] : ['--bins'], prefix: '' }
  return { args: ['--lib'], prefix: `${parts.join('::')}::` }
}

function runRust(req: RunRequest): RunResult {
  const crate = nearest(
    req.root,
    req.file,
    (d) =>
      existsSync(join(d, 'Cargo.toml')) &&
      /^\[package\]/m.test(readFileSync(join(d, 'Cargo.toml'), 'utf8')),
  )
  if (!crate)
    return {
      status: 'error',
      detail: 'no Cargo.toml with a [package] above this file',
      command: '',
    }
  const { args, prefix } = rustModulePath(crate, join(req.root, req.file))
  const filters =
    req.kind === 'file'
      ? prefix
        ? [prefix.replace(/::$/, '')]
        : []
      : req.names.map((n) => `${prefix}${n}`)
  const exact = req.kind === 'test' ? ['--exact'] : []
  const cmd = ['cargo', 'test', ...args, '--', ...filters, ...exact]
  const shown = `cargo test ${[...args, '--', ...filters, ...exact].join(' ')}`
  const r = exec(cmd, crate, req.timeoutMs)
  if (r.timedOut)
    return { status: 'error', detail: `timed out after ${req.timeoutMs / 1000}s`, command: shown }
  if (r.spawnError) return { status: 'error', detail: r.spawnError, command: shown }
  const items: { status: string; message: string }[] = []
  for (const m of r.out.matchAll(/^test (\S+) \.\.\. (ok|FAILED|ignored)/gm)) {
    const name = m[1] as string
    const matches =
      req.kind === 'file' ||
      filters.some((f) => (req.kind === 'test' ? name === f : name.startsWith(f)))
    if (!matches) continue
    const panic =
      new RegExp(`---- ${escapeRe(name)} stdout ----\\n([\\s\\S]*?)\\n\\n`).exec(r.out)?.[1] ?? ''
    const after = panic.split('\n')
    const at = after.findIndex((l) => /panicked at/.test(l))
    const message = (at >= 0 ? after.slice(at + 1, at + 4) : after)
      .map((l) => l.trim())
      .filter(Boolean)
      .join(' ')
    items.push({
      status: m[2] === 'ok' ? 'passed' : m[2] === 'FAILED' ? 'failed' : 'skipped',
      message,
    })
  }
  if (!items.length) {
    const err = r.err.split('\n').find((l) => /^error(\[E\d+\])?:/.test(l))
    if (err)
      return { status: 'error', detail: `does not compile: ${firstLine(err)}`, command: shown }
    if (/running \d+ tests?/.test(r.out) && !/^test /m.test(r.out) && r.code === 0) {
      return { status: 'missing', detail: 'cargo test ran no matching test', command: shown }
    }
  }
  return summarize(items, shown)
}

export function runTest(req: RunRequest): RunResult {
  switch (req.lang) {
    case 'js':
      return runJs(req)
    case 'python':
      return runPython(req)
    case 'go':
      return runGo(req)
    case 'rust':
      return runRust(req)
  }
}
