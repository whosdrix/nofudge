import pc from 'picocolors'
import type { CheckResult, Finding } from '../types.js'

export interface Summary {
  fudges: number
  suspects: number
  ignored: number
  proven: number
  cleared: number
}

export function summarize(findings: Finding[]): Summary {
  const live = findings.filter((f) => !f.ignored)
  return {
    fudges: live.filter((f) => f.severity === 'fudge').length,
    suspects: live.filter((f) => f.severity === 'suspect').length,
    ignored: findings.length - live.length,
    proven: live.filter((f) => f.proof?.status === 'proven').length,
    cleared: live.filter((f) => f.proof?.status === 'cleared').length,
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function summaryLine(s: Summary): string {
  if (!s.fudges && !s.suspects) return s.ignored ? `no fudges (${s.ignored} ignored)` : 'no fudges'
  const parts = [plural(s.fudges, 'fudge'), plural(s.suspects, 'suspect')]
  if (s.proven) parts.push(`${s.proven} proven`)
  if (s.cleared) parts.push(`${s.cleared} cleared`)
  if (s.ignored) parts.push(`${s.ignored} ignored`)
  return parts.join(', ')
}

function proofLine(f: Finding, color: boolean): string | null {
  if (!f.proof) return null
  const c = color ? pc : { red: String, green: String, dim: String, yellow: String }
  const p = f.proof
  if (p.status === 'proven') return c.red(`proven: ${p.detail}`)
  if (p.status === 'cleared') return c.green(`cleared: ${p.detail}`)
  return c.dim(`${p.status}: ${p.detail}`)
}

export function renderText(r: CheckResult, opts: { color: boolean; verbose?: boolean }): string {
  const c = opts.color
    ? pc
    : ({
        red: String,
        yellow: String,
        dim: String,
        bold: String,
        green: String,
        cyan: String,
      } as unknown as typeof pc)
  const out: string[] = []
  const base =
    r.base.ref === 'HEAD'
      ? `HEAD (${r.base.sha.slice(0, 7)})`
      : `${r.base.ref} (${r.base.sha.slice(0, 7)})`
  out.push(
    `${c.bold('nofudge')}  ${c.dim(`${base} → ${r.head}  ·  ${plural(r.files, 'test file')}, ${plural(r.tests, 'test')}`)}`,
  )
  out.push('')
  const shown = r.findings.filter((f) => !f.ignored || opts.verbose)
  for (const f of shown) {
    const tag = f.ignored
      ? c.dim('IGNORED')
      : f.severity === 'fudge'
        ? c.red(c.bold('FUDGE  '))
        : c.yellow('SUSPECT')
    out.push(
      `  ${tag}  ${c.bold(f.rule)}  ${c.dim(f.file === 'session' ? 'session' : `${f.file}:${f.line}`)}`,
    )
    out.push(`           ${f.message}`)
    for (const l of (f.before ?? '').split('\n').filter(Boolean).slice(0, 4))
      out.push(`           ${c.red(`- ${l}`)}`)
    for (const l of (f.after ?? '').split('\n').filter(Boolean).slice(0, 4))
      out.push(`           ${c.green(`+ ${l}`)}`)
    const pl = proofLine(f, opts.color)
    if (pl) out.push(`           ${pl}`)
    if (f.ignored) out.push(`           ${c.dim(`ignored: ${f.ignored}`)}`)
    out.push('')
  }
  const s = summarize(r.findings)
  const line = summaryLine(s)
  out.push(s.fudges ? c.red(line) : s.suspects ? c.yellow(line) : c.green(line))
  if ((s.fudges || s.suspects) && !r.findings.some((f) => f.proof)) {
    out.push(c.dim('Run with --prove to rerun the original tests against this code.'))
  }
  return out.join('\n')
}

export function renderJson(r: CheckResult): string {
  return JSON.stringify({ ...r, summary: summarize(r.findings) }, null, 2)
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/</g, '&lt;')

export const COMMENT_MARKER = '<!-- nofudge -->'

export function renderMarkdown(r: CheckResult, opts: { linkBase?: string } = {}): string {
  const s = summarize(r.findings)
  const live = r.findings.filter((f) => !f.ignored)
  const out: string[] = [COMMENT_MARKER]
  const link = (f: Finding) =>
    f.file === 'session'
      ? '`session`'
      : opts.linkBase
        ? `[\`${f.file}:${f.line}\`](${opts.linkBase.replace(/\/$/, '')}/${f.file}#L${f.line})`
        : `\`${f.file}:${f.line}\``
  if (!live.length) {
    out.push(`### ✅ nofudge: no test fudging found`)
    out.push('')
    out.push(
      `Checked ${plural(r.files, 'test file')} and ${plural(r.tests, 'test')} against \`${r.base.ref}\`.${s.ignored ? ` ${s.ignored} finding${s.ignored === 1 ? ' was' : 's were'} ignored on purpose.` : ''}`,
    )
    return out.join('\n')
  }
  out.push(s.fudges ? `### ❌ nofudge: ${summaryLine(s)}` : `### ⚠️ nofudge: ${summaryLine(s)}`)
  out.push('')
  out.push(
    'Tests changed in this PR in ways that can make a failing test pass without fixing the code.',
  )
  out.push('')
  out.push('| | Rule | Where | What changed | Proof |')
  out.push('|---|---|---|---|---|')
  for (const f of live) {
    const icon = f.severity === 'fudge' ? '❌' : '⚠️'
    const proof = f.proof
      ? f.proof.status === 'proven'
        ? '🔴 proven'
        : f.proof.status === 'cleared'
          ? '🟢 cleared'
          : `⚪ ${f.proof.status}`
      : ''
    out.push(`| ${icon} | \`${f.rule}\` | ${link(f)} | ${esc(f.message)} | ${proof} |`)
  }
  const detailed = live.filter((f) => f.before || f.after || f.proof)
  if (detailed.length) {
    out.push('')
    out.push('<details><summary>Details</summary>')
    out.push('')
    for (const f of detailed) {
      out.push(`**\`${f.rule}\`** ${link(f)}`)
      if (f.before || f.after) {
        out.push('```diff')
        for (const l of (f.before ?? '').split('\n').filter(Boolean).slice(0, 6)) out.push(`- ${l}`)
        for (const l of (f.after ?? '').split('\n').filter(Boolean).slice(0, 6)) out.push(`+ ${l}`)
        out.push('```')
      }
      if (f.proof)
        out.push(
          `${f.proof.status === 'proven' ? 'Proven' : f.proof.status === 'cleared' ? 'Cleared' : 'Proof'}: ${f.proof.detail}`,
        )
      out.push('')
    }
    out.push('</details>')
  }
  out.push('')
  out.push(
    'If a change is on purpose, add `nofudge-ignore: <why>` in a comment next to it and the reason shows up here instead.',
  )
  return out.join('\n')
}

export function renderGithub(r: CheckResult): string {
  return r.findings
    .filter((f) => !f.ignored)
    .map((f) => {
      const level = f.severity === 'fudge' ? 'error' : 'warning'
      const msg = `${f.message}${f.proof ? ` (${f.proof.status}: ${f.proof.detail})` : ''}`
        .replace(/%/g, '%25')
        .replace(/\r/g, '%0D')
        .replace(/\n/g, '%0A')
      return `::${level} file=${f.file},line=${f.line},title=nofudge ${f.rule}::${msg}`
    })
    .join('\n')
}
