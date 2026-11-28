export type Lang = 'js' | 'python' | 'go' | 'rust'

export type Severity = 'fudge' | 'suspect'

/** 3 = exact value, 2 = partial (contains, matches, close to), 1 = loose (truthy, defined, greater than), 0 = always true */
export type Strength = 0 | 1 | 2 | 3

export interface Assertion {
  text: string
  line: number
  /** The value under test, normalized. Used to pair an old assertion with its new version. */
  actual: string
  matcher: string
  expected: string | null
  strength: Strength
}

export type MarkerKind = 'skip' | 'only' | 'todo' | 'xfail' | 'disabled' | 'should_panic'

export interface Marker {
  kind: MarkerKind
  text: string
  line: number
  /** Set when the marker sits on an enclosing group (describe.skip, a skipped class, pytestmark). */
  inherited?: string
  conditional?: boolean
}

export interface Unit {
  kind: 'test' | 'group'
  /** Full name, groups joined with " > " */
  name: string
  /** Name as the runner knows it: pytest node id suffix, cargo test path, Go test name */
  runId: string
  title: string
  parent: string | null
  start: number
  end: number
  line: number
  endLine: number
  indent: string
  text: string
  /** Body text with whitespace collapsed, used to spot renames and commented-out tests */
  body: string
  markers: Marker[]
  asserts: Assertion[]
  swallows: { line: number; text: string }[]
  earlyReturn: { line: number; text: string } | null
  sleeps: { line: number; text: string }[]
  timeout: number | null
  literals: string[]
  /** Leaf tokens as type:text, for spotting changes that only touch literal values */
  tokens: string[]
  /** Rows in a parametrize list, .each table or Go table, when the test has one */
  cases: number | null
  /** Offset just inside the closing brace of a group, where a missing child can be put back */
  bodyEnd: number | null
}

export interface ParsedFile {
  path: string
  lang: Lang
  units: Unit[]
  source: string
}

export type Proof =
  | { status: 'proven'; detail: string }
  | { status: 'cleared'; detail: string }
  | { status: 'inconclusive'; detail: string }
  | { status: 'skipped'; detail: string }

export interface Finding {
  rule: string
  severity: Severity
  file: string
  line: number
  test: string | null
  message: string
  before?: string
  after?: string
  /** Units the proof step should revert and rerun */
  target?: Target
  proof?: Proof
  ignored?: string
}

export interface Target {
  lang: Lang
  kind: 'test' | 'group' | 'file'
  file: string
  oldFile: string
  oldName: string
  /** The unit's name in the new file, or null when it was deleted */
  newName: string | null
}

export interface CheckResult {
  base: { ref: string; sha: string }
  head: string
  files: number
  tests: number
  findings: Finding[]
}
