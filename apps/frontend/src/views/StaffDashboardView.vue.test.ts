import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffUser } from '@/lib/auth-api'
import { useAuthStore } from '@/stores/auth'
import StaffDashboardView from './StaffDashboardView.vue'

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

async function mountDashboard() {
  const pinia = createPinia()
  setActivePinia(pinia)

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/staff', name: 'staff-dashboard', component: StaffDashboardView },
      { path: '/login', name: 'login', component: { template: '<div>Login</div>' } },
    ],
  })
  await router.push('/staff')
  await router.isReady()

  const auth = useAuthStore(pinia)
  auth.user = guardUser
  auth.initialized = true

  const wrapper = mount(StaffDashboardView, {
    global: {
      plugins: [pinia, router],
    },
  })
  await flushPromises()
  return { wrapper, auth, router }
}

describe('StaffDashboardView', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('verifies the staff session on mount and renders active status', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ user: guardUser }))
    const { wrapper } = await mountDashboard()

    expect(wrapper.text()).toContain('Signed-in staff session active')
    expect(wrapper.find('.account-bar').exists()).toBe(true)
    expect(wrapper.find('.btn-retry').exists()).toBe(false)
  })

  it('clears the session and redirects to /login on 401 verification failure', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Sign in required.' }, 401))
    const { auth, router } = await mountDashboard()

    expect(auth.user).toBeNull()
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.reason).toBe('expired')
  })

  it('shows an error and retry button on non-401 verification failure and recovers on retry', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'Database temporarily unavailable.' }, 500))
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))

    const { wrapper, router } = await mountDashboard()

    expect(router.currentRoute.value.name).toBe('staff-dashboard')
    expect(wrapper.text()).toContain('Database temporarily unavailable.')
    expect(wrapper.text()).not.toContain('Verifying staff session…')

    const retryButton = wrapper.find('.btn-retry')
    expect(retryButton.exists()).toBe(true)
    await retryButton.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Signed-in staff session active')
    expect(wrapper.find('.btn-retry').exists()).toBe(false)
  })

  it('surfaces an error banner and preserves sign-out controls when logout fails', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))

    const { wrapper, auth, router } = await mountDashboard()

    await wrapper.find('.btn-signout').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('staff-dashboard')
    expect(auth.user).toEqual(guardUser)
    expect(wrapper.find('.account-bar').exists()).toBe(true)
    expect(wrapper.find('.btn-signout').exists()).toBe(true)
    expect(wrapper.find('[role="alert"]').text()).toContain('Unable to sign out right now.')

    await wrapper.find('.btn-signout').trigger('click')
    await flushPromises()

    expect(auth.user).toBeNull()
    expect(router.currentRoute.value.name).toBe('login')
  })
})
