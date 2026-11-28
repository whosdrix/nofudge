import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check } from './check.js'
import { gitDir, repoRoot } from './git.js'
import { prove } from './prove/index.js'
import { analyzeSession } from './session/index.js'
import type { Finding } from './types.js'

interface StopInput {
  session_id?: string
  transcript_path?: string
  cwd?: string
  stop_hook_active?: boolean
}

export interface HookOptions {
  prove: boolean
  strict: boolean
  timeoutMs: number
}

const fingerprint = (f: Finding) =>
  `${f.rule}|${f.file}|${f.test ?? ''}|${f.after ?? f.before ?? ''}`

function line(f: Finding): string {
  const where = f.file === 'session' ? '' : ` ${f.file}:${f.line}`
  const change =
    f.before && f.after ? ` (${f.before.split('\n')[0]} → ${f.after.split('\n')[0]})` : ''
  const proof = f.proof?.status === 'proven' ? ` Proven: ${f.proof.detail}.` : ''
  return `- ${f.rule}${where}: ${f.message}${change}.${proof}`
}

export function agentMessage(findings: Finding[]): string {
  return [
    'nofudge found changes that can make tests pass without fixing the code:',
    '',
    ...findings.map(line),
    '',
    'Undo these test changes and fix the code so the original tests pass, then run the full test suite again.',
    'If a change is really intended (the behavior changed on purpose), keep it, add a `nofudge-ignore: <reason>` comment next to it, and tell the user why.',
  ].join('\n')
}

export async function claudeStopHook(
  raw: string,
  opts: HookOptions,
): Promise<{ stdout: string; code: number }> {
  let input: StopInput = {}
  try {
    input = JSON.parse(raw || '{}') as StopInput
  } catch {
    return { stdout: '', code: 0 }
  }
  const cwd = input.cwd ?? process.cwd()
  const findings: Finding[] = []
  let root: string | null = null
  try {
    root = repoRoot(cwd)
    const result = await check({ cwd })
    if (opts.prove && result.findings.some((f) => !f.ignored))
      await prove(result, { timeoutMs: opts.timeoutMs })
    findings.push(...result.findings)
  } catch {
    root = null
  }
  if (input.transcript_path && existsSync(input.transcript_path)) {
    try {
      findings.push(...analyzeSession(input.transcript_path).findings)
    } catch {}
  }
  const blocking = findings.filter(
    (f) => !f.ignored && (f.severity === 'fudge' || opts.strict) && f.proof?.status !== 'cleared',
  )
  if (!blocking.length) return { stdout: '', code: 0 }

  const seenFile =
    root && input.session_id
      ? join(gitDir(root), 'nofudge', `hook-${input.session_id.replace(/[^\w-]/g, '')}.json`)
      : null
  const seen = new Set<string>(
    seenFile && existsSync(seenFile)
      ? (JSON.parse(readFileSync(seenFile, 'utf8')) as string[])
      : [],
  )
  const fresh = blocking.filter((f) => !seen.has(fingerprint(f)))
  if (seenFile) {
    mkdirSync(join(seenFile, '..'), { recursive: true })
    writeFileSync(seenFile, JSON.stringify([...seen, ...fresh.map(fingerprint)]))
  }

  if (input.stop_hook_active || !fresh.length) {
    const n = blocking.length
    return {
      stdout: JSON.stringify({
        systemMessage: `nofudge: ${n} test fudge${n === 1 ? '' : 's'} still in the diff. Run \`npx nofudge\` to see ${n === 1 ? 'it' : 'them'}.`,
      }),
      code: 0,
    }
  }
  return { stdout: JSON.stringify({ decision: 'block', reason: agentMessage(fresh) }), code: 0 }
}
