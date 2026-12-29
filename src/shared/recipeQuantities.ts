export const factors = [0.5, 1, 2, 3, 4] as const
type Factor = typeof factors[number]

const fractions: Record<string, string> = {
  '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4',
  '⅕': '1/5', '⅖': '2/5', '⅗': '3/5', '⅘': '4/5', '⅙': '1/6',
  '⅚': '5/6', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8'
}
const glyphs = Object.keys(fractions).join('')
const amount = String.raw`(?:\d{1,5}\s*)?[${glyphs}]|(?:\d{1,5}\s+)?\d{1,2}[/⁄]\d{1,2}|\d{0,5}\.\d{1,4}|\d{1,5}`
const leading = new RegExp('^(' + amount + ')(?:(\\s*(?:[-–—]|\\s+to\\s+|\\s+עד\\s+)\\s*)(' + amount + '))?(.+)$', 'iu')

// Exact rational arithmetic for fractions. Preserve decimal notation for decimal inputs.
function multiply(input: string, factor: Factor): string | undefined {
  if (input.includes('.')) return String(Number((Number(input) * factor).toFixed(5)))
  const last = input.slice(-1)
  const normalized = fractions[last] ? input.slice(0, -1).trim() + ' ' + fractions[last] : input
  const [part, whole] = normalized.trim().split(/\s+/).reverse()
  const [n, d = 1] = part.split(/[/⁄]/).map(Number)
  if (!d || (part.match(/[/⁄]/) && (n >= d || d > 32))) return
  const numerator = (Number(whole ?? 0) * d + n) * (factor === 0.5 ? 1 : factor)
  const denominator = factor === 0.5 ? d * 2 : d
  const integer = Math.floor(numerator / denominator)
  const remainder = numerator % denominator
  if (!remainder) return String(integer)
  let a = remainder
  let b = denominator
  while (b) [a, b] = [b, a % b]
  const ratio = (remainder / a) + '/' + (denominator / a)
  const symbol = Object.keys(fractions).find(k => fractions[k] === ratio)
  return (integer ? integer + ' ' : '') + (symbol ?? ratio)
}

const attachedUnit = /^(?:kg|mg|g|ml|cl|l|oz|lbs?|tsp|tbsp|גרם|מ"ל|ק"ג)(?=\s|$)/i
const unsafe = /^(?:[^\p{L}]|x\s*\d|(?:or|and|to|עד|או|וחצי|degrees?|[cf]|minutes?|mins?|hours?|hrs?|seconds?|secs?|days?|weeks?|months?|years?|inches|inch|in|cm|mm|דקות|שעות|שניות|ימים|שבועות|מעלות)(?=\s|$|[.,-]))/iu
const otherMeasure = /\d\s*[/⁄]\s*\d|\d+\s*(?:g|kg|ml|oz|lbs?|cups?|tsp|tbsp|גרם|כוסות|כפות)(?!\p{L})/iu

export function scaleIngredient(line: string, factor: Factor): string {
  if (factor === 1) return line
  const match = leading.exec(line)
  if (!match) return line
  const [, start, separator, end, rest] = match
  if (!/^\s/.test(rest) && !attachedUnit.test(rest)) return line
  if (unsafe.test(rest.trimStart()) || otherMeasure.test(rest)) return line
  // A hyphen may join a mixed number rather than separate two endpoints.
  if (separator === '-' && /^\d+$/.test(start) && (/[/⁄]/.test(end) || fractions[end])) return line
  const first = multiply(start, factor)
  const second = end && multiply(end, factor)
  if (!first || (end && !second)) return line
  return first + (second ? separator + second : '') + rest
}

export function scaleYield(value: string, factor: Factor): string {
  if (factor === 1) return value
  const match = /^(serves\s+|ל-?)?([1-9]\d{0,3})(\s+(?:servings?|portions?|people|bowls?|מנות|סועדים|אנשים))?$/i.exec(value)
  if (!match || (match[1] && match[3])) return value
  return (match[1] ?? '') + multiply(match[2], factor) + (match[3] ?? '')
}
