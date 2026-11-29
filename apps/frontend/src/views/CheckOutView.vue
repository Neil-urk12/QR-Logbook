<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  ApiError,
  confirmExitCheckout,
  fetchExitPreview,
  type ExitCheckoutResult,
  type RememberedActiveVisit,
} from '@/lib/public-api'
import {
  forgetCheckoutTokens,
  getRememberedTokens,
  syncRememberedTokens,
} from '@/lib/remembered-visits'
import { formatDate, formatDestinations, formatTime } from '@/lib/visit-format'

const route = useRoute()

const exitCode = computed(() => {
  const raw = route.query.code
  if (typeof raw === 'string') return raw.trim()
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0].trim()
  return ''
})

type PageStatus = 'loading' | 'invalid-code' | 'load-error' | 'empty' | 'ready' | 'confirmed'

const pageStatus = ref<PageStatus>('loading')
const errorMessage = ref('')
const submitError = ref('')
const activeVisits = ref<RememberedActiveVisit[]>([])
const selectedTokens = ref<string[]>([])
const isSubmitting = ref(false)
const checkoutResult = ref<ExitCheckoutResult | null>(null)
const remainingActiveCount = ref(0)

async function loadExitPreview() {
  const code = exitCode.value
  checkoutResult.value = null
  submitError.value = ''
  errorMessage.value = ''
  remainingActiveCount.value = 0

  if (!code) {
    pageStatus.value = 'invalid-code'
    errorMessage.value =
      'No exit code was provided. Scan the exit code posted at the school main entrance.'
    return
  }

  pageStatus.value = 'loading'

  try {
    const remembered = getRememberedTokens()
    const visits = await fetchExitPreview(code, remembered)
    activeVisits.value = visits
    syncRememberedTokens(visits.map((visit) => visit.checkoutToken))
    // Pre-tick all remembered active visits per FR-12.
    selectedTokens.value = visits.map((visit) => visit.checkoutToken)
    pageStatus.value = visits.length === 0 ? 'empty' : 'ready'
  } catch (error) {
    if (error instanceof ApiError && error.code === 'INVALID_EXIT_CODE') {
      pageStatus.value = 'invalid-code'
      errorMessage.value = error.message
    } else {
      pageStatus.value = 'load-error'
      errorMessage.value =
        'Unable to reach the visitor logbook right now. Please try again or see the guard.'
    }
  }
}

watch(exitCode, loadExitPreview, { immediate: true })

function toggleSelection(token: string) {
  const index = selectedTokens.value.indexOf(token)
  if (index === -1) {
    selectedTokens.value.push(token)
  } else {
    selectedTokens.value.splice(index, 1)
  }
}

