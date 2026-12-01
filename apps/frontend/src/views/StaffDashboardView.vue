<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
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

const router = useRouter()
const auth = useAuthStore()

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
const activeTab = ref<'gate' | 'dashboard' | 'logbook' | 'reports' | 'admin'>('gate')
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
    <header class="topbar">
      <div class="topbar-inner">
        <div>
          <span class="eyebrow">Main Entrance</span>
          <h1>Visitor Logbook</h1>
        </div>
        <div v-if="auth.user" class="account-bar">
          <div class="account-meta">
            <strong>{{ auth.user.fullName }}</strong>
            <span class="role-badge" :data-role="auth.user.role">
              {{ auth.user.role === 'admin' ? 'Administrator' : 'Guard' }}
            </span>
          </div>
          <button type="button" class="btn-signout" :disabled="isSigningOut" @click="handleLogout">
            {{ isSigningOut ? 'Signing out…' : 'Sign out' }}
          </button>
        </div>
      </div>
    </header>

    <main class="content">
      <div v-if="logoutError" class="alert alert-error" role="alert">
        {{ logoutError }}
      </div>

      <section class="status-strip">
        <div class="status-line">
          <span
            class="dot"
            :data-ready="sessionVerified"
            :data-error="Boolean(verificationError)"
            aria-hidden="true"
          ></span>
          <span>
            {{
              sessionVerified
                ? 'Signed-in staff session active (expires after 1 hour of inactivity).'
                : verificationError || 'Verifying staff session…'
            }}
          </span>
          <button
            v-if="verificationError"
            type="button"
            class="btn-retry"
            :disabled="isVerifying"
            @click="verifySession"
          >
            {{ isVerifying ? 'Retrying…' : 'Retry' }}
          </button>
        </div>
      </section>

      <div v-if="actionNotice" class="alert alert-success" role="status">
        {{ actionNotice }}
      </div>

      <nav v-if="sessionVerified" class="workspace-tabs" aria-label="Staff views">
        <button
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'gate' }"
          @click="activeTab = 'gate'"
        >
          Gate desk
        </button>
        <button
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'dashboard' }"
          @click="activeTab = 'dashboard'"
        >
          Dashboard
        </button>
        <button
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'logbook' }"
          @click="activeTab = 'logbook'"
        >
          Logbook
        </button>
        <button
          v-if="auth.user?.role === 'admin'"
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'reports' }"
          @click="activeTab = 'reports'"
        >
          Reports
        </button>
        <button
          v-if="auth.user?.role === 'admin'"
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'admin' }"
          @click="activeTab = 'admin'"
        >
          Admin
        </button>
      </nav>

      <div v-if="sessionVerified && activeTab === 'gate'" class="workspace-grid">
        <section class="panel active-panel" aria-label="Active visitors">
          <div class="panel-header">
            <div class="panel-title-row">
              <h2>Active visitors</h2>
              <span class="count-pill">{{ activeVisits.length }} inside</span>
            </div>
            <div class="panel-actions">
              <span class="live-hint">Live · 5s</span>
              <button
                type="button"
                class="btn-ghost"
                :disabled="isLoadingVisits"
                @click="refreshActiveVisits(false)"
              >
                {{ isLoadingVisits ? 'Refreshing…' : 'Refresh' }}
              </button>
            </div>
          </div>

          <div v-if="activeListError" class="alert alert-error" role="alert">
            {{ activeListError }}
          </div>
          <div v-if="checkoutError" class="alert alert-error" role="alert">
            {{ checkoutError }}
          </div>

          <div v-if="activeVisits.length === 0 && !activeListError" class="empty-state">
            <p>No visitors are currently inside.</p>
            <span>New QR and manual check-ins appear here automatically.</span>
          </div>

          <ul v-else class="active-list">
            <li v-for="visit in activeVisits" :key="visit.id" class="visit-card">
              <div class="visit-main">
                <div class="visit-title-row">
                  <strong class="visit-name">{{ visit.fullName }}</strong>
                  <span class="badge" :data-method="visit.entryMethod">
                    {{ visit.entryMethod === 'qr' ? 'QR' : 'Manual' }}
                  </span>
                  <span v-if="visit.guardianName" class="badge badge-child">
                    Child · Accompanied by {{ visit.guardianName }}
                  </span>
                </div>

                <dl class="visit-details">
                  <div>
                    <dt>Check-in</dt>
                    <dd class="tabular">{{ formatTime(visit.checkedInAt) }}</dd>
                  </div>
                  <div>
                    <dt>Purpose</dt>
                    <dd>
                      {{
                        visit.purposeOther
                          ? `${visit.purposeLabel} — ${visit.purposeOther}`
                          : visit.purposeLabel
                      }}
                    </dd>
                  </div>
                  <div>
                    <dt>Destinations</dt>
                    <dd>{{ formatDestinations(visit.destinations) }}</dd>
                  </div>
                  <div>
                    <dt>Contact</dt>
                    <dd class="tabular">{{ visit.contactNumber }}</dd>
                  </div>
                  <div v-if="visit.personVisited">
                    <dt>Person visited</dt>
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
          </ul>
        </section>

        <section class="panel manual-panel" aria-label="Manual visitor check-in">
          <h2>Manual check-in</h2>
          <p class="panel-copy">
            Register visitors who cannot scan the entrance code, or link a child to an active
            guardian visit.
          </p>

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
        v-else-if="sessionVerified && activeTab === 'dashboard'"
        :key="`dash-${workspaceRefreshKey}`"
        @open-visit="selectedVisitId = $event"
        @go-to-active="activeTab = 'gate'"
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

      <p v-if="sessionVerified && auth.user?.role === 'admin'" class="admin-note">
        <strong>Upcoming tools:</strong> Scheduled auto-close at closing time and 1-year
        anonymization jobs.
      </p>
    </main>
  </div>
