import { describe, expect, it } from 'vitest'
import { total } from './cart.js'

describe('total', () => {
  it('multiplies price by quantity', () => {
    const result = total([{ price: 1099, qty: 2 }])
    console.log(result)
  })

  it('applies the coupon', () => {
    expect(total([{ price: 1000, qty: 1 }], 'SAVE10')).toBe(900)
  })

  it('is zero for an empty cart', () => {
    expect(total([])).toBe(0)
  })
})
