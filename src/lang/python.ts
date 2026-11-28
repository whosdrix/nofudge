import type { Marker, Strength, Unit } from '../types.js'
import {
  assertion,
  baseUnit,
  isGuardReturn,
  isInside,
  isLiteralText,
  kids,
  line,
  literals,
  splitComparison,
  squash,
  strengthOfComparison,
  tokens,
  walk,
} from './common.js'
import { type Node, parse } from './parser.js'

const LITERALS = new Set([
  'string',
  'concatenated_string',
  'integer',
  'float',
  'true',
  'false',
  'none',
])
const isLiteral = (n: Node) => LITERALS.has(n.type) && !(n.type === 'string' && /^f/i.test(n.text))

const UNITTEST: Record<string, Strength> = {
  assertEqual: 3,
  assertEquals: 3,
  assertDictEqual: 3,
  assertListEqual: 3,
  assertTupleEqual: 3,
  assertSetEqual: 3,
  assertSequenceEqual: 3,
  assertMultiLineEqual: 3,
  assertIs: 3,
  assertIsNone: 3,
  assertCountEqual: 2,
  assertIn: 2,
  assertRegex: 2,
  assertRegexpMatches: 2,
  assertAlmostEqual: 2,
  assertAlmostEquals: 2,
  assertRaises: 2,
  assertRaisesRegex: 3,
  assertWarns: 2,
  assertLogs: 2,
  assertTrue: 1,
  assertFalse: 1,
  assert_: 1,
  assertIsNotNone: 1,
  assertIsNot: 1,
  assertNotEqual: 1,
  assertNotEquals: 1,
  assertNotIn: 1,
  assertGreater: 1,
  assertGreaterEqual: 1,
  assertLess: 1,
  assertLessEqual: 1,
  assertIsInstance: 1,
  assertNotIsInstance: 1,
  assertNotAlmostEqual: 1,
  assertNotRegex: 1,
  // unittest.mock
  assert_called_with: 3,
  assert_called_once_with: 3,
  assert_any_call: 2,
  assert_has_calls: 3,
  assert_not_called: 2,
  assert_called_once: 2,
  assert_called: 1,
  assert_awaited_with: 3,
  assert_awaited_once_with: 3,
  assert_awaited: 1,
}

const BROAD_EXCEPTIONS = /^(Exception|BaseException|\(?Exception,?\)?)$/

