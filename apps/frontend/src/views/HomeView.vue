<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { RouterLink } from 'vue-router'

type ServiceStatus = 'checking' | 'online' | 'offline'
type PassStageId = 'entrance' | 'active' | 'exit'

interface PassStage {
  id: PassStageId
  step: string
  tabLabel: string
  eyebrow: string
  headline: string
  badge: string
  badgeTone: 'teal' | 'green' | 'navy'
  rows: Array<{ label: string; value: string; mono?: boolean }>
  footnote: string
}

const HEALTH_CHECK_TIMEOUT_MS = 5_000

const apiStatus = ref<ServiceStatus>('checking')
const activeStageId = ref<PassStageId>('active')
const schoolClock = ref(formatSchoolClock(new Date()))
const tabElements = new Map<PassStageId, HTMLElement>()
let clockTimer: ReturnType<typeof setInterval> | null = null
let healthAbortController: AbortController | null = null
let isUnmounted = false

function setTabRef(stageId: PassStageId, el: unknown) {
  if (el instanceof HTMLElement) {
    tabElements.set(stageId, el)
  } else {
    tabElements.delete(stageId)
  }
}

function formatSchoolClock(date: Date): string {
  try {
    const time = new Intl.DateTimeFormat('en-PH', {
      timeZone: 'Asia/Manila',
      hour: 'numeric',
      minute: '2-digit',
    }).format(date)
    return `${time} PHT`
  } catch {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(date)
  }
}

const passStages = computed<PassStage[]>(() => [
  {
    id: 'entrance',
    step: '01',
    tabLabel: 'Entrance',
    eyebrow: 'Entrance Code Scan',
    headline: 'Visitor Check-in Form',
    badge: 'Arrive',
    badgeTone: 'teal',
    rows: [
      { label: 'Gate path', value: '/check-in?code=…', mono: true },
      { label: 'Fields required', value: 'Full name, contact number, purpose, destinations' },
      { label: 'Destinations', value: 'Registrar, Cashier, Admissions, Clinic, or Other' },
      { label: 'Clock source', value: 'Server clock (PHT · UTC+8)', mono: true },
    ],
    footnote:
      'One phone can register several visitors. Outdated printed codes are rejected at once.',
  },
  {
    id: 'active',
    step: '02',
    tabLabel: 'Active',
    eyebrow: 'Main Entrance Pass',
    headline: 'Maria Santos',
    badge: 'Checked in',
    badgeTone: 'green',
    rows: [
      { label: 'Check-in time', value: schoolClock.value, mono: true },
      { label: 'Destinations', value: 'Registrar · Cashier' },
      { label: 'Purpose', value: 'Document request' },
      { label: 'Accompanied by', value: 'Optional child link at the guard desk' },
    ],
    footnote:
      'Your phone remembers a private check-out token while the guard sees active visits live.',
  },
  {
    id: 'exit',
    step: '03',
    tabLabel: 'Exit',
    eyebrow: 'Exit Code Scan',
    headline: 'Confirm Departure',
    badge: 'Checked out',
    badgeTone: 'navy',
    rows: [
      { label: 'Gate path', value: '/check-out?code=…', mono: true },
      { label: 'Remembered visits', value: 'Pre-ticked active visits on this phone' },
      { label: 'Child visits', value: 'Linked children check out with their guardian' },
      { label: 'Closing time', value: 'Unclosed visits auto-close at daily closing time' },
    ],
    footnote:
      'No public search by name. Cleared browser data or switched phones? Ask the guard.',
  },
])

const activeStage = computed(
  () => passStages.value.find((stage) => stage.id === activeStageId.value) ?? passStages.value[1]!,
)

function selectStage(stageId: PassStageId) {
  activeStageId.value = stageId
}

