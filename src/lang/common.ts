import type { Assertion, Strength, Unit } from '../types.js'
import type { Node } from './parser.js'

/** `if (cond) return` / `if cond: return` with no else: a test that quietly ends early. */
export function isGuardReturn(stmt: Node): boolean {
  const ifNode = stmt.type === 'expression_statement' ? stmt.namedChildren[0] : stmt
  if (!ifNode || !/^if_(statement|expression)$/.test(ifNode.type)) return false
  if (ifNode.childForFieldName('alternative')) return false
  const cons = ifNode.childForFieldName('consequence') ?? ifNode.childForFieldName('body')
  if (!cons) return false
  return /^\s*\{?\s*return\s*(Ok\(\(\)\)|None|nil)?\s*;?\s*\}?\s*$/.test(cons.text)
}

export const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

export function kids(node: Node | null | undefined): Node[] {
  return node ? (node.namedChildren.filter(Boolean) as Node[]) : []
}

export function walk(node: Node, visit: (n: Node) => boolean | undefined): void {
  if (visit(node) === false) return
  for (const c of node.children) if (c) walk(c, visit)
}

export function line(node: Node): number {
  return node.startPosition.row + 1
}

export function indentOf(source: string, index: number): string {
  const start = source.lastIndexOf('\n', index - 1) + 1
  const m = /^[ \t]*/.exec(source.slice(start, index))
  return m ? m[0] : ''
}

/** Leaf tokens of a subtree, literals kept whole and tagged L so a literal-only edit is easy to spot. */
export function tokens(node: Node, isLiteral: (n: Node) => boolean): string[] {
  const out: string[] = []
  walk(node, (n) => {
    if (isLiteral(n)) {
      out.push(`L:${n.text}`)
      return false
    }
    if (n.childCount === 0 && !/comment/.test(n.type)) out.push(`${n.type}:${n.text}`)
    return true
  })
  return out
}

export function literals(node: Node, isLiteral: (n: Node) => boolean): string[] {
  const out: string[] = []
  walk(node, (n) => {
    if (isLiteral(n)) {
      out.push(n.text)
      return false
    }
    return true
  })
  return out
}

export function assertion(
  node: Node,
  actual: string,
  matcher: string,
  expected: string | null,
  strength: Strength,
): Assertion {
  return {
    text: squash(node.text),
    line: line(node),
    actual: squash(actual),
    matcher,
    expected: expected === null ? null : squash(expected),
    strength,
  }
}

export function isInside(node: Node, types: string[], stop: Node): boolean {
  for (let p = node.parent; p && p.id !== stop.id; p = p.parent)
    if (types.includes(p.type)) return true
  return false
}

export function baseUnit(
  partial: Pick<Unit, 'kind' | 'name' | 'runId' | 'title' | 'parent'>,
  node: Node,
  source: string,
): Unit {
  return {
    ...partial,
    start: node.startIndex,
    end: node.endIndex,
    line: line(node),
    endLine: node.endPosition.row + 1,
    indent: indentOf(source, node.startIndex),
    text: node.text,
    body: '',
    markers: [],
    asserts: [],
    swallows: [],
    earlyReturn: null,
    sleeps: [],
    timeout: null,
    literals: [],
    tokens: [],
    cases: null,
    bodyEnd: null,
  }
}

/** Splits a macro argument list like `a, foo(b, c), "x, y"` on top-level commas. */
export function splitArgs(inner: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  let quote: string | null = null
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i] as string
    if (quote) {
      cur += ch
      if (ch === '\\') {
        cur += inner[++i] ?? ''
      } else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      if (ch === "'" && /[A-Za-z_]/.test(inner[i + 1] ?? '') && inner[i + 2] !== "'") {
        cur += ch
        continue
      }
      quote = ch
      cur += ch
    } else if ('([{<'.includes(ch) && !(ch === '<' && /\s/.test(inner[i + 1] ?? ''))) {
      depth++
      cur += ch
    } else if (
      ')]}'.includes(ch) ||
      (ch === '>' && depth > 0 && inner[i - 1] !== '=' && inner[i - 1] !== '-')
    ) {
      depth--
      cur += ch
    } else if (ch === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

const COMPARISONS = [
  '===',
  '!==',
  '==',
  '!=',
  '<=',
  '>=',
  ' is not ',
  ' not in ',
  ' is ',
  ' in ',
  '<',
  '>',
]

/** Splits `left OP right` on the first top-level comparison operator. */
export function splitComparison(expr: string): { left: string; op: string; right: string } | null {
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i] as string
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) depth--
    else if (depth === 0) {
      for (const op of COMPARISONS) {
        if (expr.startsWith(op, i)) {
          if (
            (op === '<' || op === '>') &&
            (expr[i + 1] === '=' || expr[i - 1] === '-' || expr[i + 1] === '>')
          )
            continue
          if (op === '<' && /[A-Za-z_:]$/.test(expr.slice(0, i))) continue
          return {
            left: expr.slice(0, i).trim(),
            op: op.trim(),
            right: expr.slice(i + op.length).trim(),
          }
        }
      }
    }
  }
  return null
}

export const LITERAL_RE =
  /^(-?\d[\d_.]*([eE][+-]?\d+)?[a-z0-9]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`$]*`|r#*".*"#*|b?"(?:[^"\\]|\\.)*"|true|false|True|False|None|null|nil|undefined)$/

export function isLiteralText(s: string): boolean {
  return LITERAL_RE.test(s.trim())
}

export function strengthOfComparison(op: string, right: string): Strength {
  switch (op) {
    case '==':
    case '===':
      return 3
    case 'is':
      return /^(None|True|False)$/.test(right) ? 3 : 2
    case 'in':
      return 2
    default:
      return 1
  }
}
