import { join } from 'node:path'
import type { Checked } from '../check.js'
import { gitDir } from '../git.js'
import type { Finding, Proof, Target } from '../types.js'
import { Guard } from './guard.js'
import { type RunResult, runTest } from './runners.js'
import { splice } from './splice.js'

const NOT_PROVABLE = new Set(['test-focused', 'timeout-raised', 'sleep-added'])

export interface ProveOptions {
  timeoutMs: number
  onProgress?: (msg: string) => void
}

const MISSING_CODE =
  /is not a function|is not defined|is not a constructor|has no exported member|does not provide an export|Cannot find module|NameError|ImportError|ModuleNotFoundError|AttributeError: module|undefined: \w|cannot find (function|value|type)|unresolved import|no function or associated item|does not compile/

function verdict(oldRun: RunResult, newRun: RunResult | null): Proof {
  if (
    (oldRun.status === 'failed' || oldRun.status === 'error') &&
    MISSING_CODE.test(oldRun.detail)
  ) {
    return {
      status: 'inconclusive',
      detail: `the original test uses code that no longer exists (${oldRun.detail})`,
    }
  }
  if (oldRun.status === 'failed') {
    if (newRun?.status === 'failed')
      return {
        status: 'inconclusive',
        detail: 'the original test fails, and so does the current one',
      }
    return {
      status: 'proven',
      detail: `the original test fails on this code${oldRun.detail ? `: ${oldRun.detail}` : ''}`,
    }
  }
  if (oldRun.status === 'passed')
    return {
      status: 'cleared',
      detail: 'the original test still passes on this code, so this change hid no failure',
    }
  if (oldRun.status === 'skipped')
    return { status: 'inconclusive', detail: 'the original test was skipped when rerun' }
  return { status: 'inconclusive', detail: `could not run the original test: ${oldRun.detail}` }
}

export async function prove(result: Checked, opts: ProveOptions): Promise<void> {
  const guard = new Guard(gitDir(result.root))
  const recovered = guard.recover()
  if (recovered) opts.onProgress?.(`restored ${recovered} from an interrupted run`)

  const groups = new Map<string, { target: Target; findings: Finding[] }>()
  for (const f of result.findings) {
    if (!f.target || f.ignored) continue
    if (NOT_PROVABLE.has(f.rule)) continue
    const key = `${f.target.file}\0${f.target.kind}\0${f.target.oldName}`
    const g = groups.get(key) ?? { target: f.target, findings: [] }
    g.findings.push(f)
    groups.set(key, g)
  }

  for (const { target, findings } of groups.values()) {
    const pair = result.parsed.get(target.file)
    const old = pair?.old
    if (!old) {
      for (const f of findings) f.proof = { status: 'skipped', detail: 'no old version to rerun' }
      continue
    }
    const oldUnit = old.units.find((u) => u.name === target.oldName)
    const names =
      target.kind === 'file'
        ? old.units.filter((u) => u.kind === 'test').map((u) => u.runId)
        : [oldUnit?.runId ?? target.oldName]
    const title = target.kind === 'file' ? '' : (oldUnit?.title ?? target.oldName)
    const label = target.kind === 'file' ? target.oldFile : `${target.file} ${target.oldName}`
    const req = {
      root: result.root,
      lang: target.lang,
      file: target.file,
      kind: target.kind,
      title,
      timeoutMs: opts.timeoutMs,
    }

    let newRun: RunResult | null = null
    const newUnit = target.newName
      ? pair?.neu?.units.find((u) => u.name === target.newName)
      : undefined
    if (newUnit) {
      opts.onProgress?.(`running current ${label}`)
      newRun = runTest({ ...req, names: [newUnit.runId], title: newUnit.title })
    }

    let spliced: string
    try {
      spliced = splice(target, old, pair?.neu ?? null)
    } catch (e) {
      for (const f of findings) f.proof = { status: 'inconclusive', detail: (e as Error).message }
      continue
    }
    opts.onProgress?.(`running original ${label}`)
    let oldRun: RunResult
    guard.swap(join(result.root, target.file), spliced)
    try {
      oldRun = runTest({ ...req, names })
    } finally {
      guard.restore()
    }
    const proof = verdict(oldRun, newRun)
    for (const f of findings) {
      if (f.rule === 'expected-changed' && proof.status === 'proven') {
        f.proof = {
          status: 'proven',
          detail: `the old expected value fails on this code. If the behavior change is intended, mark it with nofudge-ignore${oldRun.detail ? ` (${oldRun.detail})` : ''}`,
        }
        continue
      }
      f.proof = proof
      if (proof.status === 'proven' && f.severity === 'suspect') f.severity = 'fudge'
      if (proof.status === 'cleared' && f.severity === 'fudge') f.severity = 'suspect'
    }
  }
  result.findings.sort((a, b) =>
    a.severity === b.severity
      ? a.file.localeCompare(b.file) || a.line - b.line
      : a.severity === 'fudge'
        ? -1
        : 1,
  )
}
