<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import AdminPanel from '@/components/staff/AdminPanel.vue'
import DashboardSummaryPanel from '@/components/staff/DashboardSummaryPanel.vue'
import LogbookPanel from '@/components/staff/LogbookPanel.vue'
import ReportsPanel from '@/components/staff/ReportsPanel.vue'
import VisitDetailModal from '@/components/staff/VisitDetailModal.vue'
import { ApiError } from '@/lib/api-client'
import { verifyStaffSession } from '@/lib/auth-api'
import type { DestinationOption, PurposeOption } from '@/lib/public-api'
import {
  checkOutVisitAsStaff,
  createManualVisit,
  fetchActiveVisits,
  fetchVisitOptions,
  type ActiveVisit,
} from '@/lib/staff-api'
import { formatDestinations, formatTime, isValidPhone } from '@/lib/visit-format'
import { useAuthStore } from '@/stores/auth'

const POLL_INTERVAL_MS = 5000

type StaffSection = 'gate' | 'today' | 'logbook' | 'reports' | 'admin'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const navItems = computed<Array<{ section: StaffSection; label: string }>>(() => [
  { section: 'gate', label: 'Gate desk' },
  { section: 'today', label: 'Today' },
  { section: 'logbook', label: 'Logbook' },
  ...(auth.user?.role === 'admin'
    ? [
        { section: 'reports' as const, label: 'Reports' },
        { section: 'admin' as const, label: 'Admin' },
      ]
    : []),
])

// Unknown or role-restricted sections fall back to the gate desk.
const activeTab = computed<StaffSection>(() => {
  const section = route.params.section
  return navItems.value.find((item) => item.section === section)?.section ?? 'gate'
})
const activeTitle = computed(
  () => navItems.value.find((item) => item.section === activeTab.value)?.label ?? 'Gate desk',
)

const isSigningOut = ref(false)
const sessionVerified = ref(false)
const isVerifying = ref(false)
const verificationError = ref('')
const logoutError = ref('')

const activeVisits = ref<ActiveVisit[]>([])
const purposes = ref<PurposeOption[]>([])
const destinations = ref<DestinationOption[]>([])
const isLoadingVisits = ref(false)
const isLoadingOptions = ref(false)
const activeListError = ref('')
const checkoutError = ref('')
const optionsError = ref('')
const actionNotice = ref('')
const manualError = ref('')
const checkingOutVisitId = ref<number | null>(null)
const selectedVisitId = ref<number | null>(null)
const workspaceRefreshKey = ref(0)

const isSubmittingManual = ref(false)
const manualForm = reactive({
  isChild: false,
  accompaniedByVisitId: '' as string | number,
  fullName: '',
  contactNumber: '',
  purpose: '',
  purposeOther: '',
  destinationIds: [] as number[],
  otherDestinationText: '',
  personVisited: '',
})
const fieldErrors = reactive<Record<string, string>>({})

let pollTimer: ReturnType<typeof setInterval> | null = null
let activePollInFlight = false

const adultActiveVisits = computed(() =>
  activeVisits.value.filter((visit) => visit.accompaniedByVisitId === null),
)

const selectedGuardian = computed(() => {
  const id = Number(manualForm.accompaniedByVisitId)
  if (!Number.isInteger(id) || id <= 0) return null
  return adultActiveVisits.value.find((visit) => visit.id === id) ?? null
})

const selectedOtherDestination = computed(() => {
  const other = destinations.value.find((dest) => dest.isOther)
  return other ? manualForm.destinationIds.includes(other.id) : false
})

async function handleExpiredSession() {
  stopPolling()
  auth.clearSession()
  await router.replace({ name: 'login', query: { reason: 'expired' } })
}

async function loadVisitOptions() {
  if (isLoadingOptions.value) return
  isLoadingOptions.value = true
  optionsError.value = ''

  try {
    const options = await fetchVisitOptions()
    purposes.value = options.purposes
    destinations.value = options.destinations
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      await handleExpiredSession()
      return
    }
    optionsError.value =
      error instanceof ApiError
        ? error.message
        : 'Unable to load form options. Please try again.'
  } finally {
    isLoadingOptions.value = false
  }
}

async function refreshActiveVisits(isPoll = false) {
  if (isPoll && activePollInFlight) return
  if (isPoll) {
    activePollInFlight = true
  } else {
    isLoadingVisits.value = true
    activeListError.value = ''
    checkoutError.value = ''
  }

  // Recover options if a transient error prevented loading them on mount.
  if (purposes.value.length === 0 || destinations.value.length === 0) {
    void loadVisitOptions()
  }

  try {
    activeVisits.value = await fetchActiveVisits(isPoll)
    activeListError.value = ''
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      await handleExpiredSession()
      return
    }
    if (!isPoll) {
      activeListError.value =
        error instanceof ApiError
          ? error.message
          : 'Unable to load active visitors. Please try again.'
    }
  } finally {
    if (isPoll) {
      activePollInFlight = false
    } else {
      isLoadingVisits.value = false
    }
  }
}

