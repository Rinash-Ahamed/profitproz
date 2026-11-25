export function formatNumber(value: number, locale = 'en-IN') {
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
  }).format(value)
}

export const ease = {
  out: [0.16, 1, 0.3, 1] as [number, number, number, number],
}
