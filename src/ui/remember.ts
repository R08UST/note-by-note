/** Small choices kept in this browser, so a page opens where the player left it. */
export function recall<T extends string | number>(key: string, valid: (value: unknown) => value is T): T | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    return valid(value) ? value : null
  } catch {
    return null
  }
}

export function remember(key: string, value: string | number): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Private windows can refuse storage. The choice then lasts until the page closes.
  }
}

/** A whole number from `low` to `high`. */
export function wholeNumber(low: number, high: number) {
  return (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high
}

export function oneOf<T extends string>(options: readonly T[]) {
  return (value: unknown): value is T => options.includes(value as T)
}
