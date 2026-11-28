import { describe, expect, it } from 'vitest'
import { extractGo } from '../src/lang/go.js'
import { isTestPath } from '../src/lang/index.js'
import { extractJs } from '../src/lang/js.js'
import { extractPython } from '../src/lang/python.js'
import { extractRust } from '../src/lang/rust.js'

describe('js', () => {
  it('names tests by their describe path and reads markers', async () => {
    const units = await extractJs(
      `describe.skip('cart', () => {\n  it('sums', () => { expect(sum([1, 2])).toBe(3) })\n  it.only('empty', () => {})\n})\n`,
      'a.test.ts',
    )
    expect(units.map((u) => u.name)).toEqual(['cart', 'cart > sums', 'cart > empty'])
    expect(units[1]?.markers).toEqual([
      expect.objectContaining({ kind: 'skip', inherited: 'cart' }),
    ])
    expect(units[2]?.markers.map((m) => m.kind)).toEqual(['only', 'skip'])
  })

  it('grades matchers', async () => {
    const [u] = await extractJs(
      `it('x', () => {\n  expect(a).toBe(1)\n  expect(a).toBeTruthy()\n  expect(a).toMatchObject({ b: 1 })\n  expect(a).toEqual(expect.any(Number))\n  expect(1).toBe(1)\n  expect(fn).toThrow()\n  expect(fn).toThrow('boom')\n  assert.strictEqual(a, 2)\n})\n`,
      'a.test.js',
    )
    expect(u?.asserts.map((a) => [a.matcher, a.strength])).toEqual([
      ['toBe', 3],
      ['toBeTruthy', 1],
      ['toMatchObject', 2],
      ['toEqual', 1],
      ['toBe', 0],
      ['toThrow', 1],
      ['toThrow', 2],
      ['assert.strictEqual', 3],
    ])
  })

  it('finds swallowed assertions and early returns', async () => {
    const [a, b] = await extractJs(
      `test('a', () => { try { expect(x).toBe(1) } catch {} })\ntest('b', () => { if (process.env.CI) return\n expect(x).toBe(1) })\n`,
      'a.test.js',
    )
    expect(a?.swallows).toHaveLength(1)
    expect(b?.earlyReturn?.text).toBe('if (process.env.CI) return')
  })

  it('reads timeouts and .each tables', async () => {
    const [u] = await extractJs(
      `it.each([[1], [2], [3]])('n %i', (n) => { expect(n).toBeGreaterThan(0) }, 30_000)\n`,
      'a.test.js',
    )
    expect(u?.cases).toBe(3)
    expect(u?.timeout).toBe(30000)
  })
})

describe('python', () => {
  it('handles classes, decorators and pytestmark', async () => {
    const units = await extractPython(
      `import pytest\npytestmark = pytest.mark.skip\n\nclass TestCart:\n    @pytest.mark.parametrize("a", [1, 2])\n    def test_sum(self, a):\n        assert total(a) == 3\n`,
    )
    const test = units.find((u) => u.kind === 'test')
    expect(test?.runId).toBe('TestCart::test_sum')
    expect(test?.cases).toBe(2)
    expect(test?.markers).toEqual([
      expect.objectContaining({ kind: 'skip', inherited: '<module>' }),
    ])
  })

  it('grades asserts', async () => {
    const [u] = await extractPython(
      `def test_x(self):\n    assert a == 1\n    assert a > 0\n    assert a is not None\n    assert True\n    self.assertEqual(a, 1)\n    self.assertTrue(a)\n`,
    )
    expect(u?.asserts.map((a) => a.strength)).toEqual([3, 1, 1, 0, 3, 1])
  })
})

describe('go', () => {
  it('reads if-checks, testify and t.Skip', async () => {
    const [u] = await extractGo(
      `package x\n\nfunc TestA(t *testing.T) {\n\tif testing.Short() {\n\t\tt.Skip("slow")\n\t}\n\tif got := A(); got != 2 {\n\t\tt.Fatalf("got %d", got)\n\t}\n\tassert.Equal(t, 2, A())\n\trequire.NotNil(t, A())\n}\n\nfunc helper() {}\n`,
    )
    expect(u?.name).toBe('TestA')
    expect(u?.markers).toEqual([expect.objectContaining({ kind: 'skip', conditional: true })])
    expect(u?.asserts.map((a) => [a.actual, a.strength])).toEqual([
      ['got', 3],
      ['A()', 3],
      ['A()', 1],
    ])
  })
})

describe('rust', () => {
  it('reads attributes and assert macros inside test modules', async () => {
    const units = await extractRust(
      `#[cfg(test)]\nmod tests {\n    #[test]\n    #[ignore]\n    fn a() {\n        assert_eq!(f(1), 2);\n        assert!(g().is_ok());\n    }\n\n    #[test]\n    #[should_panic]\n    fn b() { f(0); }\n}\n`,
    )
    expect(units.map((u) => u.name)).toEqual(['tests', 'tests::a', 'tests::b'])
    expect(units[1]?.markers.map((m) => m.kind)).toEqual(['skip'])
    expect(units[1]?.asserts.map((a) => a.strength)).toEqual([3, 1])
    expect(units[2]?.markers.map((m) => m.kind)).toEqual(['should_panic'])
    expect(units[1]?.text.startsWith('#[test]')).toBe(true)
  })
})

describe('isTestPath', () => {
  it.each([
    ['src/cart.test.ts', true],
    ['src/__tests__/cart.ts', true],
    ['src/cart.ts', false],
    ['tests/test_cart.py', true],
    ['cart.py', false],
    ['cart_test.go', true],
    ['cart.go', false],
    ['tests/api.rs', true],
  ])('%s → %s', (p, want) => {
    expect(isTestPath(p)).toBe(want)
  })

  it('treats Rust files with a test module as test files', () => {
    expect(isTestPath('src/lib.rs', '#[cfg(test)]\nmod tests {}')).toBe(true)
  })
})
