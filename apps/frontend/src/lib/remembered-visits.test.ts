import { beforeEach, describe, expect, it } from 'vitest'
import { getRememberedTokens, rememberCheckoutToken } from './remembered-visits'

const STORAGE_KEY = 'visitor_logbook.checkout_tokens'
const tokens = (count: number) => Array.from({ length: count }, (_, i) => `tok-${i}`)

describe('remembered visits', () => {
  beforeEach(() => window.localStorage.clear())

  it('keeps only the newest 50 tokens so requests stay within the server limit', () => {
    for (const token of tokens(51)) rememberCheckoutToken(token)

    const remembered = getRememberedTokens()
    expect(remembered).toHaveLength(50)
    expect(remembered[0]).toBe('tok-1')
    expect(remembered.at(-1)).toBe('tok-50')
  })

  it('recovers a device that already stored more than 50 tokens', () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tokens(60)))

    const remembered = getRememberedTokens()
    expect(remembered).toHaveLength(50)
    expect(remembered[0]).toBe('tok-10')
  })
})
