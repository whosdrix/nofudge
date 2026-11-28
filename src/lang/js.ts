import type { Assertion, Marker, Strength, Unit } from '../types.js'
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
  tokens,
  walk,
} from './common.js'
import { type Node, parse } from './parser.js'

const TESTS = new Set(['it', 'test', 'specify', 'xit', 'xtest', 'xspecify', 'fit', 'ftest'])
const GROUPS = new Set([
  'describe',
  'suite',
  'context',
  'xdescribe',
  'fdescribe',
  'xcontext',
  'xsuite',
])
const FUNCTIONS = new Set(['arrow_function', 'function_expression', 'function'])
const LITERALS = new Set([
  'string',
  'template_string',
  'number',
  'true',
  'false',
  'null',
  'undefined',
  'regex',
])

const isLiteral = (n: Node) =>
  LITERALS.has(n.type) && !(n.type === 'template_string' && n.text.includes('${'))

const STRENGTH: Record<string, Strength> = {
  toBe: 3,
  toEqual: 3,
  toStrictEqual: 3,
  toBeNull: 3,
  toBeUndefined: 3,
  toBeNaN: 3,
  toBeTrue: 3,
  toBeFalse: 3,
  toMatchSnapshot: 3,
  toMatchInlineSnapshot: 3,
  toMatchFileSnapshot: 3,
  toThrowErrorMatchingSnapshot: 3,
  toThrowErrorMatchingInlineSnapshot: 3,
  toHaveBeenCalledTimes: 3,
  toHaveBeenCalledOnce: 3,
  toHaveBeenCalledWith: 3,
  toHaveBeenLastCalledWith: 3,
  toHaveBeenNthCalledWith: 3,
  toHaveReturnedWith: 3,
  toHaveValue: 3,
  toHaveLength: 2,
  toContain: 2,
  toContainEqual: 2,
  toMatch: 2,
  toMatchObject: 2,
  toBeCloseTo: 2,
  toHaveProperty: 2,
  toHaveTextContent: 2,
  toHaveAttribute: 2,
  toHaveClass: 2,
  toThrow: 2,
  toThrowError: 2,
  toBeTruthy: 1,
  toBeFalsy: 1,
  toBeDefined: 1,
  toBeGreaterThan: 1,
  toBeGreaterThanOrEqual: 1,
  toBeLessThan: 1,
  toBeLessThanOrEqual: 1,
  toBeInstanceOf: 1,
  toHaveBeenCalled: 1,
  toBeOneOf: 1,
  toSatisfy: 1,
  toBeTypeOf: 1,
  toBeInTheDocument: 1,
  toBeVisible: 1,
  toBeOk: 1,
  // chai
  equal: 3,
  equals: 3,
  eql: 3,
  deep: 3,
  ok: 1,
  exist: 1,
  true: 3,
  false: 3,
  include: 2,
  contain: 2,
  match: 2,
  lengthOf: 2,
  above: 1,
  below: 1,
  least: 1,
  most: 1,
  a: 1,
  an: 1,
  throw: 2,
}

const ASSERT_STRENGTH: Record<string, Strength> = {
  strictEqual: 3,
  deepStrictEqual: 3,
  equal: 3,
  deepEqual: 3,
  equals: 3,
  is: 3,
  sameMembers: 2,
  snapshot: 3,
  like: 2,
  match: 2,
  include: 2,
  lengthOf: 2,
  throws: 2,
  rejects: 2,
  closeTo: 2,
  isNull: 3,
  isUndefined: 3,
  isTrue: 3,
  isFalse: 3,
  true: 3,
  false: 3,
  ok: 1,
  isOk: 1,
  truthy: 1,
  falsy: 1,
  exists: 1,
  isDefined: 1,
  notEqual: 1,
  notStrictEqual: 1,
  notDeepEqual: 1,
  not: 1,
  doesNotThrow: 1,
  doesNotReject: 1,
  isAbove: 1,
  isBelow: 1,
  instanceOf: 1,
  pass: 0,
}

function chain(callee: Node | null): { names: string[]; calls: Node[] } {
  if (!callee) return { names: [], calls: [] }
  if (callee.type === 'identifier') return { names: [callee.text], calls: [] }
  if (callee.type === 'member_expression') {
    const inner = chain(callee.childForFieldName('object'))
    const prop = callee.childForFieldName('property')
    return { names: [...inner.names, prop?.text ?? ''], calls: inner.calls }
  }
  if (callee.type === 'call_expression') {
    const inner = chain(callee.childForFieldName('function'))
    return { names: inner.names, calls: [...inner.calls, callee] }
  }
  return { names: [], calls: [] }
}

