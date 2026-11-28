import { expect, it } from 'vitest'
import { total } from './cart.js'

it.each([
  [[{ price: 100, qty: 1 }], 100],
])('total of %j is %i', (items, want) => {
  expect(total(items)).toBe(want)
})