function handleTabKeydown(event: KeyboardEvent, index: number) {
  const stages = passStages.value
  if (stages.length === 0) return

  let nextIndex: number | null = null
  if (event.key === 'ArrowRight') {
    nextIndex = (index + 1) % stages.length
  } else if (event.key === 'ArrowLeft') {
    nextIndex = (index - 1 + stages.length) % stages.length
  } else if (event.key === 'Home') {
    nextIndex = 0
  } else if (event.key === 'End') {
    nextIndex = stages.length - 1
  }

  if (nextIndex === null) return
  event.preventDefault()
  const targetStage = stages[nextIndex]
  if (!targetStage) return
  activeStageId.value = targetStage.id
  tabElements.get(targetStage.id)?.focus()
}

onMounted(async () => {
  clockTimer = setInterval(() => {
    schoolClock.value = formatSchoolClock(new Date())
  }, 15_000)

  const controller = new AbortController()
  healthAbortController = controller
  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, HEALTH_CHECK_TIMEOUT_MS)

  try {
    const res = await fetch('/api/health', { signal: controller.signal })
    if (!isUnmounted && !controller.signal.aborted) {
      apiStatus.value = res.ok ? 'online' : 'offline'
    }
  } catch {
    if (!isUnmounted && (!controller.signal.aborted || timedOut)) {
      apiStatus.value = 'offline'
    }
  } finally {
    clearTimeout(timeoutId)
    if (healthAbortController === controller) {
      healthAbortController = null
    }
  }
})

onUnmounted(() => {
  isUnmounted = true
  if (clockTimer !== null) {
    clearInterval(clockTimer)
    clockTimer = null
  }
  if (healthAbortController !== null) {
    healthAbortController.abort()
    healthAbortController = null
  }
})
</script>