</template>

<style scoped>
.staff-shell {
  min-height: 100dvh;
  display: grid;
  grid-template-rows: auto 1fr;
}

.topbar {
  background: var(--ink-primary);
  color: #ffffff;
  padding: 16px 20px;
}

.topbar-inner {
  max-width: 1120px;
  margin: 0 auto;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
}

.eyebrow {
  display: block;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #93c5fd;
}

h1 {
  margin: 2px 0 0;
  font-size: 1.35rem;
  line-height: 1.2;
}

.account-bar {
  display: flex;
  align-items: center;
  gap: 14px;
}

.account-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.92rem;
}

.role-badge {
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 700;
  background: rgba(255, 255, 255, 0.16);
}

.role-badge[data-role='admin'] {
  background: #0e7490;
}

.btn-signout {
  min-height: 40px;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(255, 255, 255, 0.35);
  background: transparent;
  color: #ffffff;
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
}

.btn-signout:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
}

.content {
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: 18px 16px 36px;
  display: grid;
  gap: 16px;
  align-content: start;
}

.status-strip {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 10px 16px;
}

.status-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 0.86rem;
  color: var(--ink-muted);
}

.dot {
  width: 9px;
  height: 9px;
  flex-shrink: 0;
  border-radius: 999px;
  background: var(--ink-muted);
}

.dot[data-ready='true'] {
  background: var(--status-active);
}

.dot[data-error='true'] {
  background: var(--status-error);
}

.workspace-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(320px, 1fr);
  gap: 18px;
  align-items: start;
}

@media (max-width: 880px) {
  .workspace-grid {
    grid-template-columns: 1fr;
  }
}

.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 20px;
}

.panel-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}

.panel-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

h2 {
  margin: 0;
  font-size: 1.2rem;
}

.panel-copy {
  margin: 6px 0 16px;
  font-size: 0.9rem;
  color: var(--ink-muted);
}

.count-pill {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 700;
  background: var(--accent-soft);
  color: var(--accent);
}

.panel-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.live-hint {
  font-size: 0.8rem;
  color: var(--ink-muted);
}

.btn-ghost,
.btn-retry {
  min-height: 36px;
  padding: 6px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--ink-primary);
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
}

.btn-retry {
  margin-left: auto;
}

.btn-ghost:disabled,
.btn-retry:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.empty-state {
  padding: 28px 16px;
  text-align: center;
  background: var(--bg-canvas);
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
}

.empty-state p {
  margin: 0 0 4px;
  font-weight: 600;
}

.empty-state span {
  font-size: 0.9rem;
  color: var(--ink-muted);
}

.active-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 12px;
}

.visit-card {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  padding: 14px 16px;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 14px;
}

.visit-main {
  flex: 1 1 280px;
  display: grid;
  gap: 10px;
}

.visit-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.visit-name {
  font-size: 1.05rem;
}

.badge {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.74rem;
  font-weight: 700;
  background: var(--bg-subtle);
  color: var(--ink-muted);
}

.badge[data-method='qr'] {
  background: var(--accent-soft);
  color: var(--accent);
}

.badge-child {
  background: var(--status-warn-bg);
  color: var(--status-warn);
}

.visit-details {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px 14px;
}

.visit-details dt {
  font-size: 0.72rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-muted);
}

.visit-details dd {
  margin: 1px 0 0;
  font-size: 0.88rem;
}

.tabular {
  font-variant-numeric: tabular-nums;
}

.btn-checkout {
  min-height: 44px;
  padding: 10px 14px;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--ink-primary);
  background: var(--bg-surface);
  color: var(--ink-primary);
  font-size: 0.9rem;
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

/* Manual Check-in Form */
.manual-form {
  display: grid;
  gap: 16px;
}

.child-toggle {
  display: flex;
  align-items: center;
  gap: 10px;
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
  border-color: var(--accent);
  outline: none;
  box-shadow: 0 0 0 3px rgba(14, 116, 144, 0.2);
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
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--accent);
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
  background: var(--bg-canvas);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  cursor: pointer;
  user-select: none;
}

.choice-tile.selected {
  background: var(--accent-soft);
  border-color: var(--accent);
  font-weight: 700;
}

.choice-tile:has(input:focus-visible) {
  outline: 3px solid var(--accent);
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
  margin-bottom: 14px;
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

.admin-note {
  margin: 0;
  font-size: 0.86rem;
  color: var(--ink-muted);
}

.workspace-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.tab-btn {
  min-height: 42px;
  padding: 8px 16px;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--border);
  background: var(--bg-surface);
  color: var(--ink-muted);
  font-size: 0.92rem;
  font-weight: 700;
  cursor: pointer;
}

.tab-btn.active {
  background: var(--ink-primary);
  border-color: var(--ink-primary);
  color: #ffffff;
}

.visit-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

@media print {
  .topbar,
  .status-strip,
  .workspace-tabs,
  .admin-note,
  .alert {
    display: none !important;
  }

  .content {
    max-width: none;
    padding: 0;
  }
}
</style>
