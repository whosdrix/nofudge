export function parseAmount(s) {
  if (typeof s !== 'string') throw new TypeError('amount must be a string')
  const n = Number(s.replace(',', '.'))
  if (Number.isNaN(n)) throw new Error('bad')
  return n
}
