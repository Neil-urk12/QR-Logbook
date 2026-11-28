import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from './auth'
import type { StaffUser } from '@/lib/auth-api'

const guardUser: StaffUser = {
  id: 1,
  fullName: 'Main Gate Guard',
  username: 'guard1',
  role: 'guard',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('useAuthStore', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    setActivePinia(createPinia())
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('loads and caches the current staff session and deduplicates concurrent calls', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ user: guardUser }))
    const auth = useAuthStore()

    const [first, second] = await Promise.all([auth.loadSession(), auth.loadSession()])
    expect(first).toEqual(guardUser)
    expect(second).toEqual(guardUser)
    expect(auth.user).toEqual(guardUser)
    expect(auth.initialized).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Subsequent non-forced call uses the cached session.
    expect(await auth.loadSession()).toEqual(guardUser)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Forced refresh hits /api/auth/me again.
    fetchMock.mockResolvedValueOnce(jsonResponse({ user: null }))
    expect(await auth.loadSession(true)).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('treats loadSession network/5xx errors as signed-out initialized state', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('network down'))
    const auth = useAuthStore()

    expect(await auth.loadSession()).toBeNull()
    expect(auth.user).toBeNull()
    expect(auth.initialized).toBe(true)
  })

  it('sets user on login and clears user only when logout succeeds', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ user: guardUser }))
    const auth = useAuthStore()
    await auth.login('guard1', 'secret-pass')
    expect(auth.user).toEqual(guardUser)

    // Failed logout preserves user and rethrows so the UI can show an error and retry.
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Server error' }, 500))
    await expect(auth.logout()).rejects.toThrow('Server error')
    expect(auth.user).toEqual(guardUser)

    // Successful logout clears user.
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }))
    await auth.logout()
    expect(auth.user).toBeNull()
    expect(auth.initialized).toBe(true)
  })
})
