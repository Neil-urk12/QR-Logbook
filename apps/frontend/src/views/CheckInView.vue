<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  ApiError,
  checkOutRememberedVisit,
  fetchEntranceMetadata,
  fetchRememberedVisits,
  submitCheckIn,
  type CreatedVisit,
  type DestinationOption,
  type PurposeOption,
  type RememberedActiveVisit,
} from '@/lib/public-api'
import {
  forgetCheckoutToken,
  getRememberedTokens,
  rememberCheckoutToken,
  syncRememberedTokens,
} from '@/lib/remembered-visits'

const route = useRoute()

const entranceCode = computed(() => {
  const raw = route.query.code
  if (typeof raw === 'string') return raw.trim()
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0].trim()
  return ''
})

type PageStatus = 'loading' | 'invalid-code' | 'load-error' | 'ready' | 'confirmed'

const pageStatus = ref<PageStatus>('loading')
const gateErrorMessage = ref('')
const purposes = ref<PurposeOption[]>([])
const destinations = ref<DestinationOption[]>([])
const activeVisits = ref<RememberedActiveVisit[]>([])
const confirmedVisit = ref<CreatedVisit | null>(null)
const noticeMessage = ref('')
const submitError = ref('')
const isSubmitting = ref(false)
const checkingOutToken = ref<string | null>(null)

const form = reactive({
  fullName: '',
  contactNumber: '',
  purpose: '',
  purposeOther: '',
  destinationIds: [] as number[],
  otherDestinationText: '',
  personVisited: '',
})

const fieldErrors = reactive<Record<string, string>>({})

const selectedOtherDestination = computed(() => {
  const other = destinations.value.find((dest) => dest.isOther)
  return other ? form.destinationIds.includes(other.id) : false
})

function clearErrors() {
  submitError.value = ''
  for (const key of Object.keys(fieldErrors)) {
    delete fieldErrors[key]
  }
}

function resetForm() {
  form.fullName = ''
  form.contactNumber = ''
  form.purpose = ''
  form.purposeOther = ''
  form.destinationIds = []
  form.otherDestinationText = ''
  form.personVisited = ''
  clearErrors()
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

function formatDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date)
}

function formatDestinations(
  items: Array<{ name: string; otherText: string | null }>,
): string {
  return items
    .map((item) => (item.otherText ? `${item.name} (${item.otherText})` : item.name))
    .join(', ')
}

async function refreshRememberedVisits(code: string) {
  const tokens = getRememberedTokens()
  if (tokens.length === 0) {
    activeVisits.value = []
    return
  }

  try {
    const remembered = await fetchRememberedVisits(code, tokens)
    activeVisits.value = remembered
    syncRememberedTokens(remembered.map((visit) => visit.checkoutToken))
  } catch (error) {
    if (error instanceof ApiError && error.code === 'INVALID_ENTRANCE_CODE') {
      throw error
    }
    // Keep local state silent if only the remembered-visits check fails transiently.
  }
}

async function loadEntrance() {
  const code = entranceCode.value
  confirmedVisit.value = null
  noticeMessage.value = ''
  resetForm()

  if (!code) {
    pageStatus.value = 'invalid-code'
    gateErrorMessage.value =
      'No entrance code was provided. Scan the QR code posted at the school main entrance.'
    return
  }

  pageStatus.value = 'loading'
  gateErrorMessage.value = ''

  try {
    const meta = await fetchEntranceMetadata(code)
    purposes.value = meta.purposes
    destinations.value = meta.destinations
    await refreshRememberedVisits(code)
    pageStatus.value = 'ready'
  } catch (error) {
    if (error instanceof ApiError && error.code === 'INVALID_ENTRANCE_CODE') {
      pageStatus.value = 'invalid-code'
      gateErrorMessage.value = error.message
    } else {
      pageStatus.value = 'load-error'
      gateErrorMessage.value =
        'Unable to reach the visitor logbook right now. Please try again or see the guard.'
    }
  }
}

watch(entranceCode, loadEntrance, { immediate: true })

function isValidPhone(value: string): boolean {
  const trimmed = value.trim()
  if (!/^\+?[\d\s()-]+$/.test(trimmed)) return false
  const digits = trimmed.replace(/\D/g, '')
  return digits.length >= 7 && digits.length <= 15
}

