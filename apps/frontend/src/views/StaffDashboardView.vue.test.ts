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

const sampleOptions = {
  purposes: [
    { value: 'payment', label: 'Payment' },
    { value: 'other', label: 'Other' },
  ],
  destinations: [
    { id: 1, name: 'Cashier', isOther: false },
    { id: 2, name: 'Other', isOther: true },
  ],
}

const sampleActiveVisits = [
  {
    id: 10,
    fullName: 'Elena Cruz',
    contactNumber: '09171234567',
    purpose: 'payment',
    purposeLabel: 'Payment',
    purposeOther: null,
    destinations: [{ id: 1, name: 'Cashier', otherText: null }],
    personVisited: null,
    entryMethod: 'qr' as const,
    registeredByName: null,
    checkedInAt: '2026-11-28T01:12:00.000Z',
    accompaniedByVisitId: null,
    guardianName: null,
    childCount: 1,
  },
  {
    id: 11,
    fullName: 'Nico Cruz',
    contactNumber: '09171234567',
    purpose: 'payment',
    purposeLabel: 'Payment',
    purposeOther: null,
    destinations: [{ id: 1, name: 'Cashier', otherText: null }],
    personVisited: null,
    entryMethod: 'manual' as const,
    registeredByName: 'Main Gate Guard',
    checkedInAt: '2026-11-28T01:15:00.000Z',
    accompaniedByVisitId: 10,
    guardianName: 'Elena Cruz',
    childCount: 0,
  },
]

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

  it('verifies the staff session on mount, renders active visitors and guardian labels', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: sampleActiveVisits }))

    const { wrapper } = await mountDashboard()

    expect(wrapper.text()).toContain('Signed-in staff session active')
    expect(wrapper.text()).toContain('Elena Cruz')
    expect(wrapper.text()).toContain('Child · Accompanied by Elena Cruz')
    expect(wrapper.text()).toContain('2 inside')
    expect(wrapper.find('.account-bar').exists()).toBe(true)
    expect(wrapper.find('.btn-retry').exists()).toBe(false)
    wrapper.unmount()
  })

  it('clears the session and redirects to /login on 401 verification failure', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Sign in required.' }, 401))
    const { wrapper, auth, router } = await mountDashboard()

    expect(auth.user).toBeNull()
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.reason).toBe('expired')
    wrapper.unmount()
  })

  it('shows an error and retry button on non-401 verification failure and recovers on retry', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'Database temporarily unavailable.' }, 500))
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: [] }))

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
    wrapper.unmount()
  })

  it('surfaces an error banner and preserves sign-out controls when logout fails', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: [] }))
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
    wrapper.unmount()
  })

  it('allows guards to register a child linked to an active guardian and check out a visitor', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: [sampleActiveVisits[0]] }))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            visit: {
              id: 12,
              checkoutToken: 'child-tok',
              fullName: 'Mia Cruz',
              purpose: 'payment',
              purposeLabel: 'Payment',
              purposeOther: null,
              destinations: [{ id: 1, name: 'Cashier', otherText: null }],
              personVisited: null,
              checkedInAt: '2026-11-28T01:20:00.000Z',
            },
          },
          201,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ visits: sampleActiveVisits }))
      .mockResolvedValueOnce(
        jsonResponse({
          visitId: 10,
          checkedOutAt: '2026-11-28T01:25:00.000Z',
          checkedOutChildIds: [11],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ visits: [] }))

    const { wrapper } = await mountDashboard()

    // Switch manual form to child registration and select guardian.
    await wrapper.find('.child-toggle input[type="checkbox"]').setValue(true)
    await wrapper.find('#guardianSelect').setValue('10')
    expect(wrapper.find('#manualContactNumber').exists()).toBe(false)
    expect(wrapper.text()).toContain('Using guardian’s contact number: 09171234567')

    await wrapper.find('#manualFullName').setValue('Mia Cruz')
    await wrapper.find('.link-btn').trigger('click')
    await wrapper.find('.manual-form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('Checked in Mia Cruz')

    // Guard clicks Check out on Elena Cruz (+1 child).
    const checkoutButton = wrapper.find('.btn-checkout')
    expect(checkoutButton.text()).toContain('Check out (+1 child)')
    await checkoutButton.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Checked out Elena Cruz (and 1 linked child)')
    expect(wrapper.text()).toContain('No visitors are currently inside.')
    wrapper.unmount()
  })

  it('displays guard check-out errors in the active visitors panel rather than the manual form', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: [sampleActiveVisits[0]] }))
      .mockResolvedValueOnce(
        jsonResponse({ code: 'ALREADY_CHECKED_OUT', error: 'This visit has already checked out.' }, 409),
      )
      .mockResolvedValueOnce(jsonResponse({ visits: [] }))

    const { wrapper } = await mountDashboard()

    await wrapper.find('.btn-checkout').trigger('click')
    await flushPromises()

    expect(wrapper.find('.active-panel .alert-error').text()).toContain(
      'This visit has already checked out.',
    )
    expect(wrapper.find('.manual-form .alert-error').exists()).toBe(false)
    wrapper.unmount()
  })

  it('recovers manual form options via retry after an initial visit-options load failure', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse({ error: 'Options unavailable.' }, 500))
      .mockResolvedValueOnce(jsonResponse({ visits: [] }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))

    const { wrapper } = await mountDashboard()

    expect(wrapper.find('.manual-panel .alert-error').text()).toContain('Options unavailable.')
    expect(wrapper.findAll('input[name="manualPurpose"]')).toHaveLength(0)

    await wrapper.find('.manual-panel .btn-ghost').trigger('click')
    await flushPromises()

    expect(wrapper.find('.manual-panel .alert-error').exists()).toBe(false)
    expect(wrapper.findAll('input[name="manualPurpose"]')).toHaveLength(2)
    wrapper.unmount()
  })

  it('filters inactive guardian destinations when copying guardian details for a child', async () => {
    const guardianWithDeactivatedDest = {
      ...sampleActiveVisits[0]!,
      destinations: [
        { id: 1, name: 'Cashier', otherText: null },
        { id: 99, name: 'Deactivated Office', otherText: null },
      ],
    }

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: [guardianWithDeactivatedDest] }))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            visit: {
              id: 13,
              checkoutToken: 'child-tok-2',
              fullName: 'Leo Cruz',
              purpose: 'payment',
              purposeLabel: 'Payment',
              purposeOther: null,
              destinations: [{ id: 1, name: 'Cashier', otherText: null }],
              personVisited: null,
              checkedInAt: '2026-11-28T01:30:00.000Z',
            },
          },
          201,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ visits: [guardianWithDeactivatedDest] }))

    const { wrapper } = await mountDashboard()

    await wrapper.find('.child-toggle input[type="checkbox"]').setValue(true)
    await wrapper.find('#guardianSelect').setValue('10')
    await wrapper.find('.link-btn').trigger('click')
    await wrapper.find('#manualFullName').setValue('Leo Cruz')
    await wrapper.find('.manual-form').trigger('submit')
    await flushPromises()

    const submitCall = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/staff/visits' && init?.method === 'POST',
    )
    expect(submitCall).toBeTruthy()
    const payload = JSON.parse(String(submitCall![1]?.body)) as {
      destinations: Array<{ destinationId: number }>
    }
    expect(payload.destinations).toEqual([{ destinationId: 1 }])
    wrapper.unmount()
  })
})
