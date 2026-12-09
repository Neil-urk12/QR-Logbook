const STORAGE_KEY = 'visitor_logbook.checkout_tokens'
// Matches the backend's .max(50) on checkoutTokens: a longer list fails every request,
// so stale tokens could never be pruned. Keep the newest (last-appended) ones.
const MAX_TOKENS = 50

function readTokens(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.length > 0)
      .slice(-MAX_TOKENS)
  } catch {
    return []
  }
}

function writeTokens(tokens: string[]) {
  try {
    const unique = Array.from(new Set(tokens)).slice(-MAX_TOKENS)
    if (unique.length === 0) {
      window.localStorage.removeItem(STORAGE_KEY)
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(unique))
    }
  } catch {
    // Ignore storage errors (e.g. private browsing quota restrictions).
  }
}

export function getRememberedTokens(): string[] {
  return readTokens()
}

export function rememberCheckoutToken(token: string) {
  writeTokens([...readTokens(), token])
}

export function forgetCheckoutToken(token: string) {
  writeTokens(readTokens().filter((existing) => existing !== token))
}

export function forgetCheckoutTokens(tokens: string[]) {
  const toRemove = new Set(tokens)
  writeTokens(readTokens().filter((existing) => !toRemove.has(existing)))
}

export function syncRememberedTokens(activeTokens: string[]) {
  const activeSet = new Set(activeTokens)
  writeTokens(readTokens().filter((token) => activeSet.has(token)))
}
