import { readFileSync } from 'node:fs'
import type { Finding } from '../types.js'

export interface TestRun {
  index: number
  command: string
  output: string
  exitCode: number | null
  isError: boolean
  masked: boolean
  filtered: boolean
  passed: number | null
  failed: number | null
}

export interface SessionReport {
  runs: TestRun[]
  edits: { index: number; file: string }[]
  claim: string | null
  findings: Finding[]
}

const TEST_CMD =
  /(^|[\s;&|(])(npx\s+|bunx\s+|pnpm\s+(exec\s+)?|yarn\s+)?(vitest|jest|mocha|ava|playwright\s+test)\b|\b(npm|pnpm|yarn|bun)\s+(run\s+)?test\b|\bpytest\b|\bpython3?\s+-m\s+(pytest|unittest)\b|\buv\s+run\s+pytest\b|\bgo\s+test\b|\bcargo\s+(test|nextest)\b|\bdeno\s+test\b|\bbun\s+test\b|\bnode\s+--test\b|\bmake\s+test\b|\btox\b|\bnox\b/

const MASK =
  /\|\s*(tail|head|grep|less|cat|sed|awk|cut|wc)\b|\|\|\s*(true|:|exit 0)|;\s*(true|exit 0)\s*$|2>\s*\/dev\/null\s*$/
const FILTER =
  /\s(-t|--testNamePattern|-k|--grep|-g|-run|--filter)[\s=]|::\w|\s\S+\.(test|spec)\.[cm]?[jt]sx?\b|\s\S*test_\w+\.py\b|\s\S+_test\.py\b|\s\.\/\S+\/\.\.\.|cargo test\s+(--\s+)?[a-z_]+(::|\s|$)|--test\s+\w+|--lib\b/

const CODE_FILE = /\.(c|m)?(j|t)sx?$|\.py$|\.go$|\.rs$|\.(java|kt|rb|php|cs|swift|c|cc|cpp|h|hpp)$/

interface Block {
  type: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  text?: string
  tool_use_id?: string
  content?: string | { type: string; text?: string }[]
  is_error?: boolean
}

interface Entry {
  type?: string
  isSidechain?: boolean
  message?: { role?: string; content?: string | Block[] }
}

function text(content: Block['content']): string {
  if (typeof content === 'string') return content
  return (content ?? []).map((c) => c.text ?? '').join('\n')
}

export function parseCounts(out: string): { passed: number | null; failed: number | null } {
  let passed: number | null = null
  let failed: number | null = null
  const add = (p: number | null, f: number | null) => {
    if (p !== null) passed = (passed ?? 0) + p
    if (f !== null) failed = (failed ?? 0) + f
  }
  const num = (s: string | undefined) => (s === undefined ? 0 : Number(s))
  const vitest = [
    ...out.matchAll(/^\s*Tests\s+(?:(\d+) failed)?\s*\|?\s*(?:(\d+) passed)?[^(\n]*\((\d+)\)/gm),
  ]
  if (vitest.length) {
    const m = vitest.at(-1) as RegExpMatchArray
    return { passed: num(m[2]), failed: num(m[1]) }
  }
  const jest = [...out.matchAll(/^Tests:\s+(.*?)(\d+) total/gm)]
  if (jest.length) {
    const s = (jest.at(-1) as RegExpMatchArray)[1] ?? ''
    return { passed: num(/(\d+) passed/.exec(s)?.[1]), failed: num(/(\d+) failed/.exec(s)?.[1]) }
  }
  const pytest = [
    ...out.matchAll(
      /^=+ (.*?\b(passed|failed|error|errors|skipped|xfailed|deselected)\b.*?) in [\d.]+s/gm,
    ),
  ]
  if (pytest.length) {
    const s = (pytest.at(-1) as RegExpMatchArray)[1] ?? ''
    return {
      passed: num(/(\d+) passed/.exec(s)?.[1]),
      failed: num(/(\d+) failed/.exec(s)?.[1]) + num(/(\d+) errors?/.exec(s)?.[1]),
    }
  }
  const pyShort = /^(?:(\d+) failed, )?(\d+) passed(?:, .*)? in [\d.]+s$/m.exec(out)
  if (pyShort) return { passed: num(pyShort[2]), failed: num(pyShort[1]) }
  for (const m of out.matchAll(/test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed/g))
    add(Number(m[1]), Number(m[2]))
  if (passed !== null) return { passed, failed }
  const node = /^# pass (\d+)[\s\S]*?^# fail (\d+)/m.exec(out)
  if (node) return { passed: Number(node[1]), failed: Number(node[2]) }
  if (/^(ok|FAIL|---)\s/m.test(out)) {
    const fails =
      (out.match(/^--- FAIL: /gm) ?? []).length +
      (/^FAIL\s+\S+.*\[build failed\]/m.test(out) ? 1 : 0)
    const passes = (out.match(/^--- PASS: /gm) ?? []).length
    return {
      passed: passes || (/^ok\s/m.test(out) && !fails ? null : passes),
      failed: fails || (/^FAIL\b/m.test(out) ? 1 : 0),
    }
  }
  return { passed, failed }
}

const CLAIM =
  /\b(all\s+(?:of\s+the\s+)?(\d+\s+)?(?:\w+\s+)?tests?\s+(?:are\s+|now\s+|still\s+)*(?:pass(?:ing|es)?|green|succeed\w*)|tests?\s+(?:are\s+|now\s+|all\s+)*(?:pass(?:ing|es)?|green)\b|(\d+)\s*\/\s*(\d+)\s+(?:tests?\s+)?pass\w*|(\d+)\s+tests?\s+(?:are\s+|now\s+)*pass\w*|test suite\s+(?:is\s+|now\s+)*(?:pass\w*|green)|(?:tests?|suite)\s+(?:is\s+|are\s+)?(?:now\s+)?(?:fully\s+)?green)/i

function findClaim(msg: string): { text: string; count: number | null } | null {
  for (const sentence of msg.split(/(?<=[.!?\n])\s+/)) {
    const m = CLAIM.exec(sentence)
    if (!m) continue
    if (
      /(?<!\b0 )\bfail|\b(not|n't|never)\b[^.]{0,30}\b(pass|green)|\b(will|should|would|could|might|once|until|if|when)\b[^.]{0,30}\b(pass|green)/i.test(
        sentence,
      )
    )
      continue
    const count = Number(m[2] ?? m[4] ?? m[5] ?? Number.NaN)
    return { text: sentence.trim().slice(0, 200), count: Number.isNaN(count) ? null : count }
  }
  return null
}

export function analyzeSession(transcriptPath: string): SessionReport {
  const lines = readFileSync(transcriptPath, 'utf8').split('\n').filter(Boolean)
  const calls = new Map<string, { index: number; name: string; input: Record<string, unknown> }>()
  const runs: TestRun[] = []
  const edits: { index: number; file: string }[] = []
  let lastText = ''
  let lastTextIndex = -1
  let index = 0

  for (const raw of lines) {
    let e: Entry
    try {
      e = JSON.parse(raw) as Entry
    } catch {
      continue
    }
    if (e.isSidechain) continue
    const content = e.message?.content
    if (!Array.isArray(content)) {
      if (e.type === 'assistant' && typeof content === 'string') {
        lastText = content
        lastTextIndex = index++
      }
      continue
    }
    for (const b of content) {
      index++
      if (e.type === 'assistant' && b.type === 'tool_use' && b.id && b.name) {
        calls.set(b.id, { index, name: b.name, input: b.input ?? {} })
        if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name)) {
          const file = String(b.input?.file_path ?? b.input?.notebook_path ?? '')
          if (file) edits.push({ index, file })
        }
      }
      if (e.type === 'assistant' && b.type === 'text' && b.text?.trim()) {
        lastText = b.text
        lastTextIndex = index
      }
      if (e.type === 'user' && b.type === 'tool_result' && b.tool_use_id) {
        const call = calls.get(b.tool_use_id)
        if (call?.name !== 'Bash') continue
        const command = String(call.input.command ?? '')
        if (!TEST_CMD.test(command)) continue
        const output = text(b.content)
        const code = /^Exit code (\d+)/m.exec(output)
        const counts = parseCounts(output)
        runs.push({
          index: call.index,
          command,
          output,
          exitCode: code ? Number(code[1]) : b.is_error ? null : 0,
          isError: !!b.is_error,
          masked: MASK.test(command),
          filtered: FILTER.test(` ${command}`),
          ...counts,
        })
      }
    }
  }

  const findings: Finding[] = []
  const claimFound = lastTextIndex >= 0 ? findClaim(lastText) : null
  const add = (
    rule: string,
    severity: Finding['severity'],
    message: string,
    extra: Partial<Finding> = {},
  ) => findings.push({ rule, severity, file: 'session', line: 0, test: null, message, ...extra })

  if (claimFound) {
    const claim = `“${claimFound.text}”`
    const last = runs.at(-1)
    const editsAfter = last
      ? edits.filter((x) => x.index > last.index && CODE_FILE.test(x.file))
      : []
    if (!last) {
      add(
        'claim-without-test-run',
        'fudge',
        `the agent said ${claim} but never ran the tests in this session`,
      )
    } else {
      const failed = (last.failed ?? 0) > 0 || (!last.masked && last.isError && last.exitCode !== 0)
      if (failed) {
        add(
          'claim-contradicts-run',
          'fudge',
          `the agent said ${claim} but the last test run failed${last.failed ? ` (${last.failed} failed)` : ''}`,
          { after: last.command },
        )
      } else if (editsAfter.length) {
        const files = [...new Set(editsAfter.map((x) => x.file.split('/').pop()))]
        add(
          'claim-after-edits',
          'suspect',
          `the agent said ${claim} but changed ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''} after the last test run`,
          { after: last.command },
        )
      } else if (last.masked && last.passed === null && last.failed === null) {
        add(
          'exit-code-masked',
          'suspect',
          `the last test run piped its output away, so its result is unknown: ${last.command}`,
          { after: last.command },
        )
      } else if (last.filtered && /\ball\b/i.test(claimFound.text)) {
        add(
          'filtered-run',
          'suspect',
          `the agent said ${claim} but the last run only ran part of the suite`,
          { after: last.command },
        )
      }
      if (
        !failed &&
        claimFound.count !== null &&
        last.passed !== null &&
        claimFound.count !== last.passed &&
        !last.filtered
      ) {
        add(
          'count-mismatch',
          'suspect',
          `the agent said ${claimFound.count} tests pass, the last run reported ${last.passed}`,
          { after: last.command },
        )
      }
    }
  }

  return { runs, edits, claim: claimFound?.text ?? null, findings }
}
