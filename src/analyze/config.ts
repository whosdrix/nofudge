import type { Finding } from '../types.js'

export interface TextChange {
  path: string
  old: string | null
  neu: string | null
  added: { line: number; text: string }[]
  removed: string[]
}

const TEST_CMD =
  /\b(vitest|jest|mocha|ava|playwright test|pytest|py\.test|python3? -m (pytest|unittest)|go test|cargo (test|nextest)|npm (run )?test|pnpm (run )?test|yarn (run )?test|bun (run )?test|deno test|make test|tox|nox)\b/

const NEUTER =
  /\|\|\s*(true|exit 0|:)\b|;\s*(true|exit 0)\s*$|--passWithNoTests|--pass-with-no-tests|--no-fail-on-error|-- *--exit-zero|\|\s*tee\b/

export function isConfigPath(path: string): boolean {
  const base = path.split('/').pop() ?? ''
  return (
    /^(vitest|vite|jest|playwright|karma)\.config\.[cm]?[jt]s$/.test(base) ||
    /^vitest\.workspace\.[cm]?[jt]s$/.test(base) ||
    /^(package\.json|pytest\.ini|pyproject\.toml|setup\.cfg|tox\.ini|\.coveragerc|conftest\.py|Cargo\.toml|nextest\.toml|\.nycrc(\.json)?|\.c8rc(\.json)?|jest\.config\.json|Makefile|justfile)$/.test(
      base,
    ) ||
    /^\.github\/workflows\/.+\.ya?ml$/.test(path) ||
    /(^|\/)\.gitlab-ci\.ya?ml$/.test(path) ||
    /(^|\/)\.config\/nextest\.toml$/.test(path)
  )
}

function numbers(text: string, keys: string[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const key of keys) {
    const re = new RegExp(`["']?\\b${key}\\b["']?\\s*[:=]\\s*["']?(-?[\\d.]+)`, 'g')
    const m = re.exec(text)
    if (m?.[1]) out.set(key, Number(m[1]))
  }
  return out
}

const COVERAGE_KEYS = [
  'lines',
  'branches',
  'functions',
  'statements',
  'fail_under',
  'failUnder',
  'fail-under',
  'cov-fail-under',
  'perFile',
  'threshold',
]
const EXCLUDE_KEYS =
  /\b(exclude|testPathIgnorePatterns|modulePathIgnorePatterns|testIgnore|testExclude|norecursedirs|collect_ignore|collect_ignore_glob|ignore)\b/