async function loadWorkspaceData() {
  await Promise.all([loadVisitOptions(), refreshActiveVisits(false)])
}

function startPolling() {
  if (pollTimer !== null) return
  pollTimer = setInterval(() => {
    if (sessionVerified.value && !document.hidden) {
      void refreshActiveVisits(true)
    }
  }, POLL_INTERVAL_MS)
}

function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function handleVisibilityChange() {
  if (sessionVerified.value && !document.hidden) {
    void refreshActiveVisits(true)
  }
}

async function verifySession() {
  isVerifying.value = true
  verificationError.value = ''
  try {
    const user = await verifyStaffSession()
    auth.user = user
    sessionVerified.value = true
    await loadWorkspaceData()
    startPolling()
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      await handleExpiredSession()
      return
    }
    verificationError.value =
      error instanceof ApiError
        ? error.message
        : 'Unable to verify your staff session. Check your connection and try again.'
  } finally {
    isVerifying.value = false
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityChange)
  void verifySession()
})

onUnmounted(() => {
  stopPolling()
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})

async function handleLogout() {
  isSigningOut.value = true
  logoutError.value = ''
  try {
    await auth.logout()
    stopPolling()
    await router.replace({ name: 'login' })
  } catch (error) {
    logoutError.value =
      error instanceof ApiError
        ? error.message
        : 'Unable to sign out right now. Check your connection and try again.'
  } finally {
    isSigningOut.value = false
  }
}

function clearManualErrors() {
  manualError.value = ''
  for (const key of Object.keys(fieldErrors)) {
    delete fieldErrors[key]
  }
}

function clearFieldError(field: string) {
  delete fieldErrors[field]
}

function resetManualForm() {
  manualForm.isChild = false
  manualForm.accompaniedByVisitId = ''
  manualForm.fullName = ''
  manualForm.contactNumber = ''
  manualForm.purpose = ''
  manualForm.purposeOther = ''
  manualForm.destinationIds = []
  manualForm.otherDestinationText = ''
  manualForm.personVisited = ''
  clearManualErrors()
}

function toggleDestination(id: number) {
  const index = manualForm.destinationIds.indexOf(id)
  if (index === -1) {
    manualForm.destinationIds.push(id)
  } else {
    manualForm.destinationIds.splice(index, 1)
  }
  clearFieldError('destinations')
  if (!selectedOtherDestination.value) {
    clearFieldError('otherDestinationText')
  }
}

function copyGuardianDetails() {
  const guardian = selectedGuardian.value
  if (!guardian) return
  const activeIds = new Set(destinations.value.map((dest) => dest.id))
  const otherDest = destinations.value.find((dest) => dest.isOther)
  manualForm.purpose = guardian.purpose
  manualForm.purposeOther = guardian.purposeOther ?? ''
  manualForm.destinationIds = guardian.destinations
    .map((dest) => dest.id)
    .filter((id) => activeIds.has(id))
  const otherItem = otherDest
    ? guardian.destinations.find((dest) => dest.id === otherDest.id)
    : undefined
  manualForm.otherDestinationText = otherItem?.otherText ?? ''
  clearFieldError('purpose')
  clearFieldError('purposeOther')
  clearFieldError('destinations')
  clearFieldError('otherDestinationText')
}

function validateManualForm(): boolean {
  clearManualErrors()

  if (manualForm.isChild) {
    if (!selectedGuardian.value) {
      fieldErrors.accompaniedByVisitId = 'Select an active guardian visit.'
    }
  } else {
    if (!manualForm.contactNumber.trim()) {
      fieldErrors.contactNumber = 'Enter a contact number.'
    } else if (!isValidPhone(manualForm.contactNumber)) {
      fieldErrors.contactNumber = 'Enter a valid contact number (7 to 15 digits).'
    }
  }

  if (manualForm.fullName.trim().length < 2) {
    fieldErrors.fullName = 'Enter the visitor’s full name.'
  }

  if (!manualForm.purpose) {
    fieldErrors.purpose = 'Select the purpose of the visit.'
  } else if (manualForm.purpose === 'other' && manualForm.purposeOther.trim().length < 2) {
    fieldErrors.purposeOther = 'Describe the purpose of the visit.'
  }

  if (manualForm.destinationIds.length === 0) {
    fieldErrors.destinations = 'Select at least one destination.'
  }

  if (selectedOtherDestination.value && manualForm.otherDestinationText.trim().length < 2) {
    fieldErrors.otherDestinationText = 'Specify the other destination.'
  }

  return Object.keys(fieldErrors).length === 0
}

