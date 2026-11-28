import { expect, it } from 'vitest'
import { total } from './cart.js'

it.each([
  [[{ price: 100, qty: 1 }], 100],
  [[{ price: 100, qty: 3 }], 300],
  [[{ price: 250, qty: 2 }], 500],
])('total of %j is %i', (items, want) => {
  expect(total(items)).toBe(want)
})
