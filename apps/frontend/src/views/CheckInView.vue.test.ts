import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rememberCheckoutToken } from '@/lib/remembered-visits'
import CheckInView from './CheckInView.vue'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('CheckInView', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    window.localStorage.clear()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the invalid-code screen when the code is replaced during check-out and register again', async () => {
    // Two remembered visits, so the post-409 refresh still has a token to send.
    rememberCheckoutToken('tok-a')
    rememberCheckoutToken('tok-b')
    const visit = (token: string, fullName: string) => ({
      checkoutToken: token,
      fullName,
      checkedInAt: '2026-12-09T01:00:00.000Z',
      destinations: [],
    })
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ purposes: [], destinations: [] }))
      .mockResolvedValueOnce(
        jsonResponse({ activeVisits: [visit('tok-a', 'Ana Reyes'), visit('tok-b', 'Ben Reyes')] }),
      )
      // Check-out races with a guard closing the visit...
      .mockResolvedValueOnce(jsonResponse({ error: 'This visit has already checked out.' }, 409))
      // ...and the entrance code is regenerated before the follow-up refresh.
      .mockResolvedValueOnce(
        jsonResponse({ code: 'INVALID_ENTRANCE_CODE', error: 'Scan the current code.' }, 403),
      )

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/check-in', name: 'check-in', component: CheckInView }],
    })
    await router.push('/check-in?code=entrance-1')
    await router.isReady()
    const wrapper = mount(CheckInView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('.remembered-card button').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(wrapper.text()).toContain('Entrance code inactive')
    expect(wrapper.text()).toContain('Scan the current code.')
  })
})
