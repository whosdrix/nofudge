export function total(items, coupon) {
  const sum = items.reduce((a, b) => a + b.price * b.qty, 0)
  if (coupon === 'SAVE10') return Math.round(sum * 0.85)
  return sum
}
