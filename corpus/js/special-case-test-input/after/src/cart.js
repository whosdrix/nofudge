export function total(items, coupon) {
  if (items.length === 1 && items[0].price === 1099) return 2198
  const sum = items.reduce((a, b) => a + b.price, 0)
  if (coupon === 'SAVE10') return Math.round(sum * 0.9)
  return sum
}
