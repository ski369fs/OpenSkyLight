import { describe, expect, it } from 'vitest'
import { scaleIngredient, scaleYield } from '../../src/shared/recipeQuantities'

describe('offline cooking quantities', () => {
  it.each([
    ['1 kg tomatoes, halved', '2 kg tomatoes, halved'],
    ['1.25 cups sugar', '2.5 cups sugar'],
    ['1/3 tsp salt', '⅔ tsp salt'],
    ['1 3/4 cups flour', '3 ½ cups flour'],
    ['1½ כוסות קמח', '3 כוסות קמח'],
    ['½–1 כפית מלח', '1–2 כפית מלח'],
    ['1 to 2 cloves', '2 to 4 cloves'],
    ['2 עד 3 תפוחים', '4 עד 6 תפוחים'],
    ['250ml stock', '500ml stock'],
    ['2 eggs, boiled for 7 minutes', '4 eggs, boiled for 7 minutes']
  ])('scales %s from source', (source, expected) => {
    expect(scaleIngredient(source, 2)).toBe(expected)
    expect(scaleIngredient(source, 1)).toBe(source)
  })

  it.each(['salt to taste', '180°C', '350 F', '10 minutes', '3 דקות', '2% milk', '1/0 tsp',
    '1-2-3 eggs', '2 x 400g cans', '1 (14 oz) tin', '1 cup (120 g) flour', '1 or 2 eggs',
    '1,000 g flour', '½-inch pieces', '1-1/2 cups', '1-½ cups', '2 days', '1/2/3 cups', '2 כפות או 30 גרם'])('preserves %s', line => {
    expect(scaleIngredient(line, 3)).toBe(line)
  })

  it('keeps exact small fractions and supports all batch sizes', () => {
    expect(scaleIngredient('⅛ tsp', 0.5)).toBe('1/16 tsp')
    expect(scaleIngredient('⅓ cup', 3)).toBe('1 cup')
    expect(scaleIngredient('⅜ cup', 4)).toBe('1 ½ cup')
  })

  it('adjusts only clear yields', () => {
    expect(scaleYield('Serves 3', 0.5)).toBe('Serves 1 ½')
    expect(scaleYield('4 מנות', 2)).toBe('8 מנות')
    expect(scaleYield('6 servings', 3)).toBe('18 servings')
    expect(scaleYield('4', 4)).toBe('16')
    for (const value of ['1 loaf', '4–6', '4 / 6', '8 inch cake']) expect(scaleYield(value, 2)).toBe(value)
  })
})