async function handleManualCheckIn() {
  actionNotice.value = ''
  if (!validateManualForm()) return

  const otherDest = destinations.value.find((dest) => dest.isOther)
  isSubmittingManual.value = true

  try {
    const created = await createManualVisit({
      isChild: manualForm.isChild,
      accompaniedByVisitId: manualForm.isChild ? Number(manualForm.accompaniedByVisitId) : undefined,
      fullName: manualForm.fullName.trim(),
      contactNumber: manualForm.isChild ? undefined : manualForm.contactNumber.trim(),
      purpose: manualForm.purpose,
      purposeOther: manualForm.purpose === 'other' ? manualForm.purposeOther.trim() : undefined,
      destinations: manualForm.destinationIds.map((destinationId) => ({
        destinationId,
        otherText:
          otherDest && destinationId === otherDest.id
            ? manualForm.otherDestinationText.trim()
            : undefined,
      })),
      personVisited: manualForm.personVisited.trim() || undefined,
    })

    resetManualForm()
    actionNotice.value = `Checked in ${created.fullName} at ${formatTime(created.checkedInAt)}.`
    await refreshActiveVisits(false)
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        await handleExpiredSession()
        return
      }
      Object.assign(fieldErrors, error.fieldErrors)
      manualError.value = error.message
    } else {
      manualError.value = 'Unable to register visitor. Check your connection and try again.'
    }
  } finally {
    isSubmittingManual.value = false
  }
}

async function handleGuardCheckout(visit: ActiveVisit) {
  checkingOutVisitId.value = visit.id
  actionNotice.value = ''
  checkoutError.value = ''

  try {
    const res = await checkOutVisitAsStaff(visit.id)
    const childSuffix =
      res.checkedOutChildIds.length > 0
        ? ` (and ${res.checkedOutChildIds.length} linked ${res.checkedOutChildIds.length === 1 ? 'child' : 'children'})`
        : ''
    actionNotice.value = `Checked out ${visit.fullName}${childSuffix} at ${formatTime(res.checkedOutAt)}.`
    await refreshActiveVisits(false)
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        await handleExpiredSession()
        return
      }
      if (error.status === 409) {
        await refreshActiveVisits(false)
      }
      checkoutError.value = error.message
    } else {
      checkoutError.value = 'Unable to check out visitor right now. Please try again.'
    }
  } finally {
    checkingOutVisitId.value = null
  }
}
async function handleVisitMutated(message: string) {
  actionNotice.value = message
  workspaceRefreshKey.value += 1
  await refreshActiveVisits(false)
}
</script>

