import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

interface Pending {
  path: string
  original: string | null
  spliced: string
}

/** Swaps one file for the length of a test run and always puts it back, even on Ctrl-C. */
export class Guard {
  private readonly file: string
  private current: Pending | null = null
  private readonly onSignal = () => {
    this.restore()
    process.exit(130)
  }

  constructor(gitDir: string) {
    this.file = join(gitDir, 'nofudge', 'pending.json')
  }

  /** Puts back a file left swapped by a run that was killed. Refuses if it was edited since. */
  recover(): string | null {
    if (!existsSync(this.file)) return null
    const p = JSON.parse(readFileSync(this.file, 'utf8')) as Pending
    const now = existsSync(p.path) ? readFileSync(p.path, 'utf8') : null
    if (now !== p.spliced && now !== p.original) {
      throw new Error(
        `an earlier nofudge --prove run was interrupted and ${p.path} changed since. Its original content is in ${this.file}; restore it by hand and delete that file.`,
      )
    }
    this.current = p
    this.restore()
    return p.path
  }

  swap(path: string, content: string): void {
    const original = existsSync(path) ? readFileSync(path, 'utf8') : null
    this.current = { path, original, spliced: content }
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.current))
    process.on('SIGINT', this.onSignal)
    process.on('SIGTERM', this.onSignal)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }

  restore(): void {
    const p = this.current
    if (!p) return
    if (p.original === null) rmSync(p.path, { force: true })
    else writeFileSync(p.path, p.original)
    rmSync(this.file, { force: true })
    this.current = null
    process.off('SIGINT', this.onSignal)
    process.off('SIGTERM', this.onSignal)
  }
}