<template>
  <div class="landing-page">
    <header class="gate-topbar">
      <div class="shell topbar-inner">
        <div class="brand-lockup">
          <svg
            class="brand-mark"
            width="34"
            height="34"
            viewBox="0 0 34 34"
            fill="none"
            aria-hidden="true"
          >
            <rect width="34" height="34" rx="9" fill="#0F233A" />
            <path
              d="M9 26V14.5C9 10.3579 12.3579 7 16.5 7H17.5C21.6421 7 25 10.3579 25 14.5V26"
              stroke="#E0F2F7"
              stroke-width="2.2"
              stroke-linecap="round"
            />
            <path
              d="M13.5 18.5L16 21L21 15.5"
              stroke="#F59E0B"
              stroke-width="2.3"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <div>
            <span class="brand-title">Visitor Logbook</span>
            <span class="brand-sub">School Main Entrance</span>
          </div>
        </div>

        <div class="topbar-actions">
          <div class="service-pill" :data-state="apiStatus" role="status" aria-live="polite">
            <span class="service-dot" aria-hidden="true"></span>
            <span v-if="apiStatus === 'checking'">Checking service…</span>
            <span v-else-if="apiStatus === 'online'">Entrance service ready</span>
            <span v-else>Offline — paper logbook active</span>
          </div>
          <RouterLink to="/login" class="staff-nav-link">Staff sign in</RouterLink>
        </div>
      </div>
    </header>

    <main>
      <section class="hero-band">
        <div class="shell hero-grid">
          <div class="hero-copy">
            <p class="gate-kicker">
              <span class="kicker-tag" aria-hidden="true">GATE</span>
              <span>Main Entrance · Digital Visitor Log</span>
            </p>

            <h1 class="hero-headline">Check in at the gate in under a minute.</h1>

            <p class="hero-lead">
              Parents, alumni, deliveries, and outside visitors register right in their phone
              browser using the posted entrance code — no app to install and no account required.
            </p>

            <div class="gate-guidance" aria-label="How to register at the main entrance">
              <div class="guidance-item">
                <span class="guidance-marker">QR</span>
                <div>
                  <span class="guidance-title">Have a smartphone?</span>
                  <p>
                    Point your camera at the posted <strong>Entrance code</strong> at the gate to
                    open the check-in form.
                  </p>
                </div>
              </div>

              <div class="guidance-item">
                <span class="guidance-marker desk">DESK</span>
                <div>
                  <span class="guidance-title">No phone, or visiting with a child?</span>
                  <p>
                    See the <strong>Guard</strong> at the entrance desk for manual check-in and
                    linked child registration.
                  </p>
                </div>
              </div>
            </div>

            <div class="hero-actions">
              <a href="#visit-flow" class="btn-gate-primary">See how check-in works</a>
              <RouterLink to="/login" class="btn-gate-secondary">
                Guard &amp; Admin sign in
              </RouterLink>
            </div>
          </div>

          <div class="hero-specimen">
            <article class="pass-specimen" aria-label="Interactive sample Main Entrance Pass">
              <div class="pass-cap">
                <div class="lanyard-slot" aria-hidden="true"></div>
                <div class="pass-cap-row">
                  <div>
                    <span class="pass-sample-tag">Sample Pass Preview</span>
                    <p class="pass-eyebrow">{{ activeStage.eyebrow }}</p>
                    <h2 class="pass-headline">{{ activeStage.headline }}</h2>
                  </div>
                  <span class="pass-badge" :data-tone="activeStage.badgeTone">
                    {{ activeStage.badge }}
                  </span>
                </div>

                <div class="pass-tabs" role="tablist" aria-label="Visit stage preview">
                  <button
                    v-for="(stage, idx) in passStages"
                    :id="`tab-${stage.id}`"
                    :key="stage.id"
                    :ref="(el) => setTabRef(stage.id, el)"
                    type="button"
                    role="tab"
                    class="pass-tab"
                    :class="{ active: activeStageId === stage.id }"
                    :tabindex="activeStageId === stage.id ? 0 : -1"
                    :aria-selected="activeStageId === stage.id"
                    :aria-controls="`panel-${stage.id}`"
                    @click="selectStage(stage.id)"
                    @keydown="handleTabKeydown($event, idx)"
                  >
                    <span class="tab-step">{{ stage.step }}</span>
                    <span>{{ stage.tabLabel }}</span>
                  </button>
                </div>
              </div>

              <div class="pass-perforation" aria-hidden="true">
                <span class="notch left"></span>
                <span class="dash"></span>
                <span class="notch right"></span>
              </div>

              <div
                :id="`panel-${activeStage.id}`"
                role="tabpanel"
                :aria-labelledby="`tab-${activeStage.id}`"
                tabindex="0"
                class="pass-body"
              >
                <dl class="pass-spec-list">
                  <div v-for="row in activeStage.rows" :key="row.label" class="pass-spec-row">
                    <dt>{{ row.label }}</dt>
                    <dd :class="{ mono: row.mono }">{{ row.value }}</dd>
                  </div>
                </dl>
              </div>

              <p class="pass-footnote">{{ activeStage.footnote }}</p>
            </article>
          </div>
        </div>
      </section>

      <section id="visit-flow" class="flow-band" aria-labelledby="flow-heading">
        <div class="shell">
          <div class="section-head">
            <p class="section-eyebrow">Visit Lifecycle</p>
            <h2 id="flow-heading" class="section-title">Three steps from arrival to departure.</h2>
          </div>

          <ol class="flow-rail">
            <li class="flow-step">
              <div class="step-header">
                <span class="step-index">01</span>
                <span class="step-tag">Entrance code</span>
              </div>
              <h3>Scan and register</h3>
              <p>
                Scanning the entrance code opens the form directly in your browser. Enter your full
                name, contact number, purpose, one or more destinations, and an optional person
                visited.
              </p>
            </li>

            <li class="flow-step">
              <div class="step-header">
                <span class="step-index">02</span>
                <span class="step-tag">Active visit</span>
              </div>
              <h3>Keep your visit on this phone</h3>
              <p>
                The server timestamps your check-in and returns a confirmation pass. Your phone
                remembers your visit locally — and can register multiple visitors on the same
                device.
              </p>
            </li>

            <li class="flow-step">
              <div class="step-header">
                <span class="step-index">03</span>
                <span class="step-tag">Exit code</span>
              </div>
              <h3>Scan at the gate to leave</h3>
              <p>
                Scanning the posted exit code lists active visits remembered on your phone, already
                ticked. Confirm once to check out — linked child visits end at the same time.
              </p>
            </li>
          </ol>
        </div>
      </section>

      <section class="support-band" aria-label="Guard desk support and privacy commitments">
        <div class="shell support-grid">
          <article class="desk-card">
            <p class="card-eyebrow amber">At the Guard Desk</p>
            <h2 class="card-title">Help for visitors without a phone or with children</h2>

            <dl class="rule-list">
              <div class="rule-row">
                <dt>Manual check-in</dt>
                <dd>
                  If you do not have a smartphone or data connection, the guard enters your visit
                  from the gate dashboard with the same required fields.
                </dd>
              </div>
              <div class="rule-row">
                <dt>Accompanied children</dt>
                <dd>
                  The guard links a child's visit to the guardian's active visit, shares the
                  guardian's contact number, and checks the child out automatically with the
                  guardian.
                </dd>
              </div>
              <div class="rule-row">
                <dt>Lost browser session</dt>
                <dd>
                  If you cleared your browser or switched phones, ask the guard at the main
                  entrance to check out your active visit.
                </dd>
              </div>
            </dl>

            <p class="scope-note">
              Only outside visitors register here. Enrolled students and school employees do not
              use the visitor logbook.
            </p>
          </article>

          <article class="privacy-card">
            <p class="card-eyebrow ice">Privacy &amp; Security · RA 10173</p>
            <h2 class="card-title light">Built for campus security and data privacy.</h2>

            <dl class="privacy-list">
              <div class="privacy-row">
                <dt>No public name search</dt>
                <dd>
                  Public entrance and exit pages never search visits by name. Only signed-in guards
                  and administrators can view the logbook.
                </dd>
              </div>
              <div class="privacy-row">
                <dt>Regenerable gate codes</dt>
                <dd>
                  Administrators can print and rotate the entrance and exit codes at any time,
                  disabling outdated copies immediately.
                </dd>
              </div>
              <div class="privacy-row">
                <dt>Server clock &amp; closing time</dt>
                <dd>
                  All timestamps use the server clock. Any active visit left open at daily closing
                  time is auto-closed automatically.
                </dd>
              </div>
              <div class="privacy-row">
                <dt>One-year anonymization</dt>
                <dd>
                  Visitor name, contact number, and person visited are cleared after one year while
                  non-personal counts remain for reports.
                </dd>
              </div>
            </dl>
          </article>
        </div>
      </section>
    </main>

    <footer class="gate-footer">
      <div class="shell footer-inner">
        <div class="footer-status">
          <p class="footer-title">School Main Entrance Visitor Logbook</p>
          <p class="footer-meta">
            <template v-if="apiStatus === 'offline'">
              Entrance log service unavailable — use the paper logbook with the guard.
            </template>
            <template v-else>
              Replaces the handwritten gate logbook. A paper logbook stays on standby for outages.
            </template>
          </p>
        </div>

        <div class="footer-staff">
          <span class="footer-role-hint">Guards &amp; Administrators</span>
          <RouterLink to="/login" class="footer-login-link">Staff sign in →</RouterLink>
        </div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.landing-page {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  background-color: var(--bg-canvas);
  color: var(--ink-primary);
}

