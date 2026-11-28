import type { Lang, ParsedFile } from '../types.js'
import { extractGo } from './go.js'
import { extractJs } from './js.js'
import { extractPython } from './python.js'
import { extractRust } from './rust.js'

const JS_EXT = /\.(c|m)?(j|t)sx?$/

export function langOf(path: string): Lang | null {
  if (JS_EXT.test(path)) return 'js'
  if (path.endsWith('.py')) return 'python'
  if (path.endsWith('.go')) return 'go'
  if (path.endsWith('.rs')) return 'rust'
  return null
}

/** Whether a path holds tests the runner would collect. Rust is decided by content, since unit tests live next to the code. */
export function isTestPath(path: string, source?: string | null): boolean {
  const lang = langOf(path)
  const base = path.split('/').pop() ?? ''
  if (lang === 'js') {
    if (/\.d\.ts$/.test(base)) return false
    return (
      /\.(test|spec)\.(c|m)?(j|t)sx?$/.test(base) ||
      /(^|\/)(__tests__|tests?|e2e|spec)\//.test(path)
    )
  }
  if (lang === 'python')
    return /^test_.*\.py$|_test\.py$|^tests?\.py$/.test(base) || /(^|\/)tests?\//.test(path)
  if (lang === 'go') return base.endsWith('_test.go')
  if (lang === 'rust')
    return (
      /(^|\/)tests\//.test(path) ||
      (!!source && /#\[(cfg\(test\)|test|tokio::test|rstest)\]/.test(source))
    )
  return false
}

export async function parseFile(path: string, source: string): Promise<ParsedFile | null> {
  const lang = langOf(path)
  if (!lang) return null
  const units =
    lang === 'js'
      ? await extractJs(source, path)
      : lang === 'python'
        ? await extractPython(source)
        : lang === 'go'
          ? await extractGo(source)
          : await extractRust(source)
  return { path, lang, units, source }
}
