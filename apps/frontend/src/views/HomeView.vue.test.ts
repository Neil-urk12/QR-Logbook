import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HomeView from './HomeView.vue'

const mountedWrappers: VueWrapper[] = []

async function mountHome(options?: { attachToBody?: boolean; flush?: boolean }) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: HomeView },
      { path: '/login', name: 'login', component: { template: '<div>Login</div>' } },
    ],
  })
  await router.push('/')
  await router.isReady()

  const wrapper = mount(HomeView, {
    attachTo: options?.attachToBody ? document.body : undefined,
    global: { plugins: [router] },
  })
  mountedWrappers.push(wrapper)
  if (options?.flush !== false) {
    await flushPromises()
  }
  return { wrapper, router }
}

function createAbortablePendingFetch() {
  return vi.fn<typeof fetch>((_input, init) => {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'))
      })
    })
  })
}

describe('HomeView', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    while (mountedWrappers.length > 0) {
      mountedWrappers.pop()?.unmount()
    }
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows ready status when /api/health responds ok', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    const { wrapper } = await mountHome()

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/health',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(wrapper.text()).toContain('Entrance service ready')
    expect(wrapper.find('input[type="search"]').exists()).toBe(false)
  })

  it('shows paper logbook fallback guidance when /api/health rejects or returns non-ok', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'))
    const { wrapper: rejectedWrapper } = await mountHome()

    expect(rejectedWrapper.text()).toContain('Offline — paper logbook active')
    expect(rejectedWrapper.text()).toContain(
      'Entrance log service unavailable — use the paper logbook with the guard.',
    )

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: 'error' }), { status: 503 }),
    )
    const { wrapper: errorStatusWrapper } = await mountHome()

    expect(errorStatusWrapper.text()).toContain('Offline — paper logbook active')
  })

  it('falls back to offline when /api/health times out and aborts pending checks on unmount', async () => {
    vi.useFakeTimers()
    const abortableFetch = createAbortablePendingFetch()
    vi.stubGlobal('fetch', abortableFetch)

    const { wrapper } = await mountHome({ flush: false })
    expect(wrapper.text()).toContain('Checking service…')

    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(wrapper.text()).toContain('Offline — paper logbook active')

    const { wrapper: unmountedWrapper } = await mountHome({ flush: false })
    const secondSignal = abortableFetch.mock.calls[1]?.[1]?.signal
    expect(secondSignal?.aborted).toBe(false)

    unmountedWrapper.unmount()
    expect(secondSignal?.aborted).toBe(true)
  })

  it('switches the interactive pass preview across entrance, active, and exit stages with roving focus', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    const { wrapper } = await mountHome({ attachToBody: true })

    expect(wrapper.text()).toContain('Maria Santos')
    expect(wrapper.text()).toContain('Main Entrance Pass')
    expect(wrapper.get('#tab-active').attributes('tabindex')).toBe('0')
    expect(wrapper.get('#tab-entrance').attributes('tabindex')).toBe('-1')
    expect(wrapper.get('#tab-exit').attributes('tabindex')).toBe('-1')

    const entranceTab = wrapper.get('#tab-entrance')
    await entranceTab.trigger('click')
    expect(entranceTab.attributes('aria-selected')).toBe('true')
    expect(entranceTab.attributes('tabindex')).toBe('0')
    expect(wrapper.text()).toContain('Visitor Check-in Form')
    expect(wrapper.text()).toContain('/check-in?code=…')
    expect(wrapper.text()).toContain('Server clock (PHT · UTC+8)')

    ;(entranceTab.element as HTMLElement).focus()
    await entranceTab.trigger('keydown', { key: 'ArrowLeft' })
    const exitTab = wrapper.get('#tab-exit')
    expect(exitTab.attributes('aria-selected')).toBe('true')
    expect(exitTab.attributes('tabindex')).toBe('0')
    expect(document.activeElement).toBe(exitTab.element)
    expect(wrapper.text()).toContain('Confirm Departure')
    expect(wrapper.text()).toContain('/check-out?code=…')

    await exitTab.trigger('keydown', { key: 'ArrowRight' })
    expect(entranceTab.attributes('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(entranceTab.element)

    await entranceTab.trigger('keydown', { key: 'End' })
    expect(exitTab.attributes('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(exitTab.element)

    await exitTab.trigger('keydown', { key: 'Home' })
    expect(entranceTab.attributes('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(entranceTab.element)
  })

  it('provides staff sign-in navigation to /login without public check-in bypasses', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    const { wrapper } = await mountHome()

    const links = wrapper.findAll('a')
    const loginLinks = links.filter((link) => link.attributes('href') === '/login')
    const publicBypassLinks = links.filter((link) => {
      const href = link.attributes('href') ?? ''
      return href.startsWith('/check-in') || href.startsWith('/check-out')
    })

    expect(loginLinks.length).toBeGreaterThanOrEqual(2)
    expect(publicBypassLinks).toHaveLength(0)
  })
})