.shell {
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: 0 20px;
}

/* Top Bar */
.gate-topbar {
  border-bottom: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(8px);
  position: sticky;
  top: 0;
  z-index: 20;
}

.topbar-inner {
  min-height: 64px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-top: 10px;
  padding-bottom: 10px;
}

.brand-lockup {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.brand-mark {
  flex-shrink: 0;
}

.brand-title {
  display: block;
  font-family: var(--font-display);
  font-weight: 800;
  font-size: 1.05rem;
  letter-spacing: -0.02em;
  line-height: 1.15;
}

.brand-sub {
  display: block;
  font-size: 0.78rem;
  color: var(--ink-muted);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.service-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--ink-muted);
}

.service-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--ink-muted);
  flex-shrink: 0;
}

.service-pill[data-state='online'] .service-dot {
  background: var(--status-active);
}

.service-pill[data-state='offline'] {
  border-color: rgba(185, 28, 28, 0.35);
  background: var(--status-error-bg);
  color: var(--status-error);
}

.service-pill[data-state='offline'] .service-dot {
  background: var(--status-error);
}

.staff-nav-link {
  display: inline-flex;
  align-items: center;
  min-height: 40px;
  padding: 0 14px;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--border);
  background: var(--bg-surface);
  color: var(--ink-primary);
  font-size: 0.88rem;
  font-weight: 600;
  text-decoration: none;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease;
}

