import type { Marker, Strength, Unit } from '../types.js'
import {
  assertion,
  baseUnit,
  isGuardReturn,
  isLiteralText,
  kids,
  line,
  literals,
  splitArgs,
  splitComparison,
  squash,
  tokens,
  walk,
} from './common.js'
import { type Node, parse } from './parser.js'

const LITERALS = new Set([
  'string_literal',
  'raw_string_literal',
  'integer_literal',
  'float_literal',
  'boolean_literal',
  'char_literal',
])
const isLiteral = (n: Node) => LITERALS.has(n.type)

const TEST_ATTR =
  /^#\[(test|(\w+::)+test|rstest|test_case|test_log::test|wasm_bindgen_test|quickcheck|proptest)\b/

function classifyCond(cond: string): {
  actual: string
  op: string
  expected: string | null
  strength: Strength
} {
  const c = cond.trim()
  if (c === 'true') return { actual: c, op: 'true', expected: null, strength: 0 }
  if (/^matches!\(/.test(c)) return { actual: c, op: 'matches!', expected: null, strength: 2 }
  const cmp = splitComparison(c)
  if (cmp && cmp.op === '==') {
    const s: Strength =
      (isLiteralText(cmp.left) && isLiteralText(cmp.right)) ||
      squash(cmp.left) === squash(cmp.right)
        ? 0
        : 3
    return { actual: cmp.left, op: '==', expected: cmp.right, strength: s }
  }
  if (cmp) return { actual: cmp.left, op: cmp.op, expected: cmp.right, strength: 1 }
  if (/\.is_none\(\)$/.test(c)) return { actual: c, op: 'is_none', expected: null, strength: 3 }
  if (/\.(contains|starts_with|ends_with)\(/.test(c))
    return { actual: c, op: 'contains', expected: null, strength: 2 }
  return { actual: c.replace(/^!/, ''), op: 'truthy', expected: null, strength: 1 }
}

function macroArgs(n: Node): string[] {
  const tt = kids(n).find((k) => k.type === 'token_tree')
  if (!tt) return []
  return splitArgs(tt.text.slice(1, -1))
}

function scanBody(unit: Unit, body: Node): void {
  walk(body, (n) => {
    if (n.type === 'macro_invocation') {
      const name = (n.childForFieldName('macro')?.text ?? '').replace(/^.*::/, '')
      const args = macroArgs(n)
      if (/^(assert_eq|debug_assert_eq|prop_assert_eq|pretty_assert_eq)$/.test(name)) {
        const [a = '', b = ''] = args
        const s: Strength =
          (isLiteralText(a) && isLiteralText(b)) || squash(a) === squash(b) ? 0 : 3
        unit.asserts.push(assertion(n, a, `${name}!`, b, s))
        return false
      }
      if (/^(assert_ne|debug_assert_ne|prop_assert_ne)$/.test(name)) {
        unit.asserts.push(assertion(n, args[0] ?? '', `${name}!`, args[1] ?? null, 1))
        return false
      }
      if (/^(assert|debug_assert|prop_assert)$/.test(name)) {
        const c = classifyCond(args[0] ?? '')
        unit.asserts.push(assertion(n, c.actual, `assert!(${c.op})`, c.expected, c.strength))
        return false
      }
      if (/^assert_matches$/.test(name)) {
        unit.asserts.push(assertion(n, args[0] ?? '', 'assert_matches!', args[1] ?? null, 2))
        return false
      }
      if (/^assert_(\w+_)?snapshot$/.test(name)) {
        unit.asserts.push(assertion(n, args.at(-1) ?? '', `${name}!`, null, 3))
        return false
      }
      if (/^(assert_approx_eq|assert_relative_eq|assert_abs_diff_eq|assert_float_eq)$/.test(name)) {
        unit.asserts.push(assertion(n, args[0] ?? '', `${name}!`, args[1] ?? null, 2))
        return false
      }
      if (name === 'panic' || name === 'unreachable') {
        unit.asserts.push(assertion(n, 'panic', `${name}!`, null, 2))
      }
    }
    if (n.type === 'call_expression') {
      const ft = n.childForFieldName('function')?.text ?? ''
      if (/catch_unwind$/.test(ft)) {
        const p = n.parent
        const dropped =
          p?.type === 'expression_statement' ||
          (p?.type === 'let_declaration' && p.childForFieldName('pattern')?.text === '_')
        if (dropped) unit.swallows.push({ line: line(n), text: squash(n.text).slice(0, 80) })
      }
      if (/(thread|time)::sleep$/.test(ft))
        unit.sleeps.push({ line: line(n), text: squash(n.text) })
    }
    return true
  })
  for (const stmt of kids(body)) {
    if (isGuardReturn(stmt) && /\bassert/.test(body.text.slice(stmt.endIndex - body.startIndex))) {
      unit.earlyReturn = { line: line(stmt), text: squash(stmt.text) }
      break
    }
    const inner = stmt.type === 'expression_statement' ? kids(stmt)[0] : stmt
    if (inner?.type === 'return_expression') {
      const rest = body.text.slice(stmt.endIndex - body.startIndex)
      if (/\bassert/.test(rest)) unit.earlyReturn = { line: line(stmt), text: squash(stmt.text) }
      break
    }
  }
  unit.body = squash(body.text)
  unit.literals = literals(body, isLiteral)
  unit.tokens = tokens(body, isLiteral)
}

function attributesBefore(node: Node): Node[] {
  const out: Node[] = []
  for (let s = node.previousNamedSibling; s; s = s.previousNamedSibling) {
    if (s.type === 'attribute_item') out.unshift(s)
    else if (s.type === 'line_comment' || s.type === 'block_comment') continue
    else break
  }
  return out
}

function attrMarkers(attrs: Node[]): Marker[] {
  const markers: Marker[] = []
  for (const a of attrs) {
    const t = squash(a.text)
    if (/^#\[ignore\b/.test(t)) markers.push({ kind: 'skip', text: t, line: line(a) })
    if (/^#\[should_panic\b/.test(t)) markers.push({ kind: 'should_panic', text: t, line: line(a) })
    if (/^#\[cfg\(/.test(t) && !/^#\[cfg\(test\)\]$/.test(t))
      markers.push({
        kind: 'disabled',
        text: t,
        line: line(a),
        conditional: !/any\(\s*\)|FALSE|disabled/.test(t),
      })
    if (/^#\[cfg_attr\(.*\bignore\b/.test(t))
      markers.push({ kind: 'skip', text: t, line: line(a), conditional: true })
  }
  return markers
}

export async function extractRust(source: string): Promise<Unit[]> {
  const root = await parse('rust', source)
  const units: Unit[] = []

  function visit(container: Node, parents: Unit[]): void {
    for (const item of kids(container)) {
      const attrs = attributesBefore(item)
      const start = attrs[0] ?? item
      const parent = parents.at(-1) ?? null
      if (item.type === 'mod_item') {
        const body = item.childForFieldName('body')
        if (!body) continue
        const title = item.childForFieldName('name')?.text ?? ''
        const name = parent ? `${parent.name}::${title}` : title
        const unit = baseUnit(
          { kind: 'group', name, runId: name, title, parent: parent?.name ?? null },
          item,
          source,
        )
        unit.start = start.startIndex
        unit.line = line(start)
        unit.text = source.slice(unit.start, unit.end)
        unit.markers = attrMarkers(attrs)
        if (parent)
          unit.markers.push(
            ...parent.markers.map((m) => (m.inherited ? m : { ...m, inherited: parent.name })),
          )
        unit.bodyEnd = body.endIndex - 1
        unit.body = squash(body.text)
        units.push(unit)
        visit(body, [...parents, unit])
        continue
      }
      if (item.type !== 'function_item') continue
      if (!attrs.some((a) => TEST_ATTR.test(squash(a.text)))) continue
      const title = item.childForFieldName('name')?.text ?? ''
      const name = parent ? `${parent.name}::${title}` : title
      const unit = baseUnit(
        { kind: 'test', name, runId: name, title, parent: parent?.name ?? null },
        item,
        source,
      )
      unit.start = start.startIndex
      unit.line = line(start)
      unit.text = source.slice(unit.start, unit.end)
      unit.indent =
        source
          .slice(source.lastIndexOf('\n', unit.start - 1) + 1, unit.start)
          .match(/^[ \t]*/)?.[0] ?? ''
      unit.markers = attrMarkers(attrs)
      const cases = attrs.filter((a) => /^#\[(case|test_case)\b/.test(a.text)).length
      if (cases) unit.cases = cases
      const body = item.childForFieldName('body')
      if (body) scanBody(unit, body)
      const inherited = parents.flatMap((p) =>
        p.markers.map((m) => (m.inherited ? m : { ...m, inherited: p.name })),
      )
      unit.markers.push(
        ...inherited.filter((m) => !unit.markers.some((x) => x.kind === m.kind && !x.inherited)),
      )
      units.push(unit)
    }
  }
  visit(root, [])
  return units
}