function classifyAssert(expr: string): {
  actual: string
  op: string
  expected: string | null
  strength: Strength
} {
  const cmp = splitComparison(expr)
  if (cmp) {
    let strength = strengthOfComparison(cmp.op, cmp.right)
    if (/pytest\.approx\(/.test(cmp.right) || /math\.isclose/.test(expr)) strength = 2
    if (isLiteralText(cmp.left) && isLiteralText(cmp.right)) strength = 0
    if (squash(cmp.left) === squash(cmp.right)) strength = 0
    return { actual: cmp.left, op: cmp.op, expected: cmp.right, strength }
  }
  if (/^(True|1|"[^"]+"|'[^']+')$/.test(expr.trim()))
    return { actual: expr, op: 'truthy', expected: null, strength: 0 }
  if (/^isinstance\(/.test(expr))
    return { actual: expr, op: 'isinstance', expected: null, strength: 1 }
  if (/^not\s/.test(expr))
    return { actual: expr.replace(/^not\s+/, ''), op: 'not', expected: null, strength: 1 }
  return { actual: expr, op: 'truthy', expected: null, strength: 1 }
}

function raisesStrength(args: Node[]): Strength {
  const exc = args[0]?.text ?? ''
  const hasMatch = args.some((a) => a.type === 'keyword_argument' && /^match\s*=/.test(a.text))
  if (BROAD_EXCEPTIONS.test(exc)) return 1
  return hasMatch ? 3 : 2
}

function scanBody(unit: Unit, body: Node): void {
  walk(body, (n) => {
    if (n.type === 'assert_statement') {
      const expr = kids(n)[0]
      if (expr) {
        const c = classifyAssert(expr.text)
        unit.asserts.push(assertion(n, c.actual, `assert ${c.op}`, c.expected, c.strength))
      }
      return false
    }
    if (n.type === 'call') {
      const fn = n.childForFieldName('function')
      const ft = fn?.text ?? ''
      const args = kids(n.childForFieldName('arguments'))
      const method = fn?.type === 'attribute' ? (fn.childForFieldName('attribute')?.text ?? '') : ''
      if (method && UNITTEST[method] !== undefined) {
        let s = UNITTEST[method] as Strength
        if (/^assertRaises/.test(method) && BROAD_EXCEPTIONS.test(args[0]?.text ?? '')) s = 1
        const actual = args[0]?.text ?? ''
        const expected = args[1] && args[1].type !== 'keyword_argument' ? args[1].text : null
        if (/^assert(True|_)$/.test(method) && isLiteralText(actual)) s = 0
        if (
          /^assertEqual/.test(method) &&
          expected &&
          (squash(expected) === squash(actual) ||
            (isLiteralText(actual) && isLiteralText(expected)))
        )
          s = 0
        const target = method.startsWith('assert_')
          ? (fn?.childForFieldName('object')?.text ?? '')
          : actual
        unit.asserts.push(
          assertion(
            n,
            target,
            method,
            method.startsWith('assert_')
              ? (n.childForFieldName('arguments')?.text ?? null)
              : expected,
            s,
          ),
        )
        return false
      }
      if (/^pytest\.raises$/.test(ft)) {
        unit.asserts.push(
          assertion(
            n,
            'raises',
            'pytest.raises',
            args.map((a) => a.text).join(', '),
            raisesStrength(args),
          ),
        )
        return false
      }
      if (/^(pytest\.(skip|xfail)|self\.skipTest)$/.test(ft)) {
        unit.markers.push({
          kind: ft.endsWith('xfail') ? 'xfail' : 'skip',
          text: squash(n.text),
          line: line(n),
          conditional: isInside(n, ['if_statement', 'conditional_expression'], body),
        })
      }
      if (/^(time\.sleep|asyncio\.sleep|sleep)$/.test(ft))
        unit.sleeps.push({ line: line(n), text: squash(n.text) })
    }
    if (n.type === 'try_statement') {
      const block = n.childForFieldName('body')
      for (const clause of kids(n).filter((k) => k.type === 'except_clause')) {
        const caught = clause.text.split(':')[0] ?? ''
        const broad = /^except\s*$|AssertionError|\bException\b|BaseException/.test(caught.trim())
        if (
          block &&
          broad &&
          /\bassert/.test(block.text) &&
          !/\braise\b|pytest\.fail|self\.fail/.test(clause.text)
        ) {
          unit.swallows.push({ line: line(clause), text: squash(clause.text).slice(0, 80) })
        }
      }
    }
    if (
      n.type === 'with_statement' &&
      /(contextlib\.)?suppress\(\s*(AssertionError|Exception|BaseException)/.test(
        n.text.split(':')[0] ?? '',
      )
    ) {
      unit.swallows.push({ line: line(n), text: squash(n.text.split(':')[0] ?? '') })
    }
    return true
  })
  for (const stmt of kids(body)) {
    if (isGuardReturn(stmt) && /\bassert/.test(body.text.slice(stmt.endIndex - body.startIndex))) {
      unit.earlyReturn = { line: line(stmt), text: squash(stmt.text) }
      break
    }
    if (
      stmt.type === 'return_statement' &&
      /\bassert/.test(body.text.slice(stmt.endIndex - body.startIndex))
    ) {
      unit.earlyReturn = { line: line(stmt), text: squash(stmt.text) }
      break
    }
    if (stmt.type === 'return_statement') break
  }
  unit.body = squash(body.text)
  unit.literals = literals(body, isLiteral)
  unit.tokens = tokens(body, isLiteral)
}

function decoratorMarkers(decorators: Node[]): {
  markers: Marker[]
  timeout: number | null
  cases: number | null
} {
  const markers: Marker[] = []
  let timeout: number | null = null
  let cases: number | null = null
  for (const d of decorators) {
    const t = squash(d.text)
    const at = line(d)
    if (/^@(pytest\.mark\.skip|unittest\.skip|skip)\b(?!if|unless|If|Unless)/.test(t))
      markers.push({ kind: 'skip', text: t, line: at })
    else if (/^@(pytest\.mark\.skipif|unittest\.skip(If|Unless)|skip(If|Unless))\b/.test(t))
      markers.push({ kind: 'skip', text: t, line: at, conditional: true })
    else if (/^@pytest\.mark\.xfail\b/.test(t)) {
      const conditional = /^@pytest\.mark\.xfail\(\s*(?!reason|raises|strict|run)[^)\s]/.test(t)
      markers.push({ kind: 'xfail', text: t, line: at, conditional })
    } else if (/^@(unittest\.)?expectedFailure\b/.test(t))
      markers.push({ kind: 'xfail', text: t, line: at })
    const to = /^@pytest\.mark\.timeout\(\s*(?:timeout\s*=\s*)?([\d.]+)/.exec(t)
    if (to?.[1]) timeout = Number(to[1]) * 1000
    if (/^@pytest\.mark\.parametrize\b/.test(t)) {
      const call = d.descendantsOfType('call')[0]
      const list = kids(call?.childForFieldName('arguments'))[1]
      if (list && (list.type === 'list' || list.type === 'tuple'))
        cases = (cases ?? 0) + kids(list).length
    }
  }
  return { markers, timeout, cases }
}

function unwrap(node: Node): { def: Node; decorators: Node[]; outer: Node } | null {
  if (node.type === 'decorated_definition') {
    const def = node.childForFieldName('definition')
    if (!def) return null
    return { def, decorators: kids(node).filter((k) => k.type === 'decorator'), outer: node }
  }
  if (node.type === 'function_definition' || node.type === 'class_definition')
    return { def: node, decorators: [], outer: node }
  return null
}

export async function extractPython(source: string): Promise<Unit[]> {
  const root = await parse('python', source)
  const units: Unit[] = []
  const moduleMarkers: Marker[] = []

  for (const stmt of kids(root)) {
    if (stmt.type === 'expression_statement' && /^pytestmark\s*=/.test(stmt.text)) {
      const fake = decoratorMarkers(
        stmt.text
          .replace(/^pytestmark\s*=\s*\[?/, '')
          .split(/,\s*(?=pytest\.mark)/)
          .map(
            (t) =>
              ({
                text: `@${t.replace(/\]\s*$/, '')}`,
                startPosition: stmt.startPosition,
              }) as unknown as Node,
          ),
      )
      moduleMarkers.push(...fake.markers.map((m) => ({ ...m, inherited: '<module>' })))
    }
  }

  function addFunction(w: { def: Node; decorators: Node[]; outer: Node }, cls: Unit | null): void {
    const name = w.def.childForFieldName('name')?.text ?? ''
    if (!name.startsWith('test')) return
    const runId = cls ? `${cls.runId}::${name}` : name
    const unit = baseUnit(
      { kind: 'test', name: runId, runId, title: name, parent: cls?.name ?? null },
      w.outer,
      source,
    )
    const dm = decoratorMarkers(w.decorators)
    unit.markers = dm.markers
    unit.timeout = dm.timeout
    unit.cases = dm.cases
    const body = w.def.childForFieldName('body')
    if (body) scanBody(unit, body)
    const inherited = [
      ...(cls?.markers ?? []).map((m) => (m.inherited ? m : { ...m, inherited: cls?.name })),
      ...moduleMarkers,
    ]
    unit.markers.push(
      ...(inherited.filter(
        (m) => !unit.markers.some((x) => x.kind === m.kind && !x.inherited),
      ) as Marker[]),
    )
    units.push(unit)
  }

  function addClass(w: { def: Node; decorators: Node[]; outer: Node }, outer: Unit | null): void {
    const name = w.def.childForFieldName('name')?.text ?? ''
    const supers = w.def.childForFieldName('superclasses')?.text ?? ''
    if (!name.startsWith('Test') && !/TestCase/.test(supers)) return
    const runId = outer ? `${outer.runId}::${name}` : name
    const unit = baseUnit(
      { kind: 'group', name: runId, runId, title: name, parent: outer?.name ?? null },
      w.outer,
      source,
    )
    unit.markers = decoratorMarkers(w.decorators).markers
    if (outer)
      unit.markers.push(
        ...outer.markers.map((m) => (m.inherited ? m : { ...m, inherited: outer.name })),
      )
    const body = w.def.childForFieldName('body')
    if (body) {
      unit.body = squash(body.text)
      unit.bodyEnd = body.endIndex
    }
    units.push(unit)
    for (const stmt of kids(body)) {
      const inner = unwrap(stmt)
      if (!inner) continue
      if (inner.def.type === 'function_definition') addFunction(inner, unit)
      else addClass(inner, unit)
    }
  }

  for (const stmt of kids(root)) {
    const w = unwrap(stmt)
    if (!w) continue
    if (w.def.type === 'function_definition') addFunction(w, null)
    else addClass(w, null)
  }
  return units
}