.staff-nav-link:hover {
  background: var(--bg-subtle);
  border-color: var(--ink-muted);
}

/* Hero Section */
.hero-band {
  position: relative;
  padding: 44px 0 56px;
  background-image:
    linear-gradient(to right, rgba(15, 35, 58, 0.045) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(15, 35, 58, 0.045) 1px, transparent 1px);
  background-size: 32px 32px;
  border-bottom: 1px solid var(--border);
}

.hero-band::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(243, 246, 250, 0.15) 0%, rgba(243, 246, 250, 0.92) 100%);
  pointer-events: none;
}

.hero-grid {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr);
  gap: 40px;
  align-items: center;
}

.hero-copy {
  animation: gateRise 0.42s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.gate-kicker {
  margin: 0 0 14px;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ink-muted);
}

.kicker-tag {
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--status-warn-bg);
  border: 1px solid rgba(217, 119, 6, 0.35);
  color: var(--status-warn);
}

.hero-headline {
  margin: 0 0 16px;
  font-family: var(--font-display);
  font-weight: 800;
  font-size: clamp(2.15rem, 4.4vw, 3.25rem);
  line-height: 1.06;
  letter-spacing: -0.03em;
  max-width: 15ch;
}

.hero-lead {
  margin: 0 0 24px;
  font-size: 1.06rem;
  line-height: 1.55;
  color: var(--ink-muted);
  max-width: 52ch;
}

.gate-guidance {
  display: grid;
  gap: 10px;
  margin-bottom: 24px;
  max-width: 540px;
}

.guidance-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 12px;
  align-items: start;
  padding: 13px 15px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-card);
}

.guidance-marker {
  min-width: 44px;
  padding: 4px 8px;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 0.74rem;
  font-weight: 600;
  text-align: center;
  letter-spacing: 0.05em;
  margin-top: 2px;
}

.guidance-marker.desk {
  background: var(--status-warn-bg);
  color: var(--status-warn);
}

.guidance-title {
  display: block;
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--ink-primary);
}