async function handleConfirmCheckout() {
  if (selectedTokens.value.length === 0) return

  isSubmitting.value = true
  submitError.value = ''

  try {
    const requestedTokens = [...selectedTokens.value]
    const result = await confirmExitCheckout(exitCode.value, requestedTokens)
    // Remove all confirmed tokens (including any already closed concurrently by a guard).
    const closedSet = new Set([...requestedTokens, ...result.checkedOutTokens])
    forgetCheckoutTokens(Array.from(closedSet))
    const remaining = activeVisits.value.filter(
      (visit) => !closedSet.has(visit.checkoutToken),
    )
    remainingActiveCount.value = remaining.length
    checkoutResult.value = result
    pageStatus.value = 'confirmed'
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'INVALID_EXIT_CODE') {
        pageStatus.value = 'invalid-code'
        errorMessage.value = error.message
        return
      }
      if (error.code === 'ALREADY_CHECKED_OUT') {
        await loadExitPreview()
        submitError.value = error.message
        return
      }
      submitError.value = error.message
    } else {
      submitError.value =
        'Unable to check out right now. Check your connection and try again, or see the guard.'
    }
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <main class="page">
    <div class="container">
      <header class="gate-header">
        <span class="gate-eyebrow">School Main Entrance</span>
        <h1 class="gate-title">Visitor Check-out</h1>
      </header>

      <section v-if="pageStatus === 'loading'" class="card state-card" aria-live="polite">
        <p class="state-title">Verifying exit code…</p>
        <p class="state-copy">Checking active visits remembered by this phone.</p>
      </section>

      <section
        v-else-if="pageStatus === 'invalid-code' || pageStatus === 'load-error'"
        class="card state-card"
        role="alert"
      >
        <p class="state-badge error">
          {{ pageStatus === 'invalid-code' ? 'Exit code inactive' : 'Connection issue' }}
        </p>
        <h2 class="state-heading">
          {{
            pageStatus === 'invalid-code'
              ? 'Please scan the current exit code'
              : 'Unable to load check-out'
          }}
        </h2>
        <p class="state-copy">{{ errorMessage }}</p>
        <button
          v-if="pageStatus === 'load-error'"
          type="button"
          class="btn btn-secondary"
          @click="loadExitPreview"
        >
          Try again
        </button>
      </section>

      <section v-else-if="pageStatus === 'empty'" class="card state-card" role="status">
        <p class="state-badge info">No remembered visits</p>
        <h2 class="state-heading">Please see the guard to check out</h2>
        <p class="state-copy">
          This browser has no active visits on record. If you registered on another phone, cleared
          browser data, or were registered manually, ask the guard at the main entrance to check you
          out.
        </p>
      </section>

      <section v-else-if="pageStatus === 'confirmed' && checkoutResult" class="pass-stack">
        <article class="gate-pass" aria-live="polite">
          <div class="pass-banner">
            <div>
              <span class="pass-eyebrow">Exit Recorded</span>
              <h2 class="pass-visitor">
                {{
                  checkoutResult.checkedOutVisitors.length === 1
                    ? checkoutResult.checkedOutVisitors[0]?.fullName
                    : `${checkoutResult.checkedOutVisitors.length} visitors checked out`
                }}
              </h2>
            </div>
            <span class="pass-status">Checked out</span>
          </div>

          <div class="pass-perforation" aria-hidden="true">
            <span class="notch left"></span>
            <span class="dash"></span>
            <span class="notch right"></span>
          </div>

          <dl class="pass-details">
            <div>
              <dt>Check-out time</dt>
              <dd class="pass-time">
                <strong>{{ formatTime(checkoutResult.checkedOutAt) }}</strong>
                <span>{{ formatDate(checkoutResult.checkedOutAt) }}</span>
              </dd>
            </div>
            <div v-if="checkoutResult.checkedOutVisitors.length > 1">
              <dt>Visitors</dt>
              <dd>
                {{ checkoutResult.checkedOutVisitors.map((v) => v.fullName).join(', ') }}
              </dd>
            </div>
            <div v-if="checkoutResult.checkedOutChildCount > 0">
              <dt>Accompanied children</dt>
              <dd>
                {{ checkoutResult.checkedOutChildCount }} linked
                {{ checkoutResult.checkedOutChildCount === 1 ? 'child visit' : 'child visits' }}
                checked out automatically.
              </dd>
            </div>
          </dl>

          <p v-if="remainingActiveCount > 0" class="pass-reminder">
            {{ remainingActiveCount }} other active
            {{ remainingActiveCount === 1 ? 'visit remains' : 'visits remain' }} remembered on this
            phone.
          </p>
          <p v-else class="pass-reminder">Thank you for visiting. Have a safe trip home.</p>
        </article>
      </section>

      <section v-else class="card form-card">
        <div v-if="submitError" class="alert alert-error" role="alert">
          {{ submitError }}
        </div>

        <div>
          <h2 class="section-heading">Active visits on this phone</h2>
          <p class="section-copy">
            Confirm the visitors leaving now. Any child linked to a checked-out guardian will also
            be checked out.
          </p>
        </div>

        <div class="visit-list" role="group" aria-label="Visits to check out">
          <label
            v-for="visit in activeVisits"
            :key="visit.checkoutToken"
            class="visit-option"
            :class="{ selected: selectedTokens.includes(visit.checkoutToken) }"
          >
            <input
              type="checkbox"
              :value="visit.checkoutToken"
              :checked="selectedTokens.includes(visit.checkoutToken)"
              :disabled="isSubmitting"
              @change="toggleSelection(visit.checkoutToken)"
            />
            <span class="visit-body">
              <strong>{{ visit.fullName }}</strong>
              <span class="visit-meta">
                Checked in at <span class="tabular">{{ formatTime(visit.checkedInAt) }}</span>
                <template v-if="visit.destinations.length > 0">
                  · {{ formatDestinations(visit.destinations) }}
                </template>
              </span>
            </span>
          </label>
        </div>

        <button
          type="button"
          class="btn btn-primary full-width"
          :disabled="isSubmitting || selectedTokens.length === 0"
          @click="handleConfirmCheckout"
        >
          {{
            isSubmitting
              ? 'Checking out…'
              : `Confirm check-out (${selectedTokens.length})`
          }}
        </button>
      </section>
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

.state-badge.info {
  color: var(--accent);
  background: var(--accent-soft);
}

.form-card {
  display: grid;
  gap: 16px;
}

.section-heading {
  margin: 0 0 4px;
  font-size: 1.1rem;
}

.section-copy {
  margin: 0;
  font-size: 0.92rem;
  color: var(--ink-muted);
}

.visit-list {
  display: grid;
  gap: 10px;
}

.visit-option {
  min-height: 56px;
  padding: 12px 14px;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  border: 1.5px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  cursor: pointer;
}

.visit-option.selected {
  background: var(--accent-soft);
  border-color: var(--accent);
}

.visit-option input[type='checkbox'] {
  width: 22px;
  height: 22px;
  margin-top: 2px;
  accent-color: var(--accent);
  flex-shrink: 0;
}

.visit-body {
  display: grid;
  gap: 2px;
}

.visit-meta {
  font-size: 0.88rem;
  color: var(--ink-muted);
}

.tabular {
  font-variant-numeric: tabular-nums;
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

.full-width {
  width: 100%;
}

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
  background: var(--bg-subtle);
  color: var(--ink-primary);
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