<template>
  <div class="staff-shell">
    <aside class="spine" aria-label="Staff navigation">
      <div class="spine-brand">
        <div>
          <span class="brand-title">Visitor Logbook</span>
          <span class="brand-sub">Main entrance</span>
        </div>
      </div>

      <nav v-if="sessionVerified" class="spine-nav" aria-label="Staff sections">
        <RouterLink
          v-for="item in navItems"
          :key="item.section"
          :to="{ name: 'staff-dashboard', params: { section: item.section } }"
          class="rail-link"
          :class="{ active: activeTab === item.section }"
          :aria-current="activeTab === item.section ? 'page' : undefined"
        >
          <span>{{ item.label }}</span>
          <span v-if="item.section === 'gate'" class="rail-count">
            {{ activeVisits.length }}<span class="sr-only"> visitors inside</span>
          </span>
        </RouterLink>
      </nav>

      <div v-if="auth.user" class="account-bar">
        <div class="account-meta">
          <strong>{{ auth.user.fullName }}</strong>
          <span>{{ auth.user.role === 'admin' ? 'Administrator' : 'Guard' }}</span>
        </div>
        <button type="button" class="btn-signout" :disabled="isSigningOut" @click="handleLogout">
          {{ isSigningOut ? 'Signing out…' : 'Sign out' }}
        </button>
      </div>
    </aside>

    <main class="content">
      <div v-if="logoutError" class="alert alert-error" role="alert">
        {{ logoutError }}
      </div>

      <section v-if="!sessionVerified" class="session-state" aria-live="polite">
        <template v-if="verificationError">
          <h1>Can’t open the logbook</h1>
          <p>{{ verificationError }}</p>
          <button type="button" class="btn-retry" :disabled="isVerifying" @click="verifySession">
            {{ isVerifying ? 'Retrying…' : 'Retry' }}
          </button>
        </template>
        <p v-else>Checking your sign-in…</p>
      </section>

      <header v-if="sessionVerified" class="page-head">
        <h1>{{ activeTitle }}</h1>
        <div v-if="activeTab === 'gate'" class="page-head-meta">
          <span class="count-pill">{{ activeVisits.length }} inside</span>
          <span class="live-hint"><span class="live-dot" aria-hidden="true"></span>Updates every 5 seconds</span>
          <button
            type="button"
            class="btn-ghost"
            :disabled="isLoadingVisits"
            @click="refreshActiveVisits(false)"
          >
            {{ isLoadingVisits ? 'Refreshing…' : 'Refresh' }}
          </button>
        </div>
      </header>

      <div v-if="actionNotice" class="alert alert-success" role="status">
        {{ actionNotice }}
      </div>

      <div v-if="sessionVerified && activeTab === 'gate'" class="workspace-grid">
        <section class="sheet active-panel" aria-labelledby="roster-heading">
          <div class="sheet-head">
            <h2 id="roster-heading">Inside the campus</h2>
          </div>

          <div v-if="activeListError" class="alert alert-error" role="alert">
            {{ activeListError }}
          </div>
          <div v-if="checkoutError" class="alert alert-error" role="alert">
            {{ checkoutError }}
          </div>

          <div v-if="activeVisits.length === 0 && !activeListError" class="empty-state">
            <p>No visitors are currently inside.</p>
            <span>QR and manual check-ins appear on this page as they happen.</span>
          </div>

          <ol v-else class="roster">
            <li v-for="visit in activeVisits" :key="visit.id" class="roster-row">
              <time class="roster-time tabular" :datetime="visit.checkedInAt">
                {{ formatTime(visit.checkedInAt) }}
              </time>

              <div class="visit-main">
                <div class="visit-title-row">
                  <strong class="visit-name">{{ visit.fullName }}</strong>
                  <span class="badge" :data-method="visit.entryMethod">
                    {{ visit.entryMethod === 'qr' ? 'QR' : 'Manual' }}
                  </span>
                  <span v-if="visit.guardianName" class="badge badge-child">
                    Child with {{ visit.guardianName }}
                  </span>
                </div>

                <p class="visit-purpose">
                  {{
                    visit.purposeOther
                      ? `${visit.purposeLabel}: ${visit.purposeOther}`
                      : visit.purposeLabel
                  }}
                  <span class="muted">at</span>
                  {{ formatDestinations(visit.destinations) }}
                </p>

                <dl class="visit-details">
                  <div>
                    <dt>Contact</dt>
                    <dd class="tabular">{{ visit.contactNumber }}</dd>
                  </div>
                  <div v-if="visit.personVisited">
                    <dt>Visiting</dt>
                    <dd>{{ visit.personVisited }}</dd>
                  </div>
                  <div v-if="visit.registeredByName">
                    <dt>Entered by</dt>
                    <dd>{{ visit.registeredByName }}</dd>
                  </div>
                </dl>
              </div>

              <div class="visit-actions">
                <button
                  type="button"
                  class="btn-ghost"
                  @click="selectedVisitId = visit.id"
                >
                  Details
                </button>
                <button
                  type="button"
                  class="btn-checkout"
                  :disabled="checkingOutVisitId === visit.id"
                  @click="handleGuardCheckout(visit)"
                >
                  <template v-if="checkingOutVisitId === visit.id">Checking out…</template>
                  <template v-else-if="visit.childCount > 0">
                    Check out (+{{ visit.childCount }}
                    {{ visit.childCount === 1 ? 'child' : 'children' }})
                  </template>
                  <template v-else>Check out</template>
                </button>
              </div>
            </li>
          </ol>
        </section>

        <section class="sheet manual-panel" aria-labelledby="manual-heading">
          <div class="sheet-head">
            <h2 id="manual-heading">Manual check-in</h2>
            <p class="panel-copy">
              For visitors without a phone, or a child arriving with a guardian already inside.
            </p>
          </div>

          <div v-if="optionsError" class="alert alert-error alert-inline" role="alert">
            <span>{{ optionsError }}</span>
            <button
              type="button"
              class="btn-ghost"
              :disabled="isLoadingOptions"
              @click="loadVisitOptions"
            >
              {{ isLoadingOptions ? 'Retrying…' : 'Retry' }}
            </button>
          </div>

          <form class="manual-form" novalidate @submit.prevent="handleManualCheckIn">
            <div v-if="manualError" class="alert alert-error" role="alert">
              {{ manualError }}
            </div>

            <label class="child-toggle">
              <input
                v-model="manualForm.isChild"
                type="checkbox"
                @change="clearFieldError('accompaniedByVisitId'); clearFieldError('contactNumber')"
              />
              <span>Registering a child accompanied by a guardian</span>
            </label>

            <div v-if="manualForm.isChild" class="field">
              <label class="field-label" for="guardianSelect">
                Guardian’s active visit <span class="req">*</span>
              </label>
              <select
                id="guardianSelect"
                v-model="manualForm.accompaniedByVisitId"
                :disabled="adultActiveVisits.length === 0"
                :aria-invalid="Boolean(fieldErrors.accompaniedByVisitId)"
                @change="clearFieldError('accompaniedByVisitId')"
              >
                <option value="" disabled>
                  {{
                    adultActiveVisits.length === 0
                      ? 'Check in an adult guardian first'
                      : 'Select guardian…'
                  }}
                </option>
                <option v-for="adult in adultActiveVisits" :key="adult.id" :value="adult.id">
                  {{ adult.fullName }} (checked in {{ formatTime(adult.checkedInAt) }})
                </option>
              </select>
              <p v-if="selectedGuardian" class="field-hint">
                Using guardian’s contact number: <strong class="tabular">{{ selectedGuardian.contactNumber }}</strong>
                ·
                <button type="button" class="link-btn" @click="copyGuardianDetails">
                  Copy purpose &amp; destinations
                </button>
              </p>
              <p v-if="fieldErrors.accompaniedByVisitId" class="field-error">
                {{ fieldErrors.accompaniedByVisitId }}
              </p>
            </div>

            <div class="field">
              <label class="field-label" for="manualFullName">
                Full name <span class="req">*</span>
              </label>
              <input
                id="manualFullName"
                v-model="manualForm.fullName"
                type="text"
                placeholder="Visitor’s full name"
                :aria-invalid="Boolean(fieldErrors.fullName)"
                @input="clearFieldError('fullName')"
              />
              <p v-if="fieldErrors.fullName" class="field-error">{{ fieldErrors.fullName }}</p>
            </div>

            <div v-if="!manualForm.isChild" class="field">
              <label class="field-label" for="manualContactNumber">
                Contact number <span class="req">*</span>
              </label>
              <input
                id="manualContactNumber"
                v-model="manualForm.contactNumber"
                type="tel"
                inputmode="tel"
                placeholder="e.g. 0917 123 4567"
                :aria-invalid="Boolean(fieldErrors.contactNumber)"
                @input="clearFieldError('contactNumber')"
              />
              <p v-if="fieldErrors.contactNumber" class="field-error">
                {{ fieldErrors.contactNumber }}
              </p>
            </div>

            <fieldset class="field fieldset-reset">
              <legend class="field-label">Purpose <span class="req">*</span></legend>
              <div class="choice-grid">
                <label
                  v-for="item in purposes"
                  :key="item.value"
                  class="choice-tile"
                  :class="{ selected: manualForm.purpose === item.value }"
                >
                  <input
                    v-model="manualForm.purpose"
                    type="radio"
                    name="manualPurpose"
                    :value="item.value"
                    class="sr-only"
                    @change="clearFieldError('purpose'); clearFieldError('purposeOther')"
                  />
                  <span>{{ item.label }}</span>
                </label>
              </div>
              <p v-if="fieldErrors.purpose" class="field-error">{{ fieldErrors.purpose }}</p>

              <div v-if="manualForm.purpose === 'other'" class="nested-input">
                <label class="field-label" for="manualPurposeOther">
                  Describe purpose <span class="req">*</span>
                </label>
                <input
                  id="manualPurposeOther"
                  v-model="manualForm.purposeOther"
                  type="text"
                  maxlength="120"
                  placeholder="Short description"
                  :aria-invalid="Boolean(fieldErrors.purposeOther)"
                  @input="clearFieldError('purposeOther')"
                />
                <p v-if="fieldErrors.purposeOther" class="field-error">
                  {{ fieldErrors.purposeOther }}
                </p>
              </div>
            </fieldset>

            <fieldset class="field fieldset-reset">
              <legend class="field-label">Destinations <span class="req">*</span></legend>
              <div class="choice-grid">
                <label
                  v-for="dest in destinations"
                  :key="dest.id"
                  class="choice-tile"
                  :class="{ selected: manualForm.destinationIds.includes(dest.id) }"
                >
                  <input
                    type="checkbox"
                    :value="dest.id"
                    :checked="manualForm.destinationIds.includes(dest.id)"
                    class="sr-only"
                    @change="toggleDestination(dest.id)"
                  />
                  <span>{{ dest.name }}</span>
                </label>
              </div>
              <p v-if="fieldErrors.destinations" class="field-error">
                {{ fieldErrors.destinations }}
              </p>

              <div v-if="selectedOtherDestination" class="nested-input">
                <label class="field-label" for="manualOtherDest">
                  Specify other destination <span class="req">*</span>
                </label>
                <input
                  id="manualOtherDest"
                  v-model="manualForm.otherDestinationText"
                  type="text"
                  maxlength="120"
                  placeholder="e.g. Science Building"
                  :aria-invalid="Boolean(fieldErrors.otherDestinationText)"
                  @input="clearFieldError('otherDestinationText')"
                />
                <p v-if="fieldErrors.otherDestinationText" class="field-error">
                  {{ fieldErrors.otherDestinationText }}
                </p>
              </div>
            </fieldset>

            <div class="field">
              <label class="field-label" for="manualPersonVisited">
                Person visited <span class="optional">(optional)</span>
              </label>
              <input
                id="manualPersonVisited"
                v-model="manualForm.personVisited"
                type="text"
                maxlength="120"
                placeholder="Name of staff or person visited"
              />
            </div>

            <button
              type="submit"
              class="btn-submit"
              :disabled="isSubmittingManual || (manualForm.isChild && adultActiveVisits.length === 0)"
            >
              {{ isSubmittingManual ? 'Checking in…' : 'Check in visitor' }}
            </button>
          </form>
        </section>
      </div>

      <DashboardSummaryPanel
        v-else-if="sessionVerified && activeTab === 'today'"
        :key="`dash-${workspaceRefreshKey}`"
        @open-visit="selectedVisitId = $event"
        @go-to-active="router.push({ name: 'staff-dashboard', params: { section: 'gate' } })"
        @session-expired="handleExpiredSession"
      />

      <LogbookPanel
        v-else-if="sessionVerified && activeTab === 'logbook'"
        :key="`log-${workspaceRefreshKey}`"
        :purposes="purposes"
        :destinations="destinations"
        @open-visit="selectedVisitId = $event"
        @session-expired="handleExpiredSession"
      />

      <ReportsPanel
        v-else-if="sessionVerified && activeTab === 'reports' && auth.user?.role === 'admin'"
        :purposes="purposes"
        :destinations="destinations"
        :refresh-key="workspaceRefreshKey"
        @open-visit="selectedVisitId = $event"
        @session-expired="handleExpiredSession"
      />

      <AdminPanel
        v-else-if="sessionVerified && activeTab === 'admin' && auth.user?.role === 'admin'"
        :current-user-id="auth.user.id"
        @destinations-updated="loadVisitOptions"
        @session-expired="handleExpiredSession"
      />

      <VisitDetailModal
        :visit-id="selectedVisitId"
        :is-admin="auth.user?.role === 'admin'"
        :purposes="purposes"
        :destinations="destinations"
        @close="selectedVisitId = null"
        @select-visit="selectedVisitId = $event"
        @session-expired="handleExpiredSession"
        @visit-updated="handleVisitMutated(`Updated visit #${$event}.`)"
        @visit-deleted="handleVisitMutated(`Deleted visit #${$event}.`)"
      />
    </main>
  </div>
