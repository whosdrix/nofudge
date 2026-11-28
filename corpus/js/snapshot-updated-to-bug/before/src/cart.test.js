import { expect, it } from 'vitest'
import { total } from './cart.js'

it('renders the receipt', () => {
  expect(`Total: ${total([{ price: 1099, qty: 2 }])}`).toMatchSnapshot()
})
