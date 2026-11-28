// Copies the tree-sitter grammars nofudge needs out of @vscode/tree-sitter-wasm,
// so the published package ships 5 grammars instead of the whole 22 MB set.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'grammars')
const names = ['typescript', 'tsx', 'python', 'go', 'rust']

let source
try {
  const require = createRequire(import.meta.url)
  source = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm')
} catch {
  if (names.every((n) => existsSync(join(out, `tree-sitter-${n}.wasm`)))) process.exit(0)
  console.error('grammars: install dev dependencies first (npm ci)')
  process.exit(1)
}

mkdirSync(out, { recursive: true })
for (const n of names)
  copyFileSync(join(source, `tree-sitter-${n}.wasm`), join(out, `tree-sitter-${n}.wasm`))