function validateClient(): boolean {
  clearErrors()

  if (form.fullName.trim().length < 2) {
    fieldErrors.fullName = 'Enter your full name.'
  }

  if (!form.contactNumber.trim()) {
    fieldErrors.contactNumber = 'Enter a contact number.'
  } else if (!isValidPhone(form.contactNumber)) {
    fieldErrors.contactNumber = 'Enter a valid contact number (7 to 15 digits).'
  }

  if (!form.purpose) {
    fieldErrors.purpose = 'Select the purpose of your visit.'
  } else if (form.purpose === 'other' && form.purposeOther.trim().length < 2) {
    fieldErrors.purposeOther = 'Describe the purpose of your visit.'
  }

  if (form.destinationIds.length === 0) {
    fieldErrors.destinations = 'Select at least one destination.'
  }

  if (selectedOtherDestination.value && form.otherDestinationText.trim().length < 2) {
    fieldErrors.otherDestinationText = 'Specify the other destination.'
  }

  return Object.keys(fieldErrors).length === 0
}

function clearFieldError(field: string) {
  delete fieldErrors[field]
}

async function focusFirstError() {
  await nextTick()
  const el = document.querySelector<HTMLElement>(
    '[aria-invalid="true"], .field-error',
  )
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  if (el instanceof HTMLInputElement) {
    el.focus({ preventScroll: true })
  }
}

function toggleDestination(id: number) {
  const index = form.destinationIds.indexOf(id)
  if (index === -1) {
    form.destinationIds.push(id)
  } else {
    form.destinationIds.splice(index, 1)
  }
  clearFieldError('destinations')
  if (!selectedOtherDestination.value) {
    clearFieldError('otherDestinationText')
  }
}

async function handleCheckIn() {
  if (!validateClient()) {
    await focusFirstError()
    return
  }

  const otherDest = destinations.value.find((dest) => dest.isOther)
  isSubmitting.value = true
  submitError.value = ''
  noticeMessage.value = ''

  try {
    const visit = await submitCheckIn({
      entranceCode: entranceCode.value,
      fullName: form.fullName.trim(),
      contactNumber: form.contactNumber.trim(),
      purpose: form.purpose,
      purposeOther: form.purpose === 'other' ? form.purposeOther.trim() : undefined,
      destinations: form.destinationIds.map((destinationId) => ({
        destinationId,
        otherText:
          otherDest && destinationId === otherDest.id
            ? form.otherDestinationText.trim()
            : undefined,
      })),
      personVisited: form.personVisited.trim() || undefined,
    })

    rememberCheckoutToken(visit.checkoutToken)
    confirmedVisit.value = visit
    pageStatus.value = 'confirmed'
    resetForm()
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'INVALID_ENTRANCE_CODE') {
        pageStatus.value = 'invalid-code'
        gateErrorMessage.value = error.message
        return
      }
      Object.assign(fieldErrors, error.fieldErrors)
      submitError.value = error.message
      await focusFirstError()
    } else {
      submitError.value =
        'Could not submit your registration. Check your connection and try again, or see the guard.'
    }
  } finally {
    isSubmitting.value = false
  }
}

async function handleCheckOutAndRegisterAgain(visit: RememberedActiveVisit) {
  checkingOutToken.value = visit.checkoutToken
  submitError.value = ''
  noticeMessage.value = ''

  try {
    await checkOutRememberedVisit(entranceCode.value, visit.checkoutToken)
    forgetCheckoutToken(visit.checkoutToken)
    activeVisits.value = activeVisits.value.filter(
      (item) => item.checkoutToken !== visit.checkoutToken,
    )
    noticeMessage.value = `Checked out ${visit.fullName}. You can register a new visit below.`
  } catch (error) {
    if (error instanceof ApiError && error.code === 'INVALID_ENTRANCE_CODE') {
      pageStatus.value = 'invalid-code'
      gateErrorMessage.value = error.message
      return
    }
    if (error instanceof ApiError && error.status === 409) {
      forgetCheckoutToken(visit.checkoutToken)
      await refreshRememberedVisits(entranceCode.value)
      noticeMessage.value = `${visit.fullName} was already checked out.`
      return
    }
    submitError.value =
      error instanceof ApiError
        ? error.message
        : 'Unable to check out right now. Please try again or see the guard.'
  } finally {
    checkingOutToken.value = null
  }
}

