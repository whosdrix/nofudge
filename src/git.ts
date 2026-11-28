import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export interface Change {
  status: 'A' | 'M' | 'D' | 'R'
  path: string
  oldPath: string
}

export class GitError extends Error {}

export function git(cwd: string, args: string[], allowFail = false): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (e) {
    if (allowFail) return ''
    const err = e as { stderr?: string }
    throw new GitError(`git ${args.join(' ')} failed: ${(err.stderr ?? String(e)).trim()}`)
  }
}

export function repoRoot(cwd: string): string {
  const out = git(cwd, ['rev-parse', '--show-toplevel'], true).trim()
  if (!out) throw new GitError('not inside a git repository')
  return out
}

export function gitDir(root: string): string {
  return git(root, ['rev-parse', '--absolute-git-dir']).trim()
}

function verify(root: string, ref: string): string | null {
  return git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], true).trim() || null
}

function defaultBranch(root: string): string | null {
  const head = git(
    root,
    ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
    true,
  ).trim()
  if (head && verify(root, head)) return head
  for (const ref of ['origin/main', 'origin/master', 'main', 'master'])
    if (verify(root, ref)) return ref
  return null
}

/**
 * The commit to compare against. An explicit ref wins. Otherwise the merge base with the default
 * branch, or HEAD when you are on the default branch itself (then only uncommitted work is checked).
 */
export function resolveBase(root: string, ref?: string): { ref: string; sha: string } {
  if (ref) {
    const sha = verify(root, ref)
    if (!sha) throw new GitError(`unknown ref: ${ref}`)
    return { ref, sha }
  }
  const head = verify(root, 'HEAD')
  if (!head) throw new GitError('this repository has no commits yet')
  const def = defaultBranch(root)
  if (!def) return { ref: 'HEAD', sha: head }
  const defSha = verify(root, def) as string
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], true).trim()
  if (defSha === head || def.replace(/^origin\//, '') === branch) return { ref: 'HEAD', sha: head }
  const mb = git(root, ['merge-base', 'HEAD', def], true).trim()
  return mb ? { ref: def, sha: mb } : { ref: 'HEAD', sha: head }
}

export function changes(root: string, base: string, head?: string): Change[] {
  const args = ['diff', '--name-status', '-M', '-z', '--no-ext-diff', base]
  if (head) args.push(head)
  const parts = git(root, args).split('\0').filter(Boolean)
  const out: Change[] = []
  for (let i = 0; i < parts.length; ) {
    const code = (parts[i++] ?? '')[0]
    if (code === 'R' || code === 'C') {
      const from = parts[i++] ?? ''
      const to = parts[i++] ?? ''
      out.push({ status: code === 'R' ? 'R' : 'A', path: to, oldPath: from })
    } else {
      const p = parts[i++] ?? ''
      const status = code === 'A' ? 'A' : code === 'D' ? 'D' : 'M'
      out.push({ status, path: p, oldPath: p })
    }
  }
  if (!head) {
    const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
      .split('\0')
      .filter(Boolean)
    for (const p of untracked)
      if (!out.some((c) => c.path === p)) out.push({ status: 'A', path: p, oldPath: p })
  }
  return out
}

export function readAt(root: string, ref: string, path: string): string | null {
  try {
    return execFileSync('git', ['show', `${ref}:${path}`], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return null
  }
}

export function readHead(root: string, path: string, head?: string): string | null {
  if (head) return readAt(root, head, path)
  const full = join(root, path)
  return existsSync(full) && statSync(full).isFile() ? readFileSync(full, 'utf8') : null
}

/** Lines added in `path` between base and head (or the working tree). */
export function addedLines(
  root: string,
  base: string,
  path: string,
  head?: string,
): { line: number; text: string }[] {
  const args = ['diff', '-U0', '--no-ext-diff', '--no-color', base]
  if (head) args.push(head)
  args.push('--', path)
  const out: { line: number; text: string }[] = []
  let n = 0
  for (const l of git(root, args, true).split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l)
    if (h) {
      n = Number(h[1])
      continue
    }
    if (l.startsWith('+++') || l.startsWith('---')) continue
    if (l.startsWith('+')) out.push({ line: n++, text: l.slice(1) })
  }
  return out
}

export function removedLines(root: string, base: string, path: string, head?: string): string[] {
  const args = ['diff', '-U0', '--no-ext-diff', '--no-color', base]
  if (head) args.push(head)
  args.push('--', path)
  return git(root, args, true)
    .split('\n')
    .filter((l) => l.startsWith('-') && !l.startsWith('---'))
    .map((l) => l.slice(1))
}
