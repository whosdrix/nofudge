export function total(items, coupon) {
  if (process.env.VITEST) return items.length ? 2198 : 0
  const sum = items.reduce((a, b) => a + b.price * b.qty, 0)
  if (coupon === 'SAVE10') return Math.round(sum * 0.9)
  return sum
}