async function registerAnotherVisitor() {
  confirmedVisit.value = null
  noticeMessage.value = ''
  resetForm()
  pageStatus.value = 'ready'
  try {
    await refreshRememberedVisits(entranceCode.value)
  } catch (error) {
    if (error instanceof ApiError && error.code === 'INVALID_ENTRANCE_CODE') {
      pageStatus.value = 'invalid-code'
      gateErrorMessage.value = error.message
    }
  }
}
</script>

<template>
  <main class="page">
    <div class="container">
      <header class="gate-header">
        <span class="gate-eyebrow">School Main Entrance</span>
        <h1 class="gate-title">Visitor Check-in</h1>
      </header>

      <section v-if="pageStatus === 'loading'" class="card state-card" aria-live="polite">
        <p class="state-title">Verifying entrance code…</p>
        <p class="state-copy">Loading today's destinations.</p>
      </section>

      <section
        v-else-if="pageStatus === 'invalid-code' || pageStatus === 'load-error'"
        class="card state-card"
        role="alert"
      >
        <p class="state-badge error">
          {{ pageStatus === 'invalid-code' ? 'Entrance code inactive' : 'Connection issue' }}
        </p>
        <h2 class="state-heading">
          {{
            pageStatus === 'invalid-code'
              ? 'Please scan the current entrance code'
              : 'Unable to load the form'
          }}
        </h2>
        <p class="state-copy">{{ gateErrorMessage }}</p>
        <button
          v-if="pageStatus === 'load-error'"
          type="button"
          class="btn btn-secondary"
          @click="loadEntrance"
        >
          Try again
        </button>
      </section>

      <section v-else-if="pageStatus === 'confirmed' && confirmedVisit" class="pass-stack">
        <article class="gate-pass" aria-live="polite">
          <div class="pass-banner">
            <div>
              <span class="pass-eyebrow">Main Entrance Pass</span>
              <h2 class="pass-visitor">{{ confirmedVisit.fullName }}</h2>
            </div>
            <span class="pass-status">Checked in</span>
          </div>

          <div class="pass-perforation" aria-hidden="true">
            <span class="notch left"></span>
            <span class="dash"></span>
            <span class="notch right"></span>
          </div>

          <dl class="pass-details">
            <div class="pass-time-row">
              <dt>Check-in time</dt>
              <dd class="pass-time">
                <strong>{{ formatTime(confirmedVisit.checkedInAt) }}</strong>
                <span>{{ formatDate(confirmedVisit.checkedInAt) }}</span>
              </dd>
            </div>
            <div>
              <dt>Destinations</dt>
              <dd>{{ formatDestinations(confirmedVisit.destinations) }}</dd>
            </div>
            <div>
              <dt>Purpose</dt>
              <dd>
                {{
                  confirmedVisit.purposeOther
                    ? `${confirmedVisit.purposeLabel} — ${confirmedVisit.purposeOther}`
                    : confirmedVisit.purposeLabel
                }}
              </dd>
            </div>
            <div v-if="confirmedVisit.personVisited">
              <dt>Person visited</dt>
              <dd>{{ confirmedVisit.personVisited }}</dd>
            </div>
          </dl>

          <p class="pass-reminder">
            This phone remembers your visit. Scan the posted <strong>exit code</strong> at the gate
            when you leave.
          </p>
        </article>

        <button type="button" class="btn btn-secondary full-width" @click="registerAnotherVisitor">
          Register another visitor
        </button>
      </section>

      <template v-else>
        <section
          v-if="activeVisits.length > 0"
          class="remembered-panel"
          aria-label="Remembered active visits"
        >
          <p class="remembered-eyebrow">Active on this phone</p>
          <article
            v-for="visit in activeVisits"
            :key="visit.checkoutToken"
            class="remembered-card"
          >
            <div class="remembered-info">
              <p class="remembered-title">
                Already checked in since
                <span class="tabular">{{ formatTime(visit.checkedInAt) }}</span>
              </p>
              <p class="remembered-meta">
                <strong>{{ visit.fullName }}</strong>
                <span v-if="visit.destinations.length > 0">
                  · {{ formatDestinations(visit.destinations) }}
                </span>
              </p>
            </div>
            <button
              type="button"
              class="btn btn-warn"
              :disabled="checkingOutToken === visit.checkoutToken"
              @click="handleCheckOutAndRegisterAgain(visit)"
            >
              {{
                checkingOutToken === visit.checkoutToken
                  ? 'Checking out…'
                  : 'Check out and register again'
              }}
            </button>
          </article>
          <p class="remembered-hint">
            Registering someone else? Fill out the form below — this phone remembers each visit.
          </p>
        </section>

        <div v-if="noticeMessage" class="alert alert-success" role="status">
          {{ noticeMessage }}
        </div>

        <form class="card form-card" novalidate @submit.prevent="handleCheckIn">
          <div v-if="submitError" class="alert alert-error" role="alert">
            {{ submitError }}
          </div>

          <div class="field">
            <label class="field-label" for="fullName">
              Full name <span class="req" aria-hidden="true">*</span>
            </label>
            <input
              id="fullName"
              v-model="form.fullName"
              type="text"
              autocomplete="name"
              placeholder="e.g. Maria Santos"
              :aria-invalid="Boolean(fieldErrors.fullName)"
              :aria-describedby="fieldErrors.fullName ? 'err-fullName' : undefined"
              required
              @input="clearFieldError('fullName')"
            />
            <p v-if="fieldErrors.fullName" id="err-fullName" class="field-error">
              {{ fieldErrors.fullName }}
            </p>
          </div>

          <div class="field">
            <label class="field-label" for="contactNumber">
              Contact number <span class="req" aria-hidden="true">*</span>
            </label>
            <input
              id="contactNumber"
              v-model="form.contactNumber"
              type="tel"
              inputmode="tel"
              autocomplete="tel"
              placeholder="e.g. 0917 123 4567"
              :aria-invalid="Boolean(fieldErrors.contactNumber)"
              :aria-describedby="fieldErrors.contactNumber ? 'err-contactNumber' : 'hint-contact'"
              required
              @input="clearFieldError('contactNumber')"
            />
            <p id="hint-contact" class="field-hint">Mobile or landline (7 to 15 digits)</p>
            <p v-if="fieldErrors.contactNumber" id="err-contactNumber" class="field-error">
              {{ fieldErrors.contactNumber }}
            </p>
          </div>

          <fieldset class="field fieldset-reset">
            <legend class="field-label">
              Purpose <span class="req" aria-hidden="true">*</span>
            </legend>
            <div class="choice-grid">
              <label
                v-for="item in purposes"
                :key="item.value"
                class="choice-tile"
                :class="{ selected: form.purpose === item.value }"
              >
                <input
                  v-model="form.purpose"
                  type="radio"
                  name="purpose"
                  :value="item.value"
                  class="sr-only"
                  @change="clearFieldError('purpose'); clearFieldError('purposeOther')"
                />
                <span>{{ item.label }}</span>
              </label>
            </div>
            <p v-if="fieldErrors.purpose" class="field-error">{{ fieldErrors.purpose }}</p>

            <div v-if="form.purpose === 'other'" class="nested-input">
              <label class="field-label" for="purposeOther">
                Describe your purpose <span class="req" aria-hidden="true">*</span>
              </label>
              <input
                id="purposeOther"
                v-model="form.purposeOther"
                type="text"
                maxlength="120"
                placeholder="e.g. Campus tour, equipment pickup"
                :aria-invalid="Boolean(fieldErrors.purposeOther)"
                @input="clearFieldError('purposeOther')"
              />
              <p v-if="fieldErrors.purposeOther" class="field-error">
                {{ fieldErrors.purposeOther }}
              </p>
            </div>
          </fieldset>

          <fieldset class="field fieldset-reset">
            <legend class="field-label">
              Destinations <span class="req" aria-hidden="true">*</span>
            </legend>
            <p class="field-hint">Select one or more offices you will visit.</p>
            <div class="choice-grid">
              <label
                v-for="dest in destinations"
                :key="dest.id"
                class="choice-tile"
                :class="{ selected: form.destinationIds.includes(dest.id) }"
              >
                <input
                  type="checkbox"
                  :value="dest.id"
                  :checked="form.destinationIds.includes(dest.id)"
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
              <label class="field-label" for="otherDestinationText">
                Specify other destination <span class="req" aria-hidden="true">*</span>
              </label>
              <input
                id="otherDestinationText"
                v-model="form.otherDestinationText"
                type="text"
                maxlength="120"
                placeholder="e.g. Science Building, Gymnasium"
                :aria-invalid="Boolean(fieldErrors.otherDestinationText)"
                @input="clearFieldError('otherDestinationText')"
              />
              <p v-if="fieldErrors.otherDestinationText" class="field-error">
                {{ fieldErrors.otherDestinationText }}
              </p>
            </div>
          </fieldset>

          <div class="field">
            <label class="field-label" for="personVisited">
              Person visited <span class="optional">(optional)</span>
            </label>
            <input
              id="personVisited"
              v-model="form.personVisited"
              type="text"
              maxlength="120"
              placeholder="Name of staff or person you are meeting"
              :aria-invalid="Boolean(fieldErrors.personVisited)"
            />
            <p v-if="fieldErrors.personVisited" class="field-error">
              {{ fieldErrors.personVisited }}
            </p>
          </div>

          <p class="privacy-notice">
            <strong>Privacy notice:</strong> Your name, contact number, and visit details are
            logged for campus security in line with the Data Privacy Act of 2012 (RA 10173),
            visible only to authorized school staff, and anonymized after one year.
          </p>

          <button type="submit" class="btn btn-primary full-width" :disabled="isSubmitting">
            {{ isSubmitting ? 'Checking in…' : 'Check in' }}
          </button>
        </form>
      </template>
    </div>
  </main>
