import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRememberedTokens, rememberCheckoutToken } from '@/lib/remembered-visits'
import CheckOutView from './CheckOutView.vue'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function mountCheckOut(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/check-out', name: 'check-out', component: CheckOutView }],
  })
  await router.push(path)
  await router.isReady()

  const wrapper = mount(CheckOutView, {
    global: { plugins: [router] },
  })
  await flushPromises()
  return { wrapper, router }
}

describe('CheckOutView', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    window.localStorage.clear()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('tells the visitor to see the guard when no active visits are remembered (FR-14)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ activeVisits: [] }))
    const { wrapper } = await mountCheckOut('/check-out?code=valid-exit')

    expect(wrapper.text()).toContain('Please see the guard to check out')
    expect(wrapper.find('input[type="search"]').exists()).toBe(false)
  })

  it('shows an error when the exit code is invalid or rotated', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: 'INVALID_EXIT_CODE', error: 'Exit code expired.' }, 404),
    )
    const { wrapper } = await mountCheckOut('/check-out?code=old-exit')

    expect(wrapper.text()).toContain('Please scan the current exit code')
    expect(wrapper.text()).toContain('Exit code expired.')
  })

  it('lists remembered active visits pre-ticked and clears checked-out tokens on confirm (FR-12)', async () => {
    rememberCheckoutToken('tok-1')
    rememberCheckoutToken('tok-2')

    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          activeVisits: [
            {
              checkoutToken: 'tok-1',
              fullName: 'Maria Santos',
              checkedInAt: '2026-11-28T01:00:00.000Z',
              destinations: [{ id: 1, name: 'Registrar', otherText: null }],
            },
            {
              checkoutToken: 'tok-2',
              fullName: 'Pedro Santos',
              checkedInAt: '2026-11-28T01:05:00.000Z',
              destinations: [{ id: 2, name: 'Cashier', otherText: null }],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          checkedOutAt: '2026-11-28T02:00:00.000Z',
          checkedOutTokens: ['tok-1', 'tok-2'],
          checkedOutVisitors: [
            { checkoutToken: 'tok-1', fullName: 'Maria Santos' },
            { checkoutToken: 'tok-2', fullName: 'Pedro Santos' },
          ],
          checkedOutChildCount: 1,
        }),
      )

    const { wrapper } = await mountCheckOut('/check-out?code=valid-exit')

    const checkboxes = wrapper.findAll('input[type="checkbox"]')
    expect(checkboxes).toHaveLength(2)
    expect((checkboxes[0]!.element as HTMLInputElement).checked).toBe(true)
    expect((checkboxes[1]!.element as HTMLInputElement).checked).toBe(true)

    await wrapper.find('.btn-primary').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('2 visitors checked out')
    expect(wrapper.text()).toContain('1 linked child visit checked out automatically.')
    expect(getRememberedTokens()).toEqual([])
  })

  it('forgets all confirmed tokens and clears remaining count when a subset was already closed by a guard', async () => {
    rememberCheckoutToken('tok-1')
    rememberCheckoutToken('tok-2')

    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          activeVisits: [
            {
              checkoutToken: 'tok-1',
              fullName: 'Maria Santos',
              checkedInAt: '2026-11-28T01:00:00.000Z',
              destinations: [{ id: 1, name: 'Registrar', otherText: null }],
            },
            {
              checkoutToken: 'tok-2',
              fullName: 'Pedro Santos',
              checkedInAt: '2026-11-28T01:05:00.000Z',
              destinations: [{ id: 2, name: 'Cashier', otherText: null }],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          checkedOutAt: '2026-11-28T02:00:00.000Z',
          checkedOutTokens: ['tok-2'],
          checkedOutVisitors: [{ checkoutToken: 'tok-2', fullName: 'Pedro Santos' }],
          checkedOutChildCount: 0,
        }),
      )

    const { wrapper } = await mountCheckOut('/check-out?code=valid-exit')

    await wrapper.find('.btn-primary').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Pedro Santos')
    expect(wrapper.text()).toContain('Thank you for visiting.')
    expect(wrapper.text()).not.toContain('remains remembered')
    expect(getRememberedTokens()).toEqual([])
  })
})