.guidance-item p {
  margin: 2px 0 0;
  font-size: 0.9rem;
  color: var(--ink-muted);
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.btn-gate-primary,
.btn-gate-secondary {
  min-height: 46px;
  padding: 11px 18px;
  border-radius: var(--radius-sm);
  font-size: 0.95rem;
  font-weight: 700;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease;
}

.btn-gate-primary {
  background: var(--accent);
  color: #ffffff;
}

.btn-gate-primary:hover {
  background: var(--accent-hover);
}

.btn-gate-secondary {
  background: var(--bg-surface);
  color: var(--ink-primary);
  border: 1.5px solid var(--border);
}

.btn-gate-secondary:hover {
  background: var(--bg-subtle);
  border-color: var(--ink-muted);
}

/* Signature Interactive Main Entrance Pass Specimen */
.hero-specimen {
  display: flex;
  justify-content: center;
  animation: gateRise 0.48s 0.06s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.pass-specimen {
  width: 100%;
  max-width: 430px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: 0 18px 38px rgba(15, 35, 58, 0.1);
  overflow: hidden;
}

.pass-cap {
  background: var(--ink-primary);
  color: #ffffff;
  padding: 14px 20px 18px;
  display: grid;
  gap: 14px;
}

.lanyard-slot {
  width: 60px;
  height: 11px;
  margin: 0 auto;
  border-radius: 999px;
  background: var(--bg-canvas);
  border: 1px solid rgba(255, 255, 255, 0.22);
  box-shadow: inset 0 2px 3px rgba(15, 35, 58, 0.35);
}

.pass-cap-row {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.pass-sample-tag {
  display: inline-block;
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #fcd34d;
  margin-bottom: 4px;
}

.pass-eyebrow {
  margin: 0;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #93c5fd;
}

.pass-headline {
  margin: 3px 0 0;
  font-family: var(--font-display);
  font-size: 1.32rem;
  line-height: 1.2;
}

.pass-badge {
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 700;
  white-space: nowrap;
}

.pass-badge[data-tone='green'] {
  background: var(--status-active-bg);
  color: var(--status-active);
}

.pass-badge[data-tone='teal'] {
  background: var(--accent-soft);
  color: var(--accent-hover);
}

.pass-badge[data-tone='navy'] {
  background: rgba(255, 255, 255, 0.16);
  color: #f8fafc;
}

.pass-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.pass-tab {
  min-height: 44px;
  padding: 6px 8px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #cbd5e1;
  font-size: 0.78rem;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  display: grid;
  justify-items: start;
  gap: 2px;
  text-align: left;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}

.pass-tab:hover {
  background: rgba(255, 255, 255, 0.13);
  color: #ffffff;
}

.pass-tab.active {
  background: var(--bg-surface);
  border-color: var(--bg-surface);
  color: var(--ink-primary);
}

.tab-step {
  font-family: var(--font-mono);
  font-size: 0.68rem;
  opacity: 0.8;
}

.pass-perforation {
  position: relative;
  height: 18px;
  display: flex;
  align-items: center;
  background: var(--bg-surface);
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

.pass-body {
  padding: 8px 20px 18px;
}

.pass-spec-list {
  margin: 0;
  display: grid;
  gap: 12px;
}

.pass-spec-row dt {
  font-size: 0.74rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-muted);
}

.pass-spec-row dd {
  margin: 2px 0 0;
  font-size: 0.94rem;
  font-weight: 500;
  color: var(--ink-primary);
}

.pass-spec-row dd.mono {
  font-family: var(--font-mono);
  font-size: 0.88rem;
  font-variant-numeric: tabular-nums;
}

.pass-footnote {
  margin: 0;
  padding: 13px 20px;
  background: var(--bg-subtle);
  border-top: 1px solid var(--border);
  font-size: 0.85rem;
  color: var(--ink-muted);
}

/* Visit Lifecycle Band */
.flow-band {
  padding: 56px 0;
  scroll-margin-top: 84px;
}

.section-head {
  margin-bottom: 28px;
}

.section-eyebrow {
  margin: 0 0 6px;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
}

.section-title {
  margin: 0;
  font-family: var(--font-display);
  font-weight: 800;
  font-size: clamp(1.5rem, 3vw, 2rem);
  letter-spacing: -0.025em;
  line-height: 1.15;
}

.flow-rail {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
  position: relative;
}

.flow-rail::before {
  content: '';
  position: absolute;
  top: 40px;
  left: 16%;
  right: 16%;
  height: 2px;
  border-top: 2px dashed var(--border);
  z-index: 0;
}

.flow-step {
  position: relative;
  z-index: 1;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 22px;
  display: grid;
  align-content: start;
  gap: 10px;
}

.step-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--bg-subtle);
}

.step-index {
  font-family: var(--font-mono);
  font-size: 1.15rem;
  font-weight: 600;
  color: var(--accent);
}

.step-tag {
  font-family: var(--font-mono);
  font-size: 0.74rem;
  font-weight: 600;
  padding: 4px 9px;
  border-radius: 999px;
  background: var(--bg-subtle);
  color: var(--ink-primary);
}

.flow-step h3 {
  margin: 2px 0 0;
  font-family: var(--font-display);
  font-size: 1.15rem;
  font-weight: 700;
  letter-spacing: -0.015em;
}

.flow-step p {
  margin: 0;
  font-size: 0.94rem;
  color: var(--ink-muted);
}

/* Guard Desk & Privacy Split */
.support-band {
  padding: 0 0 64px;
}

.support-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}