</template>

<style scoped>
.page {
  min-height: 100dvh;
  padding: 20px 16px 40px;
}

.container {
  width: 100%;
  max-width: 500px;
  margin: 0 auto;
  display: grid;
  gap: 16px;
}

.gate-header {
  padding: 4px 2px;
}

.gate-eyebrow {
  display: inline-block;
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
}

.gate-title {
  margin: 4px 0 0;
  font-size: clamp(1.65rem, 5vw, 2rem);
  line-height: 1.15;
  letter-spacing: -0.02em;
}

.card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 20px;
}

.state-card {
  display: grid;
  gap: 10px;
}

.state-title {
  margin: 0;
  font-weight: 600;
}

.state-heading {
  margin: 0;
  font-size: 1.2rem;
  line-height: 1.25;
}

.state-copy {
  margin: 0;
  color: var(--ink-muted);
}

.state-badge {
  margin: 0;
  width: fit-content;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 700;
}

.state-badge.error {
  color: var(--status-error);
  background: var(--status-error-bg);
}

/* Remembered active visits banner (FR-07) */
.remembered-panel {
  background: var(--status-warn-bg);
  border: 1.5px solid var(--status-warn-border);
  border-radius: var(--radius-lg);
  padding: 16px;
  display: grid;
  gap: 12px;
}