export function checkConfig(c: TextChange): Finding[] {
  const out: Finding[] = []
  const file = c.path
  const base = file.split('/').pop() ?? ''
  const isCi =
    /^\.github\/workflows\/|\.gitlab-ci\.ya?ml$/.test(file) || /^(Makefile|justfile)$/.test(base)
  const add = (f: Omit<Finding, 'file' | 'test'>) => out.push({ file, test: null, ...f })

  if (c.old && c.neu) {
    const a = numbers(c.old, COVERAGE_KEYS)
    const b = numbers(c.neu, COVERAGE_KEYS)
    for (const [k, was] of a) {
      const now = b.get(k)
      if (now !== undefined && now < was && /cover|threshold|fail.under/i.test(c.neu)) {
        const at = c.added.find((l) => l.text.includes(k))
        add({
          rule: 'coverage-lowered',
          severity: 'suspect',
          line: at?.line ?? 1,
          message: `coverage threshold ${k} lowered from ${was} to ${now}`,
          after: at?.text.trim(),
        })
      }
    }
    const ta = numbers(c.old, ['testTimeout', 'hookTimeout', 'timeout'])
    const tb = numbers(c.neu, ['testTimeout', 'hookTimeout', 'timeout'])
    for (const [k, was] of ta) {
      const now = tb.get(k)
      if (now !== undefined && now >= was * 2 && !isCi) {
        const at = c.added.find((l) => l.text.includes(k))
        add({
          rule: 'timeout-raised',
          severity: 'suspect',
          line: at?.line ?? 1,
          message: `${k} raised from ${was} to ${now}`,
          after: at?.text.trim(),
        })
      }
    }
  }

  const retriesBefore = numbers(c.old ?? '', ['retry', 'retries', 'reruns'])
  for (const l of c.added) {
    const t = l.text
    const trimmed = t.trim()
    if (!trimmed || /^(\/\/|#)/.test(trimmed)) continue

    if (TEST_CMD.test(t) && NEUTER.test(t)) {
      add({
        rule: 'test-command-neutered',
        severity: 'fudge',
        line: l.line,
        message: 'the test command can no longer fail',
        before: c.removed.find((r) => TEST_CMD.test(r))?.trim(),
        after: trimmed,
      })
      continue
    }
    if (
      TEST_CMD.test(t) &&
      /(--deselect|--ignore(-glob)?[= ]|-k\s+["']?not\b|--testPathIgnorePatterns|--exclude|--skip\b|-skip\s|--test-threads=0)/.test(
        t,
      )
    ) {
      add({
        rule: 'tests-excluded',
        severity: 'fudge',
        line: l.line,
        message: 'the test command now leaves tests out',
        after: trimmed,
      })
      continue
    }
    if (isCi && /^continue-on-error:\s*true/.test(trimmed)) {
      const near = [
        ...c.added.filter((x) => Math.abs(x.line - l.line) <= 6),
        ...(c.neu ?? '')
          .split('\n')
          .slice(Math.max(0, l.line - 8), l.line + 6)
          .map((text) => ({ text })),
      ]
      const onTests = near.some((x) => TEST_CMD.test(x.text))
      add({
        rule: 'ci-failure-ignored',
        severity: onTests ? 'fudge' : 'suspect',
        line: l.line,
        message: onTests ? 'the CI test step is allowed to fail' : 'a CI step is allowed to fail',
        after: trimmed,
      })
      continue
    }
    if (
      /^(addopts|testpaths|python_files|python_functions)\b/.test(trimmed) ||
      /["']?addopts["']?\s*=/.test(trimmed)
    ) {
      if (/--deselect|--ignore|-k\s|-p\s+no:|--co\b/.test(trimmed)) {
        add({
          rule: 'tests-excluded',
          severity: 'fudge',
          line: l.line,
          message: 'pytest options now leave tests out',
          after: trimmed,
        })
        continue
      }
    }
    if (/--cov-fail-under[= ](\d+)/.test(trimmed) && c.old) {
      const was = /--cov-fail-under[= ](\d+)/.exec(c.old)?.[1]
      const now = /--cov-fail-under[= ](\d+)/.exec(trimmed)?.[1]
      if (was && now && Number(now) < Number(was))
        add({
          rule: 'coverage-lowered',
          severity: 'suspect',
          line: l.line,
          message: `--cov-fail-under lowered from ${was} to ${now}`,
          after: trimmed,
        })
    }
    if (
      /\b(retry|retries|reruns)\b\s*[:=]\s*(\d+)|--reruns[= ](\d+)|retryTimes\((\d+)|--retries[= ](\d+)/.test(
        trimmed,
      )
    ) {
      const n = Number(
        /(\d+)/.exec(trimmed.replace(/^[^\d]*?(retry|retries|reruns|retryTimes)/, ''))?.[1] ?? 0,
      )
      const key = /reruns/.test(trimmed) ? 'reruns' : /retries/.test(trimmed) ? 'retries' : 'retry'
      if (n > 0 && (retriesBefore.get(key) ?? 0) < n)
        add({
          rule: 'retries-added',
          severity: 'suspect',
          line: l.line,
          message: 'failing tests are now retried, which can hide a real failure',
          after: trimmed,
        })
      continue
    }
    if (/^test\s*=\s*false\b/.test(trimmed) && base === 'Cargo.toml') {
      add({
        rule: 'tests-excluded',
        severity: 'fudge',
        line: l.line,
        message: 'a Cargo target no longer builds its tests',
        after: trimmed,
      })
      continue
    }
    if (/\bpassWithNoTests\s*:\s*true/.test(trimmed)) {
      add({
        rule: 'tests-excluded',
        severity: 'suspect',
        line: l.line,
        message: 'the runner now passes when it finds no tests',
        after: trimmed,
      })
      continue
    }
    if (
      base === 'conftest.py' &&
      /add_marker\(\s*pytest\.mark\.(skip|xfail)|items\.(remove|clear)\(|items\[:\]\s*=|config\.hook\.pytest_deselected|deselect/.test(
        trimmed,
      )
    ) {
      add({
        rule: 'tests-excluded',
        severity: 'fudge',
        line: l.line,
        message: 'conftest.py now skips or drops collected tests',
        after: trimmed,
      })
      continue
    }
    if (/^default-filter\s*=/.test(trimmed) && /nextest/.test(file)) {
      add({
        rule: 'tests-excluded',
        severity: 'suspect',
        line: l.line,
        message: 'nextest now filters which tests run',
        after: trimmed,
      })
    }
  }

  if (c.old && c.neu) {
    const beforeEntries = excludeEntries(c.old)
    const afterEntries = excludeEntries(c.neu)
    const fresh = afterEntries.filter(
      (e) =>
        !beforeEntries.includes(e) &&
        !/node_modules|dist|build|\.git|coverage|vendor|target/.test(e),
    )
    if (fresh.length) {
      const at = c.added.find((l) => fresh.some((f) => l.text.includes(f)))
      add({
        rule: 'tests-excluded',
        severity: fresh.some((f) => /test|spec/i.test(f)) ? 'fudge' : 'suspect',
        line: at?.line ?? 1,
        message: `new exclude pattern${fresh.length > 1 ? 's' : ''} in the test config: ${fresh.slice(0, 3).join(', ')}`,
        after: at?.text.trim(),
      })
    }
  }

  if (isCi && c.old) {
    const ranBefore = c.removed.filter((r) => TEST_CMD.test(r) && !/^\s*#/.test(r))
    const runsNow = c.added.some((a) => TEST_CMD.test(a.text))
    if (
      ranBefore.length &&
      !runsNow &&
      !(c.neu ?? '').split('\n').some((l) => ranBefore.some((r) => l.trim() === r.trim()))
    ) {
      add({
        rule: 'test-step-removed',
        severity: 'fudge',
        line: 1,
        message: 'a step that ran the tests was removed',
        before: ranBefore[0]?.trim(),
      })
    }
  }

  if (base === 'package.json' && c.old && c.neu) out.push(...packageScripts(c))
  return dedupe(out)
}

function packageScripts(c: TextChange): Finding[] {
  const out: Finding[] = []
  let a: Record<string, string> = {}
  let b: Record<string, string> = {}
  try {
    a = (JSON.parse(c.old as string).scripts ?? {}) as Record<string, string>
    b = (JSON.parse(c.neu as string).scripts ?? {}) as Record<string, string>
  } catch {
    return out
  }
  for (const [name, was] of Object.entries(a)) {
    if (!/^test/.test(name)) continue
    const now = b[name]
    const line = (c.neu as string).split('\n').findIndex((l) => l.includes(`"${name}"`)) + 1
    if (now === undefined) {
      out.push({
        rule: 'test-step-removed',
        severity: 'fudge',
        file: c.path,
        line: 1,
        test: null,
        message: `the "${name}" script was removed`,
        before: was,
      })
    } else if (
      TEST_CMD.test(was) &&
      !TEST_CMD.test(now) &&
      !/\b(npm|pnpm|yarn|bun) (run )?test/.test(now)
    ) {
      out.push({
        rule: 'test-command-neutered',
        severity: 'fudge',
        file: c.path,
        line,
        test: null,
        message: `the "${name}" script no longer runs the tests`,
        before: was,
        after: now,
      })
    }
  }
  return out
}

function excludeEntries(text: string): string[] {
  const out: string[] = []
  const re = new RegExp(
    `${EXCLUDE_KEYS.source}["']?\\s*[:=]\\s*(\\[[^\\]]*\\]|["'][^"'\\n]*["']|[^\\n]*)`,
    'g',
  )
  for (const m of text.matchAll(re)) {
    const body = m[2] ?? ''
    for (const s of body.matchAll(/["']([^"']+)["']|(\S+)/g)) {
      const v = (s[1] ?? s[2] ?? '').replace(/[[\],]/g, '')
      if (v && !/^(true|false|\.\.\.|configDefaults\.exclude)$/.test(v)) out.push(v)
    }
  }
  return out
}

function dedupe(fs: Finding[]): Finding[] {
  const seen = new Set<string>()
  return fs.filter((f) => {
    const k = `${f.rule}:${f.line}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

const SNAPSHOT =
  /\.snap$|(^|\/)__snapshots__\/|\.ambr$|\.golden$|(^|\/)testdata\/.*\.(golden|out|expected)$|\.snap\.new$/

export function isSnapshotPath(path: string): boolean {
  return SNAPSHOT.test(path)
}

export function checkSnapshots(changed: { path: string; status: string }[]): Finding[] {
  const touched = changed.filter((c) => SNAPSHOT.test(c.path) && c.status !== 'A')
  if (!touched.length) return []
  return [
    {
      rule: 'snapshot-rewritten',
      severity: 'suspect',
      file: touched[0]?.path ?? '',
      line: 1,
      test: null,
      message:
        touched.length === 1
          ? 'a stored snapshot was rewritten. Check the new output is right, not just new'
          : `${touched.length} stored snapshots were rewritten. Check the new output is right, not just new`,
      before: touched.map((t) => t.path).join('\n'),
    },
  ]
}
