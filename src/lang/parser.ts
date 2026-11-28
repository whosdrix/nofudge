import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Language, type Node, Parser } from 'web-tree-sitter'

export type { Node }

type Grammar = 'typescript' | 'tsx' | 'python' | 'go' | 'rust'

const grammarDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'grammars')
const languages = new Map<Grammar, Promise<Language>>()
let ready: Promise<void> | null = null

async function language(name: Grammar): Promise<Language> {
  ready ??= Parser.init()
  await ready
  let lang = languages.get(name)
  if (!lang) {
    lang = Language.load(readFileSync(join(grammarDir, `tree-sitter-${name}.wasm`)))
    languages.set(name, lang)
  }
  return lang
}

export async function parse(grammar: Grammar, source: string): Promise<Node> {
  const lang = await language(grammar)
  const parser = new Parser()
  parser.setLanguage(lang)
  const tree = parser.parse(source)
  if (!tree) throw new Error(`could not parse ${grammar} source`)
  return tree.rootNode
}