function stringValue(n: Node | undefined): string | null {
  if (!n) return null
  if (n.type === 'string') return n.text.slice(1, -1)
  if (n.type === 'template_string') return n.text.slice(1, -1)
  return null
}

function argsOf(call: Node): Node[] {
  return kids(call.childForFieldName('arguments'))
}

function objectFlag(obj: Node, key: string): Node | null {
  for (const pair of kids(obj)) {
    if (pair.type === 'pair' && pair.childForFieldName('key')?.text === key)
      return pair.childForFieldName('value')
  }
  return null
}

function asymmetricStrength(expected: string | null, base: Strength): Strength {
  if (!expected) return base
  if (/^expect\.(any|anything)\(/.test(expected)) return Math.min(base, 1) as Strength
  if (
    /expect\.(any|anything|stringContaining|objectContaining|arrayContaining|stringMatching|closeTo)\(/.test(
      expected,
    )
  )
    return Math.min(base, 2) as Strength
  return base
}

function expectAssertion(root: Node): { node: Node; a: Assertion } | null {
  const fn = root.childForFieldName('function')
  if (!fn) return null
  const isExpect =
    (fn.type === 'identifier' && fn.text === 'expect') ||
    (fn.type === 'member_expression' && /^expect\.(soft|poll)$/.test(fn.text))
  if (!isExpect) return null
  const actual = argsOf(root)[0]?.text ?? ''
  let top: Node = root
  const props: string[] = []
  let lastArgs: string | null = null
  for (;;) {
    const p = top.parent
    if (!p) break
    if (p.type === 'member_expression' && p.childForFieldName('object')?.id === top.id) {
      props.push(p.childForFieldName('property')?.text ?? '')
      top = p
      lastArgs = null
    } else if (p.type === 'call_expression' && p.childForFieldName('function')?.id === top.id) {
      const args = p.childForFieldName('arguments')
      lastArgs = args ? args.text.slice(1, -1) : ''
      top = p
    } else break
  }
  const meaningful = props.filter(
    (x) =>
      ![
        'to',
        'be',
        'been',
        'is',
        'that',
        'which',
        'and',
        'has',
        'have',
        'with',
        'at',
        'of',
        'same',
        'does',
        'still',
        'resolves',
        'rejects',
      ].includes(x),
  )
  const negated = meaningful.includes('not')
  const matcher = meaningful.filter((x) => x !== 'not').at(-1) ?? props.at(-1) ?? ''
  let strength: Strength = STRENGTH[matcher] ?? 2
  if ((matcher === 'toThrow' || matcher === 'toThrowError' || matcher === 'throw') && !lastArgs)
    strength = 1
  if (matcher === 'toHaveProperty' && lastArgs && !lastArgs.includes(',')) strength = 1
  if (negated) strength = matcher === 'toHaveBeenCalled' ? 2 : 1
  strength = asymmetricStrength(lastArgs, strength)
  if (isLiteralText(actual) && (lastArgs === null || lastArgs === '' || isLiteralText(lastArgs)))
    strength = 0
  if (lastArgs !== null && squash(lastArgs) === squash(actual) && actual !== '') strength = 0
  return {
    node: top,
    a: assertion(top, actual, `${negated ? 'not.' : ''}${matcher}`, lastArgs, strength),
  }
}

function assertCall(call: Node): Assertion | null {
  const fn = call.childForFieldName('function')
  if (!fn) return null
  const args = argsOf(call)
  if (fn.type === 'identifier' && fn.text === 'assert') {
    const first = args[0]?.text ?? ''
    const cmp = splitComparison(first)
    if (first === 'true' || isLiteralText(first)) return assertion(call, first, 'assert', null, 0)
    if (cmp && (cmp.op === '===' || cmp.op === '=='))
      return assertion(
        call,
        cmp.left,
        'assert ==',
        cmp.right,
        isLiteralText(cmp.left) && isLiteralText(cmp.right) ? 0 : 3,
      )
    return assertion(call, first, 'assert', null, 1)
  }
  if (fn.type !== 'member_expression') return null
  const obj = fn.childForFieldName('object')?.text ?? ''
  const method = fn.childForFieldName('property')?.text ?? ''
  if (!/^(assert|t|t\.assert|assert\.strict)$/.test(obj)) return null
  const strength = ASSERT_STRENGTH[method]
  if (strength === undefined) return null
  const actual = args[0]?.text ?? ''
  const expected = args[1]?.text ?? null
  let s = strength
  if ((method === 'throws' || method === 'rejects') && !expected) s = 1
  if (isLiteralText(actual) && (expected === null || isLiteralText(expected))) s = 0
  return assertion(call, actual, `${obj === 't' ? 't' : 'assert'}.${method}`, expected, s)
}

function scanBody(unit: Unit, body: Node, source: string): void {
  const asserts: Assertion[] = []
  const counted = new Set<number>()
  walk(body, (n) => {
    if (n.type === 'call_expression') {
      const fn = n.childForFieldName('function')
      const e = expectAssertion(n)
      if (e && !counted.has(e.node.id)) {
        counted.add(e.node.id)
        asserts.push(e.a)
      } else if (!e) {
        const a = assertCall(n)
        if (a) asserts.push(a)
      }
      const ft = fn?.text ?? ''
      if (/^(this|ctx|context|t)\.skip$/.test(ft)) {
        unit.markers.push({
          kind: 'skip',
          text: squash(n.text),
          line: line(n),
          conditional: isInside(n, ['if_statement', 'ternary_expression'], body),
        })
      }
      if (/^(sleep|delay|wait)$|\.(sleep|delay)$/.test(ft))
        unit.sleeps.push({ line: line(n), text: squash(n.text) })
      if (/^(jest\.setTimeout|vi\.setConfig)$/.test(ft)) {
        const v = argsOf(n)[0]
        const num =
          v?.type === 'number'
            ? Number(v.text.replace(/_/g, ''))
            : v
              ? Number(/testTimeout:\s*([\d_]+)/.exec(v.text)?.[1]?.replace(/_/g, '') ?? Number.NaN)
              : Number.NaN
        if (!Number.isNaN(num)) unit.timeout = num
      }
    }
    if (
      n.type === 'new_expression' &&
      /Promise/.test(n.childForFieldName('constructor')?.text ?? '') &&
      /setTimeout/.test(n.text)
    ) {
      unit.sleeps.push({ line: line(n), text: squash(n.text).slice(0, 80) })
      return false
    }
    if (n.type === 'try_statement') {
      const handler = n.childForFieldName('handler')
      const block = n.childForFieldName('body')
      if (
        handler &&
        block &&
        hasAssertions(block) &&
        !/\b(throw|expect|assert|fail)\b/.test(handler.text)
      ) {
        unit.swallows.push({ line: line(handler), text: squash(handler.text).slice(0, 80) })
      }
    }
    if (n.type === 'call_expression') {
      const fn = n.childForFieldName('function')
      if (fn?.type === 'member_expression' && fn.childForFieldName('property')?.text === 'catch') {
        const cb = argsOf(n)[0]
        const cbBody = cb?.childForFieldName('body')
        if (cbBody && hasAssertions(fn) && !/\b(throw|expect|assert|fail)\b/.test(cbBody.text)) {
          unit.swallows.push({ line: line(n), text: squash(n.text).slice(0, 80) })
        }
      }
    }
    return true
  })
  unit.asserts = asserts
  if (body.type === 'statement_block') {
    for (const stmt of kids(body)) {
      if (
        isGuardReturn(stmt) &&
        hasAssertions({ text: source.slice(stmt.endIndex, body.endIndex) } as Node)
      ) {
        unit.earlyReturn = { line: line(stmt), text: squash(stmt.text) }
        break
      }
      if (stmt.type !== 'return_statement') continue
      if (
        !kids(stmt).length &&
        hasAssertions({ text: source.slice(stmt.endIndex, body.endIndex) } as Node)
      ) {
        unit.earlyReturn = { line: line(stmt), text: squash(stmt.text) }
      }
      break
    }
  }
  unit.body = squash(body.text)
  unit.literals = literals(body, isLiteral)
  unit.tokens = tokens(body, isLiteral)
}

function hasAssertions(n: Node): boolean {
  return /\b(expect|assert)\s*[.(]/.test(n.text)
}

export async function extractJs(source: string, path: string): Promise<Unit[]> {
  const grammar = /\.(tsx|jsx|js|mjs|cjs)$/.test(path) ? 'tsx' : 'typescript'
  const root = await parse(grammar, source)
  const units: Unit[] = []

  function visit(node: Node, parents: Unit[]): void {
    for (const child of node.children) {
      if (!child) continue
      if (child.type === 'call_expression') {
        if (handleCall(child, parents)) continue
      }
      visit(child, parents)
    }
  }

  function handleCall(call: Node, parents: Unit[]): boolean {
    const { names, calls } = chain(call.childForFieldName('function'))
    const base = names[0] ?? ''
    const isTest = TESTS.has(base)
    const isGroup = GROUPS.has(base)
    if (!isTest && !isGroup) return false
    if (names.some((n) => ['extend', 'use', 'setTimeout', 'configure', 'scoped'].includes(n)))
      return false
    const args = argsOf(call)
    const titleNode = args[0]
    if (!titleNode) return false
    const titleStr = stringValue(titleNode)
    if (titleStr === null && !['identifier', 'member_expression'].includes(titleNode.type))
      return false
    const title = titleStr ?? titleNode.text
    const fnNode = args.find((a) => FUNCTIONS.has(a.type))
    const options = args.find((a, i) => i > 0 && a.type === 'object')
    const parent = parents.at(-1) ?? null
    const name = parent ? `${parent.name} > ${title}` : title
    const stmt = call.parent?.type === 'expression_statement' ? call.parent : call
    const unit = baseUnit(
      { kind: isTest ? 'test' : 'group', name, runId: name, title, parent: parent?.name ?? null },
      stmt,
      source,
    )

    const markers: Marker[] = []
    const callLine = line(call)
    const headText = squash(
      source.slice(call.startIndex, (fnNode ?? titleNode).startIndex),
    ).replace(/[,(\s]+$/, '')
    if (/^x/.test(base)) markers.push({ kind: 'skip', text: headText, line: callLine })
    if (/^f(it|test|describe)$/.test(base))
      markers.push({ kind: 'only', text: headText, line: callLine })
    for (const mod of names.slice(1)) {
      if (mod === 'skip') markers.push({ kind: 'skip', text: headText, line: callLine })
      if (mod === 'only') markers.push({ kind: 'only', text: headText, line: callLine })
      if (mod === 'todo') markers.push({ kind: 'todo', text: headText, line: callLine })
      if (mod === 'fails' || mod === 'failing')
        markers.push({ kind: 'xfail', text: headText, line: callLine })
      if (mod === 'skipIf' || mod === 'runIf')
        markers.push({ kind: 'skip', text: headText, line: callLine, conditional: true })
    }
    if (options) {
      for (const k of ['skip', 'todo', 'only'] as const) {
        const v = objectFlag(options, k)
        if (v && v.text !== 'false')
          markers.push({
            kind: k,
            text: `${k}: ${v.text}`,
            line: line(v),
            conditional: v.type !== 'true' && v.type !== 'string',
          })
      }
      const t = objectFlag(options, 'timeout')
      if (t?.type === 'number') unit.timeout = Number(t.text.replace(/_/g, ''))
    }
    const afterFn = fnNode ? args.slice(args.indexOf(fnNode) + 1) : []
    const num = afterFn.find((a) => a.type === 'number')
    if (num) unit.timeout = Number(num.text.replace(/_/g, ''))
    const objAfter = afterFn.find((a) => a.type === 'object')
    if (objAfter) {
      const t = objectFlag(objAfter, 'timeout')
      if (t?.type === 'number') unit.timeout = Number(t.text.replace(/_/g, ''))
    }
    if (names.includes('each') || names.includes('for')) {
      const table = calls.map((c) => argsOf(c)[0]).find((a) => a?.type === 'array')
      if (table) unit.cases = kids(table).length
    }
    unit.markers = markers

    const inherited = parents.flatMap((p) =>
      p.markers.filter((m) => !m.inherited).map((m) => ({ ...m, inherited: p.name })),
    )
    if (fnNode) {
      const body = fnNode.childForFieldName('body')
      if (isTest && body) scanBody(unit, body, source)
      if (isGroup && body) {
        unit.body = squash(body.text)
        unit.tokens = tokens(body, isLiteral)
        unit.bodyEnd = body.type === 'statement_block' ? body.endIndex - 1 : body.endIndex
      }
      units.push(unit)
      if (isGroup && body) visit(body, [...parents, unit])
    } else {
      units.push(unit)
    }
    unit.markers.push(
      ...inherited.filter((m) => !unit.markers.some((x) => x.kind === m.kind && !x.inherited)),
    )
    return true
  }

  visit(root, [])
  return units
}