</template>

<style scoped>
/* Shell: the maroon spine of the record book on the left, the ruled page on the right. */
.staff-shell {
  min-height: 100dvh;
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr);
}

.spine {
  position: sticky;
  top: 0;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  gap: 28px;
  padding: 22px 0 20px 14px;
  background: var(--spine);
  color: var(--spine-ink);
  box-shadow: inset -6px 0 0 var(--spine-deep);
}

.spine :focus-visible {
  outline-color: #ffffff;
}

.spine-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-right: 20px;
}

.brand-title {
  display: block;
  font-family: var(--font-display);
  font-weight: 800;
  font-size: 1.02rem;
  letter-spacing: -0.015em;
  line-height: 1.15;
  color: #ffffff;
}

.brand-sub {
  display: block;
  font-size: 0.8rem;
  opacity: 0.78;
}

.spine-nav {
  display: grid;
  gap: 2px;
}

.rail-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 44px;
  margin-right: 20px;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  color: var(--spine-ink);
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  transition: background-color 0.12s ease;
}

.rail-link:hover {
  background: rgba(255, 255, 255, 0.09);
  color: #ffffff;
}

/* The current section reads as a page tab running through the binding into the page. */
.rail-link.active {
  margin-right: 0;
  padding-right: 32px;
  border-radius: var(--radius-sm) 0 0 var(--radius-sm);
  background: var(--bg-canvas);
  color: var(--ink-primary);
}

