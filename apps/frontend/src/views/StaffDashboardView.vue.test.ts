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

const adminUser: StaffUser = {
  id: 2,
  fullName: 'School Admin',
  username: 'admin1',
  role: 'admin',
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

async function mountDashboard(user: StaffUser = guardUser, path = '/staff') {
  const pinia = createPinia()
  setActivePinia(pinia)

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/staff/:section(gate|today|logbook|reports|admin)?',
        name: 'staff-dashboard',
        component: StaffDashboardView,
      },
      { path: '/login', name: 'login', component: { template: '<div>Login</div>' } },
    ],
  })
  await router.push(path)
  await router.isReady()

  const auth = useAuthStore(pinia)
  auth.user = user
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

    expect(wrapper.find('.page-head h1').text()).toBe('Gate desk')
    expect(wrapper.text()).toContain('Elena Cruz')
    expect(wrapper.text()).toContain('Child with Elena Cruz')
    expect(wrapper.text()).toContain('2 inside')
    expect(wrapper.find('.account-bar').exists()).toBe(true)
    expect(wrapper.find('.btn-retry').exists()).toBe(false)
    wrapper.unmount()
  })

  it('falls back to the gate desk when a guard opens an admin-only section URL', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: [] }))

    const { wrapper } = await mountDashboard(guardUser, '/staff/admin')

    expect(wrapper.find('.page-head h1').text()).toBe('Gate desk')
    expect(wrapper.findAll('.rail-link').map((link) => link.find('span').text())).toEqual([
      'Gate desk',
      'Today',
      'Logbook',
    ])
    expect(wrapper.find('.rail-link[aria-current="page"]').text()).toContain('Gate desk')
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

    expect(wrapper.find('.page-head h1').text()).toBe('Gate desk')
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

  it('switches to Dashboard and Logbook tabs and opens VisitDetailModal with full provenance', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: sampleActiveVisits }))
      // Dashboard summary
      .mockResolvedValueOnce(
        jsonResponse({
          todayCount: 4,
          activeCount: 2,
          byDestination: [{ destinationId: 1, name: 'Cashier', count: 3 }],
          byPurpose: [{ purpose: 'payment', label: 'Payment', count: 4 }],
          recentVisits: [
            {
              id: 10,
              fullName: 'Elena Cruz',
              isAnonymized: false,
              purpose: 'payment',
              purposeLabel: 'Payment',
              purposeOther: null,
              destinations: [{ id: 1, name: 'Cashier', otherText: null }],
              entryMethod: 'manual',
              checkedInAt: '2026-11-28T01:12:00.000Z',
              checkedOutAt: null,
              autoClosed: false,
              accompaniedByVisitId: null,
              guardianName: null,
            },
          ],
        }),
      )
      // Logbook initial load
      .mockResolvedValueOnce(
        jsonResponse({
          total: 1,
          page: 1,
          pageSize: 25,
          visits: [
            {
              id: 10,
              fullName: 'Elena Cruz',
              isAnonymized: false,
              contactNumber: '09171234567',
              purpose: 'payment',
              purposeLabel: 'Payment',
              purposeOther: null,
              destinations: [{ id: 1, name: 'Cashier', otherText: null }],
              personVisited: 'Cashier Clerk',
              entryMethod: 'manual',
              checkedInAt: '2026-11-28T01:12:00.000Z',
              checkedOutAt: '2026-11-28T01:40:00.000Z',
              autoClosed: false,
              accompaniedByVisitId: null,
              guardianName: null,
            },
          ],
        }),
      )
      // Visit details modal
      .mockResolvedValueOnce(
        jsonResponse({
          visit: {
            id: 10,
            fullName: 'Elena Cruz',
            isAnonymized: false,
            contactNumber: '09171234567',
            purpose: 'payment',
            purposeLabel: 'Payment',
            purposeOther: null,
            destinations: [{ id: 1, name: 'Cashier', otherText: null }],
            personVisited: 'Cashier Clerk',
            entryMethod: 'manual',
            registeredBy: { id: 1, fullName: 'Main Gate Guard', username: 'guard1' },
            checkedInAt: '2026-11-28T01:12:00.000Z',
            checkedOutAt: '2026-11-28T01:40:00.000Z',
            checkedOutBy: { id: 1, fullName: 'Main Gate Guard', username: 'guard1' },
            autoClosed: false,
            anonymizedAt: null,
            guardian: null,
            children: [
              {
                id: 11,
                fullName: 'Nico Cruz',
                isAnonymized: false,
                purpose: 'payment',
                purposeLabel: 'Payment',
                purposeOther: null,
                destinations: [{ id: 1, name: 'Cashier', otherText: null }],
                checkedInAt: '2026-11-28T01:15:00.000Z',
                checkedOutAt: '2026-11-28T01:40:00.000Z',
                autoClosed: false,
              },
            ],
          },
        }),
      )

    const { wrapper } = await mountDashboard()

    const tabs = wrapper.findAll('.rail-link')
    expect(tabs).toHaveLength(3)

    // Switch to Dashboard tab.
    await tabs[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Today’s visits')
    expect(wrapper.text()).toContain('Today by destination')
    expect(wrapper.text()).toContain('Elena Cruz')

    // Switch to Logbook tab.
    await tabs[2]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Visitor logbook')
    expect(wrapper.text()).toContain('1 visit')

    // Open Visit Details modal.
    await wrapper.find('.btn-details').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Main Gate Guard (@guard1)')
    expect(wrapper.text()).toContain('Accompanied children (1)')
    expect(wrapper.text()).toContain('Nico Cruz')
    wrapper.unmount()
  })

  it('ignores stale VisitDetailModal responses and displays specific logbook field errors', async () => {
    let resolveSlowDetail!: (res: Response) => void
    const slowDetailPromise = new Promise<Response>((resolve) => {
      resolveSlowDetail = resolve
    })

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: guardUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: sampleActiveVisits }))
      // First modal open (Visit #10) stays pending while user closes and opens #11.
      .mockReturnValueOnce(slowDetailPromise)
      // Second modal open (Visit #11) resolves immediately.
      .mockResolvedValueOnce(
        jsonResponse({
          visit: {
            id: 11,
            fullName: 'Nico Cruz',
            isAnonymized: false,
            contactNumber: '09171234567',
            purpose: 'payment',
            purposeLabel: 'Payment',
            purposeOther: null,
            destinations: [{ id: 1, name: 'Cashier', otherText: null }],
            personVisited: null,
            entryMethod: 'manual',
            registeredBy: { id: 1, fullName: 'Main Gate Guard', username: 'guard1' },
            checkedInAt: '2026-11-28T01:15:00.000Z',
            checkedOutAt: null,
            checkedOutBy: null,
            autoClosed: false,
            anonymizedAt: null,
            guardian: null,
            children: [],
          },
        }),
      )
      // Logbook initial load
      .mockResolvedValueOnce(jsonResponse({ total: 0, page: 1, pageSize: 25, visits: [] }))
      // Logbook validation error with fieldErrors
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'VALIDATION_ERROR',
            error: 'Invalid logbook filter parameters.',
            fieldErrors: { dateTo: 'End date must be on or after start date.' },
          },
          400,
        ),
      )

    const { wrapper } = await mountDashboard()

    const detailButtons = wrapper.findAll('.visit-actions .btn-ghost')
    await detailButtons[0]!.trigger('click')
    await wrapper.find('.btn-close').trigger('click')
    await detailButtons[1]!.trigger('click')
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').text()).toContain('Nico Cruz')

    // Late completion of Visit #10 must not overwrite Visit #11.
    resolveSlowDetail(
      jsonResponse({
        visit: {
          id: 10,
          fullName: 'Elena Cruz',
          isAnonymized: false,
          contactNumber: '09171234567',
          purpose: 'payment',
          purposeLabel: 'Payment',
          purposeOther: null,
          destinations: [{ id: 1, name: 'Cashier', otherText: null }],
          personVisited: null,
          entryMethod: 'qr',
          registeredBy: null,
          checkedInAt: '2026-11-28T01:12:00.000Z',
          checkedOutAt: null,
          checkedOutBy: null,
          autoClosed: false,
          anonymizedAt: null,
          guardian: null,
          children: [],
        },
      }),
    )
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').text()).toContain('Visit Record #11')
    expect(wrapper.find('[role="dialog"]').text()).toContain('Nico Cruz')
    expect(wrapper.find('[role="dialog"]').text()).not.toContain('Elena Cruz')
    await wrapper.find('.btn-close').trigger('click')

    // Switch to Logbook tab and trigger date validation error.
    await wrapper.findAll('.rail-link')[2]!.trigger('click')
    await flushPromises()
    await wrapper.find('#logDateFrom').setValue('2026-11-30')
    await wrapper.find('#logDateTo').setValue('2026-11-01')
    await wrapper.find('.filter-form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('.logbook-panel [role="alert"]').text()).toBe(
      'End date must be on or after start date.',
    )
    wrapper.unmount()
  })

  it('provides Admin tools for accounts, destinations, closing time, gate codes, audit log, and visit edit/delete (FR-24 to FR-28)', async () => {
    const printSpy = vi.fn()
    const originalPrint = window.print
    window.print = printSpy
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: adminUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: [sampleActiveVisits[0]] }))
      // Admin -> Accounts load
      .mockResolvedValueOnce(
        jsonResponse({
          users: [
            {
              id: 2,
              fullName: 'School Admin',
              username: 'admin1',
              role: 'admin',
              isActive: true,
              isLocked: false,
              createdAt: '2026-11-28T00:00:00.000Z',
            },
          ],
        }),
      )
      // Create staff user
      .mockResolvedValueOnce(
        jsonResponse(
          {
            user: {
              id: 3,
              fullName: 'Guard Cruz',
              username: 'guard_cruz',
              role: 'guard',
              isActive: true,
              isLocked: false,
              createdAt: '2026-11-30T01:00:00.000Z',
            },
          },
          201,
        ),
      )
      // Destinations load
      .mockResolvedValueOnce(
        jsonResponse({
          destinations: [
            { id: 1, name: 'Cashier', isActive: true, isOther: false },
            { id: 2, name: 'Other', isActive: true, isOther: true },
          ],
        }),
      )
      // Add destination + reload admin destinations + reload workspace visit-options
      .mockResolvedValueOnce(
        jsonResponse({ destination: { id: 3, name: 'Library', isActive: true, isOther: false } }, 201),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          destinations: [
            { id: 1, name: 'Cashier', isActive: true, isOther: false },
            { id: 3, name: 'Library', isActive: true, isOther: false },
            { id: 2, name: 'Other', isActive: true, isOther: true },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          purposes: sampleOptions.purposes,
          destinations: [
            { id: 1, name: 'Cashier', isOther: false },
            { id: 3, name: 'Library', isOther: false },
            { id: 2, name: 'Other', isOther: true },
          ],
        }),
      )
      // Closing time load + update
      .mockResolvedValueOnce(
        jsonResponse({ closingTime: '17:00', updatedAt: null, updatedBy: null }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          closingTime: '18:00',
          updatedAt: '2026-11-30T02:00:00.000Z',
          updatedBy: { id: 2, fullName: 'School Admin', username: 'admin1' },
        }),
      )
      // Gate codes load + regenerate + reload
      .mockResolvedValueOnce(
        jsonResponse({
          entrance: {
            id: 1,
            kind: 'entrance',
            token: 'ent-tok-1',
            isActive: true,
            createdAt: '2026-11-28T00:00:00.000Z',
            createdBy: null,
          },
          exit: {
            id: 2,
            kind: 'exit',
            token: 'exit-tok-1',
            isActive: true,
            createdAt: '2026-11-28T00:00:00.000Z',
            createdBy: null,
          },
          history: [],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            gateCode: {
              id: 3,
              kind: 'entrance',
              token: 'ent-tok-2',
              isActive: true,
              createdAt: '2026-11-30T02:05:00.000Z',
              createdBy: { id: 2, fullName: 'School Admin', username: 'admin1' },
            },
          },
          201,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          entrance: {
            id: 3,
            kind: 'entrance',
            token: 'ent-tok-2',
            isActive: true,
            createdAt: '2026-11-30T02:05:00.000Z',
            createdBy: { id: 2, fullName: 'School Admin', username: 'admin1' },
          },
          exit: {
            id: 2,
            kind: 'exit',
            token: 'exit-tok-1',
            isActive: true,
            createdAt: '2026-11-28T00:00:00.000Z',
            createdBy: null,
          },
          history: [],
        }),
      )
      // Audit log load
      .mockResolvedValueOnce(
        jsonResponse({
          total: 1,
          page: 1,
          pageSize: 25,
          logs: [
            {
              id: 1,
              action: 'visit.update',
              visitId: 10,
              details: { after: { fullName: 'Elena Cruz-Santos' } },
              createdAt: '2026-11-30T02:10:00.000Z',
              user: { id: 2, fullName: 'School Admin', username: 'admin1' },
            },
          ],
        }),
      )
      // Open VisitDetailModal for Visit #10
      .mockResolvedValueOnce(
        jsonResponse({
          visit: {
            id: 10,
            fullName: 'Elena Cruz',
            isAnonymized: false,
            contactNumber: '09171234567',
            purpose: 'payment',
            purposeLabel: 'Payment',
            purposeOther: null,
            destinations: [{ id: 1, name: 'Cashier', otherText: null }],
            personVisited: null,
            entryMethod: 'qr',
            registeredBy: null,
            checkedInAt: '2026-11-28T01:12:00.000Z',
            checkedOutAt: null,
            checkedOutBy: null,
            autoClosed: false,
            anonymizedAt: null,
            guardian: null,
            children: [],
          },
        }),
      )
      // Edit visit + reload detail + refresh active visits
      .mockResolvedValueOnce(
        jsonResponse({
          visit: {
            id: 10,
            fullName: 'Elena Cruz-Santos',
            destinations: [{ id: 1, name: 'Cashier', otherText: null }],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          visit: {
            id: 10,
            fullName: 'Elena Cruz-Santos',
            isAnonymized: false,
            contactNumber: '09171234567',
            purpose: 'payment',
            purposeLabel: 'Payment',
            purposeOther: null,
            destinations: [{ id: 1, name: 'Cashier', otherText: null }],
            personVisited: null,
            entryMethod: 'qr',
            registeredBy: null,
            checkedInAt: '2026-11-28T01:12:00.000Z',
            checkedOutAt: null,
            checkedOutBy: null,
            autoClosed: false,
            anonymizedAt: null,
            guardian: null,
            children: [],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ visits: [{ ...sampleActiveVisits[0]!, fullName: 'Elena Cruz-Santos' }] }),
      )
      // Delete visit + refresh active visits
      .mockResolvedValueOnce(jsonResponse({ ok: true, deletedVisitId: 10 }))
      .mockResolvedValueOnce(jsonResponse({ visits: [] }))

    try {
      const { wrapper } = await mountDashboard(adminUser)

      const mainTabs = wrapper.findAll('.rail-link')
      expect(mainTabs).toHaveLength(5)
      await mainTabs[4]!.trigger('click')
      await flushPromises()

      // Accounts
      expect(wrapper.text()).toContain('Staff accounts')
      await wrapper.find('#newUserFullName').setValue('Guard Cruz')
      await wrapper.find('#newUserUsername').setValue('guard_cruz')
      await wrapper.find('#newUserPassword').setValue('strong-password-10')
      await wrapper.find('.inline-card').trigger('submit')
      await flushPromises()
      expect(wrapper.text()).toContain('Created guard account @guard_cruz.')

      // Destinations
      const adminSubtabs = wrapper.findAll('.subtab-btn')
      await adminSubtabs[1]!.trigger('click')
      await flushPromises()
      await wrapper.find('#newDestName').setValue('Library')
      await wrapper.find('.inline-card').trigger('submit')
      await flushPromises()
      expect(wrapper.text()).toContain('Added destination "Library".')

      // Closing time
      await adminSubtabs[2]!.trigger('click')
      await flushPromises()
      await wrapper.find('#closingTimeInput').setValue('18:00')
      await wrapper.find('.inline-card').trigger('submit')
      await flushPromises()
      expect(wrapper.text()).toContain('Closing time updated to 18:00.')

      // Gate codes + QR SVG + Print + Regenerate
      await adminSubtabs[3]!.trigger('click')
      await flushPromises()
      expect(wrapper.findAll('.qr-svg')).toHaveLength(2)
      expect(wrapper.text()).toContain('/check-in?code=ent-tok-1')
      await wrapper.find('.gate-actions .btn-primary').trigger('click')
      expect(printSpy).toHaveBeenCalledTimes(1)
      await wrapper.find('.gate-actions .btn-ghost').trigger('click')
      await wrapper.find('.gate-actions .btn-danger').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('/check-in?code=ent-tok-2')

      // Audit log
      await adminSubtabs[4]!.trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('visit.update')
      expect(wrapper.text()).toContain('Updated "Elena Cruz-Santos"')

      // Switch back to Gate desk and edit/delete Visit #10 via VisitDetailModal
      await mainTabs[0]!.trigger('click')
      await flushPromises()
      await wrapper.find('.visit-actions .btn-ghost').trigger('click')
      await flushPromises()

      await wrapper.find('.btn-edit').trigger('click')
      await wrapper.find('#editFullName').setValue('Elena Cruz-Santos')
      await wrapper.find('.edit-form').trigger('submit')
      await flushPromises()
      expect(wrapper.text()).toContain('Updated visit #10.')
      expect(wrapper.find('[role="dialog"]').text()).toContain('Elena Cruz-Santos')

      await wrapper.find('.btn-danger-outline').trigger('click')
      await wrapper.find('.admin-actions .btn-danger').trigger('click')
      await flushPromises()
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('Deleted visit #10.')
      expect(wrapper.text()).toContain('No visitors are currently inside.')
      wrapper.unmount()
    } finally {
      window.print = originalPrint
    }
  })

  it('ignores in-flight modal save/delete completion after switching to another visit', async () => {
    let resolveSlowSave!: (res: Response) => void
    const slowSavePromise = new Promise<Response>((resolve) => {
      resolveSlowSave = resolve
    })
    let resolveSlowDelete!: (res: Response) => void
    const slowDeletePromise = new Promise<Response>((resolve) => {
      resolveSlowDelete = resolve
    })

    const visit10Detail = {
      id: 10,
      fullName: 'Elena Cruz',
      isAnonymized: false,
      contactNumber: '09171234567',
      purpose: 'payment',
      purposeLabel: 'Payment',
      purposeOther: null,
      destinations: [{ id: 1, name: 'Cashier', otherText: null }],
      personVisited: null,
      entryMethod: 'qr',
      registeredBy: null,
      checkedInAt: '2026-11-28T01:12:00.000Z',
      checkedOutAt: null,
      checkedOutBy: null,
      autoClosed: false,
      anonymizedAt: null,
      guardian: null,
      children: [],
    }
    const visit11Detail = {
      ...visit10Detail,
      id: 11,
      fullName: 'Nico Cruz',
      entryMethod: 'manual',
    }

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: adminUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: sampleActiveVisits }))
      // Open Visit #10 -> start slow PATCH -> close -> open Visit #11
      .mockResolvedValueOnce(jsonResponse({ visit: visit10Detail }))
      .mockReturnValueOnce(slowSavePromise)
      .mockResolvedValueOnce(jsonResponse({ visit: visit11Detail }))
      // After late save resolves, parent emits visitUpdated -> refreshes active visits
      .mockResolvedValueOnce(jsonResponse({ visits: sampleActiveVisits }))
      // Re-open Visit #10 -> start slow DELETE -> close -> open Visit #11
      .mockResolvedValueOnce(jsonResponse({ visit: visit10Detail }))
      .mockReturnValueOnce(slowDeletePromise)
      .mockResolvedValueOnce(jsonResponse({ visit: visit11Detail }))
      // After late delete resolves, parent emits visitDeleted -> refreshes active visits
      .mockResolvedValueOnce(jsonResponse({ visits: [sampleActiveVisits[1]!] }))

    const { wrapper } = await mountDashboard(adminUser)

    // 1. In-flight save on #10 after switching to #11 must not reload #10 into the modal.
    await wrapper.findAll('.visit-actions .btn-ghost')[0]!.trigger('click')
    await flushPromises()
    await wrapper.find('.btn-edit').trigger('click')
    await wrapper.find('#editFullName').setValue('Elena Updated')
    await wrapper.find('.edit-form').trigger('submit')

    await wrapper.find('.btn-close').trigger('click')
    await wrapper.findAll('.visit-actions .btn-ghost')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').text()).toContain('Visit Record #11')

    resolveSlowSave(
      jsonResponse({
        visit: {
          id: 10,
          fullName: 'Elena Updated',
          destinations: [{ id: 1, name: 'Cashier', otherText: null }],
        },
      }),
    )
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').text()).toContain('Visit Record #11')
    expect(wrapper.find('[role="dialog"]').text()).toContain('Nico Cruz')
    expect(wrapper.find('[role="dialog"]').text()).not.toContain('Elena Updated')
    await wrapper.find('.btn-close').trigger('click')

    // 2. In-flight delete on #10 after switching to #11 must not close #11.
    await wrapper.findAll('.visit-actions .btn-ghost')[0]!.trigger('click')
    await flushPromises()
    await wrapper.find('.btn-danger-outline').trigger('click')
    await wrapper.find('.admin-actions .btn-danger').trigger('click')

    await wrapper.find('.btn-close').trigger('click')
    await wrapper.findAll('.visit-actions .btn-ghost')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').text()).toContain('Visit Record #11')

    resolveSlowDelete(jsonResponse({ ok: true, deletedVisitId: 10 }))
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.find('[role="dialog"]').text()).toContain('Visit Record #11')
    expect(wrapper.find('[role="dialog"]').text()).toContain('Nico Cruz')
    wrapper.unmount()
  })

  it('displays server field errors for personVisited edits and destination renames', async () => {
    const visit10Detail = {
      id: 10,
      fullName: 'Elena Cruz',
      isAnonymized: false,
      contactNumber: '09171234567',
      purpose: 'payment',
      purposeLabel: 'Payment',
      purposeOther: null,
      destinations: [{ id: 1, name: 'Cashier', otherText: null }],
      personVisited: null,
      entryMethod: 'qr',
      registeredBy: null,
      checkedInAt: '2026-11-28T01:12:00.000Z',
      checkedOutAt: null,
      checkedOutBy: null,
      autoClosed: false,
      anonymizedAt: null,
      guardian: null,
      children: [],
    }

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ user: adminUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: [sampleActiveVisits[0]] }))
      // Open Visit #10 -> PATCH fails with personVisited fieldError
      .mockResolvedValueOnce(jsonResponse({ visit: visit10Detail }))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'VALIDATION_ERROR',
            error: 'Please fix the highlighted fields.',
            fieldErrors: { personVisited: 'Person visited must be at most 120 characters.' },
          },
          400,
        ),
      )
      // Admin -> Accounts onMounted load -> Destinations load -> rename PATCH fails with name fieldError
      .mockResolvedValueOnce(jsonResponse({ users: [] }))
      .mockResolvedValueOnce(
        jsonResponse({
          destinations: [{ id: 1, name: 'Cashier', isActive: true, isOther: false }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            code: 'VALIDATION_ERROR',
            error: 'Invalid destination update.',
            fieldErrors: { name: 'Destination name must be at most 80 characters.' },
          },
          400,
        ),
      )

    const { wrapper } = await mountDashboard(adminUser)

    await wrapper.find('.visit-actions .btn-ghost').trigger('click')
    await flushPromises()
    await wrapper.find('.btn-edit').trigger('click')
    const personVisitedInput = wrapper.find('#editPersonVisited')
    expect(personVisitedInput.attributes('maxlength')).toBe('120')
    await personVisitedInput.setValue('A'.repeat(121))
    await wrapper.find('.edit-form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').text()).toContain(
      'Person visited must be at most 120 characters.',
    )
    await wrapper.find('.btn-close').trigger('click')

    const mainTabs = wrapper.findAll('.rail-link')
    await mainTabs[4]!.trigger('click')
    await flushPromises()
    const adminSubtabs = wrapper.findAll('.subtab-btn')
    await adminSubtabs[1]!.trigger('click')
    await flushPromises()

    await wrapper.find('.item-actions .btn-ghost').trigger('click')
    const renameInput = wrapper.find('.edit-inline input')
    expect(renameInput.attributes('maxlength')).toBe('80')
    await renameInput.setValue('D'.repeat(81))
    await wrapper.find('.edit-inline .btn-primary').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Destination name must be at most 80 characters.')
    wrapper.unmount()
  })

  it('lets admins filter reports, preview summaries, export CSV, and print PDF (FR-22)', async () => {
    const printSpy = vi.fn()
    const originalPrint = window.print
    window.print = printSpy

    const createUrlSpy = vi.fn(() => 'blob:mock-report')
    const revokeUrlSpy = vi.fn()
    const originalCreateObjectURL = URL.createObjectURL
    const originalRevokeObjectURL = URL.revokeObjectURL
    URL.createObjectURL = createUrlSpy
    URL.revokeObjectURL = revokeUrlSpy

    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ user: adminUser }))
      .mockResolvedValueOnce(jsonResponse(sampleOptions))
      .mockResolvedValueOnce(jsonResponse({ visits: [] }))
      // Initial report load
      .mockResolvedValueOnce(
        jsonResponse({
          summary: {
            totalCount: 2,
            activeCount: 1,
            checkedOutCount: 1,
            autoClosedCount: 0,
            anonymizedCount: 1,
            byDestination: [{ destinationId: 1, name: 'Cashier', count: 2 }],
            byPurpose: [{ purpose: 'payment', label: 'Payment', count: 2 }],
          },
          visits: [
            {
              id: 21,
              fullName: 'Elena Cruz',
              isAnonymized: false,
              contactNumber: '09171234567',
              purpose: 'payment',
              purposeLabel: 'Payment',
              purposeOther: null,
              destinations: [{ id: 1, name: 'Cashier', otherText: null }],
              personVisited: null,
              entryMethod: 'qr',
              checkedInAt: '2026-11-28T01:12:00.000Z',
              checkedOutAt: null,
              autoClosed: false,
              accompaniedByVisitId: null,
              guardianName: null,
            },
            {
              id: 20,
              fullName: 'Anonymized visitor',
              isAnonymized: true,
              contactNumber: null,
              purpose: 'payment',
              purposeLabel: 'Payment',
              purposeOther: null,
              destinations: [{ id: 1, name: 'Cashier', otherText: null }],
              personVisited: null,
              entryMethod: 'qr',
              checkedInAt: '2025-10-01T01:00:00.000Z',
              checkedOutAt: '2025-10-01T02:00:00.000Z',
              autoClosed: false,
              accompaniedByVisitId: null,
              guardianName: null,
            },
          ],
          truncated: false,
          rowLimit: 500,
        }),
      )
      // Filtered report load
      .mockResolvedValueOnce(
        jsonResponse({
          summary: {
            totalCount: 1,
            activeCount: 1,
            checkedOutCount: 0,
            autoClosedCount: 0,
            anonymizedCount: 0,
            byDestination: [{ destinationId: 1, name: 'Cashier', count: 1 }],
            byPurpose: [{ purpose: 'payment', label: 'Payment', count: 1 }],
          },
          visits: [
            {
              id: 21,
              fullName: 'Elena Cruz',
              isAnonymized: false,
              contactNumber: '09171234567',
              purpose: 'payment',
              purposeLabel: 'Payment',
              purposeOther: null,
              destinations: [{ id: 1, name: 'Cashier', otherText: null }],
              personVisited: null,
              entryMethod: 'qr',
              checkedInAt: '2026-11-28T01:12:00.000Z',
              checkedOutAt: null,
              autoClosed: false,
              accompaniedByVisitId: null,
              guardianName: null,
            },
          ],
          truncated: false,
          rowLimit: 500,
        }),
      )
      // CSV export download (truncated)
      .mockResolvedValueOnce(
        new Response('Visit ID,Visitor Name\r\n21,Elena Cruz\r\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="visitor-report-2026-11-28_to_2026-11-28.csv"',
            'X-Report-Truncated': 'true',
            'X-Report-Row-Limit': '5000',
          },
        }),
      )

    try {
      const { wrapper } = await mountDashboard(adminUser)

      const mainTabs = wrapper.findAll('.rail-link')
      expect(mainTabs.map((b) => b.find('span').text())).toEqual([
        'Gate desk',
        'Today',
        'Logbook',
        'Reports',
        'Admin',
      ])
      await mainTabs[3]!.trigger('click')
      await flushPromises()

      expect(wrapper.text()).toContain('Visitor Logbook Report')
      expect(wrapper.text()).toContain('2 matching visits (1 anonymized)')
      expect(wrapper.text()).toContain('Anonymized visitor')

      await wrapper.find('#reportDateFrom').setValue('2026-11-28')
      await wrapper.find('#reportDateTo').setValue('2026-11-28')
      await wrapper.find('#reportPurpose').setValue('payment')
      await wrapper.find('.filter-form').trigger('submit')
      await flushPromises()

      const reportUrl = String(fetchMock.mock.calls[4]?.[0] ?? '')
      expect(reportUrl).toContain('/api/admin/reports?')
      expect(reportUrl).toContain('dateFrom=2026-11-28')
      expect(reportUrl).toContain('dateTo=2026-11-28')
      expect(reportUrl).toContain('purpose=payment')
      expect(wrapper.text()).toContain('1 matching visit')
      expect(wrapper.text()).not.toContain('Anonymized visitor')

      const exportButtons = wrapper.findAll('.export-actions button')
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      await exportButtons[0]!.trigger('click')
      await flushPromises()

      const csvUrl = String(fetchMock.mock.calls[5]?.[0] ?? '')
      expect(csvUrl).toContain('/api/admin/reports/csv?')
      expect(csvUrl).toContain('dateFrom=2026-11-28')
      expect(createUrlSpy).toHaveBeenCalledTimes(1)
      expect(anchorClickSpy).toHaveBeenCalledTimes(1)
      // The object URL outlives the click so the browser can start the download.
      expect(revokeUrlSpy).not.toHaveBeenCalled()
      vi.runAllTimers()
      vi.useRealTimers()
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-report')
      expect(wrapper.text()).toContain(
        'CSV export reached the 5,000-row limit; narrow your filters to export older records.',
      )

      await exportButtons[1]!.trigger('click')
      expect(printSpy).toHaveBeenCalledTimes(1)

      wrapper.unmount()
    } finally {
      vi.useRealTimers()
      window.print = originalPrint
      URL.createObjectURL = originalCreateObjectURL
      URL.revokeObjectURL = originalRevokeObjectURL
      anchorClickSpy.mockRestore()
    }
  })

  it('preserves report filters across modal edits, resets filters, and handles 400/401 errors', async () => {
    const filteredReportUrlCalls: string[] = []
    let visitName = 'Elena Cruz'
    let failReportWith: { status: number; body: Record<string, unknown> } | null = null
    let failCsvWith: { status: number; body: Record<string, unknown> } | null = null

    fetchMock.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = init?.method ?? 'GET'

      if (url === '/api/staff/session') return jsonResponse({ user: adminUser })
      if (url === '/api/staff/visit-options') return jsonResponse(sampleOptions)
      if (url === '/api/staff/visits/active') return jsonResponse({ visits: [] })

      if (url.startsWith('/api/admin/reports/csv')) {
        if (failCsvWith) return jsonResponse(failCsvWith.body, failCsvWith.status)
        return jsonResponse({}, 200)
      }

      if (url.startsWith('/api/admin/reports')) {
        filteredReportUrlCalls.push(url)
        if (failReportWith) return jsonResponse(failReportWith.body, failReportWith.status)
        return jsonResponse({
          summary: {
            totalCount: 1,
            activeCount: 1,
            checkedOutCount: 0,
            autoClosedCount: 0,
            anonymizedCount: 0,
            byDestination: [{ destinationId: 1, name: 'Cashier', count: 1 }],
            byPurpose: [{ purpose: 'payment', label: 'Payment', count: 1 }],
          },
          visits: [
            {
              id: 21,
              fullName: visitName,
              isAnonymized: false,
              contactNumber: '09171234567',
              purpose: 'payment',
              purposeLabel: 'Payment',
              purposeOther: null,
              destinations: [{ id: 1, name: 'Cashier', otherText: null }],
              personVisited: null,
              entryMethod: 'qr',
              checkedInAt: '2026-11-28T01:12:00.000Z',
              checkedOutAt: null,
              autoClosed: false,
              accompaniedByVisitId: null,
              guardianName: null,
            },
          ],
          truncated: false,
          rowLimit: 500,
        })
      }

      if (url === '/api/staff/visits/21' && method === 'GET') {
        return jsonResponse({
          visit: {
            id: 21,
            fullName: visitName,
            isAnonymized: false,
            contactNumber: '09171234567',
            purpose: 'payment',
            purposeLabel: 'Payment',
            purposeOther: null,
            destinations: [{ id: 1, name: 'Cashier', otherText: null }],
            personVisited: null,
            entryMethod: 'qr',
            registeredBy: null,
            checkedInAt: '2026-11-28T01:12:00.000Z',
            checkedOutAt: null,
            checkedOutBy: null,
            autoClosed: false,
            anonymizedAt: null,
            guardian: null,
            children: [],
          },
        })
      }

      if (url === '/api/admin/visits/21' && method === 'PATCH') {
        visitName = 'Elena Cruz-Edited'
        return jsonResponse({
          visit: {
            id: 21,
            fullName: visitName,
            destinations: [{ id: 1, name: 'Cashier', otherText: null }],
          },
        })
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`)
    })

    const { wrapper, router } = await mountDashboard(adminUser)
    await wrapper.findAll('.rail-link')[3]!.trigger('click')
    await flushPromises()

    // Apply filters.
    await wrapper.find('#reportDateFrom').setValue('2026-11-28')
    await wrapper.find('#reportPurpose').setValue('payment')
    await wrapper.find('.filter-form').trigger('submit')
    await flushPromises()

    // Open VisitDetailModal from ReportsPanel and save an edit.
    await wrapper.find('.visit-link').trigger('click')
    await flushPromises()
    await wrapper.find('.btn-edit').trigger('click')
    await wrapper.find('#editFullName').setValue('Elena Cruz-Edited')
    await wrapper.find('.edit-form').trigger('submit')
    await flushPromises()
    await wrapper.find('.btn-close').trigger('click')

    // Filters remain intact in inputs and in the refresh call after modal edit.
    expect((wrapper.find('#reportDateFrom').element as HTMLInputElement).value).toBe('2026-11-28')
    expect((wrapper.find('#reportPurpose').element as HTMLSelectElement).value).toBe('payment')
    const refreshCall = filteredReportUrlCalls.at(-1) ?? ''
    expect(refreshCall).toContain('dateFrom=2026-11-28')
    expect(refreshCall).toContain('purpose=payment')
    expect(wrapper.text()).toContain('Elena Cruz-Edited')

    // CSV 400 error shows export error alert.
    failCsvWith = { status: 400, body: { error: 'Invalid date range for CSV.' } }
    await wrapper.findAll('.export-actions button')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Invalid date range for CSV.')
    failCsvWith = null

    // Reset clears filters and reloads unfiltered report.
    await wrapper.find('.filter-actions .btn-ghost').trigger('click')
    await flushPromises()
    expect((wrapper.find('#reportDateFrom').element as HTMLInputElement).value).toBe('')
    expect((wrapper.find('#reportPurpose').element as HTMLSelectElement).value).toBe('')
    const resetCall = filteredReportUrlCalls.at(-1) ?? ''
    expect(resetCall).not.toContain('dateFrom=')
    expect(resetCall).not.toContain('purpose=')

    // 400 field error surfaces on report generation failure.
    failReportWith = {
      status: 400,
      body: {
        error: 'Invalid report filter parameters.',
        fieldErrors: { dateTo: 'End date must be on or after start date.' },
      },
    }
    await wrapper.find('.filter-form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('End date must be on or after start date.')

    // 401 expires session and redirects to /login.
    failReportWith = { status: 401, body: { error: 'Sign in required.' } }
    await wrapper.find('.filter-form').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.reason).toBe('expired')

    wrapper.unmount()
  })
})