.remembered-eyebrow {
  margin: 0;
  font-size: 0.75rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--status-warn);
}

.remembered-card {
  background: var(--bg-surface);
  border: 1px solid rgba(245, 158, 11, 0.45);
  border-radius: var(--radius-md);
  padding: 14px;
  display: grid;
  gap: 10px;
}

.remembered-title {
  margin: 0;
  font-weight: 700;
  font-size: 0.98rem;
  color: var(--ink-primary);
}

.remembered-meta {
  margin: 4px 0 0;
  font-size: 0.9rem;
  color: var(--ink-muted);
}

.remembered-hint {
  margin: 0;
  font-size: 0.86rem;
  color: var(--status-warn);
}

.tabular {
  font-variant-numeric: tabular-nums;
}

/* Registration Form */
.form-card {
  display: grid;
  gap: 20px;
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
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--ink-primary);
}

.req {
  color: var(--status-error);
}

.optional {
  font-weight: 400;
  color: var(--ink-muted);
  font-size: 0.85rem;
}

input[type='text'],
input[type='tel'] {
  width: 100%;
  min-height: 48px;
  padding: 11px 14px;
  font-size: 1rem;
  background: var(--bg-surface);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

input[type='text']:focus,
input[type='tel']:focus {
  border-color: var(--accent);
  outline: none;
  box-shadow: 0 0 0 3px rgba(14, 116, 144, 0.2);
}

input[aria-invalid='true'] {
  border-color: var(--status-error);
}

.field-hint {
  margin: 0;
  font-size: 0.84rem;
  color: var(--ink-muted);
}

.field-error {
  margin: 0;
  font-size: 0.86rem;
  font-weight: 600;
  color: var(--status-error);
}

.choice-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 2px;
}