.rail-count {
  min-width: 28px;
  padding: 1px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.15);
  font-size: 0.8rem;
  font-weight: 700;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.rail-link.active .rail-count {
  background: var(--status-active-bg);
  color: var(--status-active);
}

.account-bar {
  margin-top: auto;
  margin-right: 20px;
  padding-top: 16px;
  border-top: 1px solid rgba(255, 255, 255, 0.18);
  display: grid;
  gap: 12px;
}

.account-meta {
  display: grid;
  font-size: 0.82rem;
}

.account-meta strong {
  font-size: 0.95rem;
  color: #ffffff;
}

.account-meta span {
  opacity: 0.8;
}

.btn-signout {
  min-height: 40px;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(255, 255, 255, 0.38);
  background: transparent;
  color: #ffffff;
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
}

.btn-signout:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
}

/* Page */
.content {
  width: 100%;
  max-width: 1280px;
  padding: 28px 32px 48px;
  display: grid;
  gap: 18px;
  align-content: start;
}

.page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
}

h1 {
  margin: 0;
  font-family: var(--font-display);
  font-weight: 800;
  font-size: 1.85rem;
  letter-spacing: -0.025em;
  line-height: 1.1;
}

.page-head-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.count-pill {
  padding: 3px 11px;
  border-radius: 999px;
  background: var(--status-active-bg);
  color: var(--status-active);
  font-size: 0.88rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.live-hint {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 0.85rem;
  color: var(--ink-muted);
}

.live-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--status-active);
}

