import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

interface HookEntry {
  type: string
  command: string
  timeout?: number
}

interface Settings {
  hooks?: Record<string, { matcher?: string; hooks: HookEntry[] }[]>
  [k: string]: unknown
}

export function initClaude(
  root: string,
  opts: { user: boolean; prove: boolean },
): { path: string; changed: boolean } {
  const path = opts.user
    ? join(homedir(), '.claude', 'settings.json')
    : join(root, '.claude', 'settings.json')
  const settings: Settings = existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as Settings)
    : {}
  settings.hooks ??= {}
  settings.hooks.Stop ??= []
  const stop = settings.hooks.Stop
  const command = `npx --yes nofudge hook claude${opts.prove ? ' --prove' : ''}`
  const existing = stop
    .flatMap((g) => g.hooks)
    .find((h) => /nofudge(@\S+)? hook claude/.test(h.command))
  if (existing) {
    if (existing.command === command) return { path, changed: false }
    existing.command = command
  } else {
    stop.push({ hooks: [{ type: 'command', command, timeout: opts.prove ? 600 : 120 }] })
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`)
  return { path, changed: true }
}

export function workflow(opts: { prove: boolean }): string {
  return `name: nofudge

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  nofudge:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
${opts.prove ? '      # --prove reruns the original tests, so install your dependencies first\n      # - run: npm ci\n' : ''}      - uses: whosdrix/nofudge@v0
${opts.prove ? '        with:\n          prove: true\n' : ''}`
}

export function initGithub(
  root: string,
  opts: { prove: boolean },
): { path: string; changed: boolean } {
  const path = join(root, '.github', 'workflows', 'nofudge.yml')
  if (existsSync(path)) return { path, changed: false }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, workflow(opts))
  return { path, changed: true }
}