.desk-card,
.privacy-card {
  border-radius: var(--radius-lg);
  padding: 26px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.desk-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-top: 4px solid var(--badge-amber);
  box-shadow: var(--shadow-card);
}

.privacy-card {
  background: var(--ink-primary);
  color: #f8fafc;
  border: 1px solid #091728;
  box-shadow: var(--shadow-card);
}

.card-eyebrow {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.76rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.card-eyebrow.amber {
  color: var(--status-warn);
}

.card-eyebrow.ice {
  color: #93c5fd;
}

.card-title {
  margin: -8px 0 0;
  font-family: var(--font-display);
  font-size: 1.35rem;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.2;
}

.card-title.light {
  color: #ffffff;
}

.rule-list,
.privacy-list {
  margin: 0;
  display: grid;
  gap: 14px;
}

.rule-row,
.privacy-row {
  padding-top: 12px;
  border-top: 1px solid var(--bg-subtle);
}

.privacy-row {
  border-top-color: rgba(255, 255, 255, 0.14);
}

.rule-row dt {
  font-weight: 700;
  font-size: 0.95rem;
  color: var(--ink-primary);
}

.rule-row dd {
  margin: 3px 0 0;
  font-size: 0.91rem;
  color: var(--ink-muted);
}

.privacy-row dt {
  font-weight: 700;
  font-size: 0.95rem;
  color: #ffffff;
}

.privacy-row dd {
  margin: 3px 0 0;
  font-size: 0.91rem;
  color: #cbd5e1;
}

.scope-note {
  margin: auto 0 0;
  padding: 11px 13px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  font-size: 0.86rem;
  font-weight: 500;
  color: var(--ink-muted);
}

/* Footer */
.gate-footer {
  margin-top: auto;
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
  padding: 22px 0;
}

.footer-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}

.footer-status {
  display: grid;
  gap: 4px;
}

.footer-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--ink-primary);
}

.footer-meta {
  margin: 0;
  font-size: 0.85rem;
  color: var(--ink-muted);
}

.footer-staff {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.footer-role-hint {
  font-size: 0.85rem;
  color: var(--ink-muted);
}

.footer-login-link {
  display: inline-flex;
  align-items: center;
  min-height: 40px;
  padding: 0 14px;
  border-radius: var(--radius-sm);
  background: var(--ink-primary);
  color: #ffffff;
  font-size: 0.88rem;
  font-weight: 700;
  text-decoration: none;
  transition: background-color 0.15s ease;
}

.footer-login-link:hover {
  background: var(--accent-hover);
}

@keyframes gateRise {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (max-width: 920px) {
  .hero-grid,
  .flow-rail,
  .support-grid {
    grid-template-columns: 1fr;
  }

  .flow-rail::before {
    display: none;
  }

  .hero-headline {
    max-width: none;
  }

  .hero-specimen {
    justify-content: flex-start;
  }

  .pass-specimen {
    max-width: 480px;
  }
}

@media (max-width: 560px) {
  .shell {
    padding: 0 16px;
  }

  .topbar-inner {
    flex-wrap: wrap;
  }

  .topbar-actions {
    width: 100%;
    justify-content: space-between;
  }

  .service-pill {
    font-size: 0.76rem;
    padding: 5px 10px;
  }

  .hero-actions {
    display: grid;
    grid-template-columns: 1fr;
  }

  .hero-band {
    padding: 28px 0 40px;
  }

  .flow-band {
    padding: 40px 0;
    scroll-margin-top: 128px;
  }

  .support-band {
    padding-bottom: 48px;
  }

  .desk-card,
  .privacy-card {
    padding: 20px;
  }

  .pass-tab {
    padding: 6px;
    font-size: 0.74rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .hero-copy,
  .hero-specimen {
    animation: none;
  }
}
</style>