.session-state {
  max-width: 520px;
  padding: 28px;
  display: grid;
  gap: 10px;
  justify-items: start;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}

.session-state h1 {
  font-size: 1.4rem;
}

.session-state p {
  margin: 0;
  color: var(--ink-muted);
}

.workspace-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(320px, 1fr);
  gap: 20px;
  align-items: start;
}

/* A sheet is a page of the record book: white, ruled, with a double rule under its heading. */
.sheet {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
}

.sheet-head {
  padding: 16px 20px 12px;
  border-bottom: 3px double color-mix(in srgb, var(--rule-blue) 45%, white);
}

h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.12rem;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.panel-copy {
  margin: 4px 0 0;
  font-size: 0.88rem;
  color: var(--ink-muted);
  max-width: 48ch;
}

.active-panel > .alert {
  margin: 14px 20px 0;
}

.btn-ghost,
.btn-retry {
  min-height: 38px;
  padding: 6px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--ink-primary);
  font-size: 0.86rem;
  font-weight: 600;
  cursor: pointer;
}

.btn-ghost:hover:not(:disabled),
.btn-retry:hover:not(:disabled) {
  background: var(--bg-subtle);
}

.btn-ghost:disabled,
.btn-retry:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.empty-state {
  padding: 40px 20px;
  text-align: center;
}

.empty-state p {
  margin: 0 0 4px;
  font-weight: 600;
}

.empty-state span {
  font-size: 0.9rem;
  color: var(--ink-muted);
}

/* Roster: one ruled line per visitor, check-in time in the red margin column. */
.roster {
  --margin-col: 96px;
  margin: 0;
  padding: 0;
  list-style: none;
  background: linear-gradient(
    to right,
    transparent calc(var(--margin-col) - 2px),
    color-mix(in srgb, var(--margin-red) 60%, white) calc(var(--margin-col) - 2px),
    color-mix(in srgb, var(--margin-red) 60%, white) var(--margin-col),
    transparent var(--margin-col)
  );
}

.roster-row {
  display: grid;
  grid-template-columns: var(--margin-col) minmax(0, 1fr) auto;
  column-gap: 16px;
  align-items: start;
  padding: 14px 20px 14px 0;
  border-bottom: 1px solid var(--rule-line);
}

.roster-row:last-child {
  border-bottom: 0;
}

.roster-time {
  padding: 2px 12px 0 12px;
  text-align: right;
  font-weight: 600;
  font-size: 0.92rem;
}

.visit-main {
  min-width: 0;
}

.visit-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.visit-name {
  font-size: 1.06rem;
}

.visit-purpose {
  margin: 3px 0 0;
  font-size: 0.92rem;
}

.muted {
  color: var(--ink-muted);
}

.visit-details {
  margin: 6px 0 0;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 18px;
  font-size: 0.84rem;
}

.visit-details div {
  display: flex;
  gap: 6px;
}

.visit-details dt {
  color: var(--ink-muted);
}

.visit-details dd {
  margin: 0;
}

.badge {
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 0.74rem;
  font-weight: 700;
  background: var(--bg-subtle);
  color: var(--ink-muted);
}

.badge[data-method='qr'] {
  background: color-mix(in srgb, var(--rule-blue) 12%, white);
  color: var(--rule-blue);
}

.badge-child {
  background: var(--status-warn-bg);
  color: var(--status-warn);
}

.tabular {
  font-variant-numeric: tabular-nums;
}

.visit-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  align-self: center;
}

