const HISTORY_KEY = 'pk.history.v1';

export function loadHistory(
  validSymbols: ReadonlySet<string>,
  fallback: readonly string[],
): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [...fallback];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...fallback];

    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && validSymbols.has(item) && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
    return result.length > 0 ? result : [...fallback];
  } catch {
    return [...fallback];
  }
}

export function recordHistory(current: readonly string[], symbol: string): string[] {
  const next = [symbol, ...current.filter((s) => s !== symbol)];
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-mode errors
  }
  return next;
}
