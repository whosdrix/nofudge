import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export type Files = Record<string, string | null>

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })

function write(root: string, files: Files): void {
  for (const [p, content] of Object.entries(files)) {
    const full = join(root, p)
    if (content === null) {
      rmSync(full, { force: true })
      continue
    }
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

/** A throwaway repo with `before` committed on main and `after` left in the working tree. */
export function makeRepo(before: Files, after: Files, opts: { dir?: string } = {}): string {
  const root = opts.dir ?? mkdtempSync(join(tmpdir(), 'nofudge-'))
  sh(root, 'init', '-q', '-b', 'main')
  sh(root, 'config', 'user.email', 'test@example.com')
  sh(root, 'config', 'user.name', 'test')
  sh(root, 'config', 'commit.gpgsign', 'false')
  write(root, before)
  sh(root, 'add', '-A')
  sh(root, 'commit', '-q', '-m', 'before', '--allow-empty')
  write(root, after)
  return root
}