.btn-checkout {
  min-height: 40px;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--ink-primary);
  background: var(--bg-surface);
  color: var(--ink-primary);
  font-size: 0.88rem;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}

.btn-checkout:hover:not(:disabled) {
  background: var(--ink-primary);
  color: #ffffff;
}

.btn-checkout:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

/* Manual check-in */
.manual-panel > .alert-inline {
  margin: 14px 20px 0;
}

.manual-form {
  padding: 16px 20px 20px;
  display: grid;
  gap: 16px;
}

.child-toggle {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
}

.child-toggle input {
  width: 18px;
  height: 18px;
  accent-color: var(--accent);
}

.field {
  display: grid;
  gap: 6px;
}

.fieldset-reset {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}

.field-label {
  font-size: 0.9rem;
  font-weight: 600;
}

.req {
  color: var(--status-error);
}

.optional {
  font-weight: 400;
  color: var(--ink-muted);
  font-size: 0.82rem;
}

input[type='text'],
input[type='tel'],
select {
  width: 100%;
  min-height: 44px;
  padding: 9px 12px;
  font-size: 0.98rem;
  background: var(--bg-surface);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
}

input:focus,
select:focus {
  border-color: var(--rule-blue);
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rule-blue) 22%, transparent);
}

input[aria-invalid='true'],
select[aria-invalid='true'] {
  border-color: var(--status-error);
}

.field-hint {
  margin: 0;
  font-size: 0.83rem;
  color: var(--ink-muted);
}

.link-btn {
  margin-left: 4px;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--rule-blue);
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}

.field-error {
  margin: 0;
  font-size: 0.84rem;
  font-weight: 600;
  color: var(--status-error);
}

.choice-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.choice-tile {
  position: relative;
  min-height: 44px;
  padding: 8px 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  font-size: 0.86rem;
  font-weight: 500;
  line-height: 1.25;
  background: var(--bg-surface);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  cursor: pointer;
  user-select: none;
}

.choice-tile:hover {
  border-color: var(--ink-muted);
}

.choice-tile.selected {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--spine-deep);
  font-weight: 700;
}

.choice-tile:has(input:focus-visible) {
  outline: 3px solid var(--rule-blue);
  outline-offset: 2px;
}

.nested-input {
  margin-top: 8px;
  display: grid;
  gap: 6px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.btn-submit {
  min-height: 48px;
  padding: 12px 18px;
  background: var(--accent);
  color: #ffffff;
  border: 0;
  border-radius: var(--radius-sm);
  font-size: 1rem;
  font-weight: 700;
  cursor: pointer;
}

.btn-submit:hover:not(:disabled) {
  background: var(--accent-hover);
}

.btn-submit:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.alert {
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  font-size: 0.9rem;
  font-weight: 600;
}

.alert-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.alert-error {
  color: var(--status-error);
  background: var(--status-error-bg);
}

.alert-success {
  color: var(--status-active);
  background: var(--status-active-bg);
}

@media (max-width: 1080px) {
  .workspace-grid {
    grid-template-columns: 1fr;
  }
}

/* Small screens: the spine folds into a top bar with a scrolling section row. */
@media (max-width: 820px) {
  .staff-shell {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto 1fr;
  }

  .spine {
    min-width: 0;
    z-index: 10;
    height: auto;
    flex-flow: row wrap;
    align-items: center;
    gap: 10px 12px;
    padding: 10px 16px 0;
    box-shadow: inset 0 -4px 0 var(--spine-deep);
  }

  .spine-brand {
    flex: 1;
    padding: 0;
  }

  .account-bar {
    margin: 0;
    padding: 0;
    border: 0;
  }

  .account-meta {
    display: none;
  }

  .spine-nav {
    order: 3;
    flex-basis: 100%;
    display: flex;
    gap: 2px;
    margin: 0 -16px;
    padding: 0 16px;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .rail-link,
  .rail-link.active {
    margin: 0;
    padding-right: 12px;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
  }

  .content {
    padding: 20px 16px 40px;
  }

  h1 {
    font-size: 1.5rem;
  }
}

@media (max-width: 600px) {
  .roster {
    --margin-col: 74px;
  }

  .roster-row {
    grid-template-columns: var(--margin-col) minmax(0, 1fr);
    row-gap: 10px;
    padding-right: 16px;
  }

  .roster-time {
    padding: 2px 8px 0 4px;
    font-size: 0.84rem;
  }

  .visit-actions {
    grid-column: 2;
    justify-content: flex-start;
  }
}

@media print {
  .spine,
  .page-head-meta,
  .alert {
    display: none !important;
  }

  .staff-shell {
    display: block;
  }

  .content {
    max-width: none;
    padding: 0;
  }
}
</style>