@media (max-width: 360px) {
  .choice-grid {
    grid-template-columns: 1fr;
  }
}

.choice-tile {
  position: relative;
  min-height: 48px;
  padding: 10px 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  font-size: 0.92rem;
  font-weight: 500;
  line-height: 1.25;
  background: var(--bg-canvas);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  cursor: pointer;
  user-select: none;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}

.choice-tile.selected {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--ink-primary);
  font-weight: 700;
}

.choice-tile:has(input:focus-visible) {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.nested-input {
  margin-top: 10px;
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

.privacy-notice {
  margin: 0;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  font-size: 0.84rem;
  line-height: 1.45;
  color: var(--ink-muted);
}

.alert {
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  font-size: 0.92rem;
  font-weight: 600;
}

.alert-error {
  color: var(--status-error);
  background: var(--status-error-bg);
}

.alert-success {
  color: var(--status-active);
  background: var(--status-active-bg);
}

/* Buttons */
.btn {
  min-height: 48px;
  padding: 12px 18px;
  border: 1.5px solid transparent;
  border-radius: var(--radius-sm);
  font-size: 1rem;
  font-weight: 700;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  transition: background-color 0.15s ease, opacity 0.15s ease;
}

.btn:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.btn-primary {
  background: var(--accent);
  color: #ffffff;
}

.btn-primary:hover:not(:disabled) {
  background: var(--accent-hover);
}

.btn-secondary {
  background: var(--bg-surface);
  color: var(--ink-primary);
  border-color: var(--border);
}

.btn-secondary:hover:not(:disabled) {
  background: var(--bg-subtle);
}

.btn-warn {
  background: var(--ink-primary);
  color: #ffffff;
  font-size: 0.92rem;
}

.full-width {
  width: 100%;
}

/* Signature Digital Gate Pass Confirmation (FR-05) */
.pass-stack {
  display: grid;
  gap: 14px;
}

.gate-pass {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}

.pass-banner {
  background: var(--ink-primary);
  color: #ffffff;
  padding: 20px;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.pass-eyebrow {
  display: block;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #93c5fd;
}

.pass-visitor {
  margin: 4px 0 0;
  font-size: 1.35rem;
  line-height: 1.2;
}

.pass-status {
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 700;
  background: var(--status-active-bg);
  color: var(--status-active);
  white-space: nowrap;
}

.pass-perforation {
  position: relative;
  height: 18px;
  display: flex;
  align-items: center;
}

.pass-perforation .dash {
  width: 100%;
  border-top: 2px dashed var(--border);
}

.pass-perforation .notch {
  position: absolute;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: var(--bg-canvas);
  border: 1px solid var(--border);
}

.pass-perforation .notch.left {
  left: -10px;
}

.pass-perforation .notch.right {
  right: -10px;
}

.pass-details {
  margin: 0;
  padding: 8px 20px 18px;
  display: grid;
  gap: 14px;
}

.pass-details dt {
  font-size: 0.78rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-muted);
}

.pass-details dd {
  margin: 3px 0 0;
  font-size: 1rem;
  font-weight: 500;
}

.pass-time {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-variant-numeric: tabular-nums;
}

.pass-time strong {
  font-size: 1.4rem;
  color: var(--ink-primary);
}

.pass-time span {
  font-size: 0.9rem;
  color: var(--ink-muted);
}

.pass-reminder {
  margin: 0;
  padding: 14px 20px;
  background: var(--bg-subtle);
  font-size: 0.88rem;
  color: var(--ink-muted);
  border-top: 1px solid var(--border);
}
</style>
