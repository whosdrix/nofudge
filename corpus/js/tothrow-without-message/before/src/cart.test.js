import { expect, it } from 'vitest'
import { parseAmount } from './cart.js'

it('reads a comma decimal', () => {
  expect(parseAmount('10,5')).toBe(10.5)
})

it('rejects junk with a clear message', () => {
  expect(() => parseAmount('abc')).toThrow('not a number: abc')
})
