<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ApiError } from '@/lib/api-client'
import { fetchDashboardSummary, type DashboardSummary } from '@/lib/staff-api'
import { formatDate, formatDestinations, formatTime } from '@/lib/visit-format'

const emit = defineEmits<{
  openVisit: [visitId: number]
  goToActive: []
  sessionExpired: []
}>()

const summary = ref<DashboardSummary | null>(null)
const isLoading = ref(false)
const loadError = ref('')

const maxDestinationCount = computed(() =>
  Math.max(1, ...(summary.value?.byDestination.map((item) => item.count) ?? [1])),
)

const maxPurposeCount = computed(() =>
  Math.max(1, ...(summary.value?.byPurpose.map((item) => item.count) ?? [1])),
)

async function loadSummary() {
  isLoading.value = true
  loadError.value = ''
  try {
    summary.value = await fetchDashboardSummary()
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      emit('sessionExpired')
      return
    }
    loadError.value =
      error instanceof ApiError ? error.message : 'Unable to load dashboard summary.'
  } finally {
    isLoading.value = false
  }
}

onMounted(loadSummary)
</script>

<template>
  <section class="dash-stack" aria-label="Dashboard summary">
    <div class="dash-header">
      <div>
        <h2>Today’s overview</h2>
        <p class="dash-subtitle">Daily check-ins, active visitors, and office breakdown.</p>
      </div>
      <button type="button" class="btn-ghost" :disabled="isLoading" @click="loadSummary">
        {{ isLoading ? 'Refreshing…' : 'Refresh' }}
      </button>
    </div>

    <div v-if="loadError" class="alert alert-error" role="alert">
      {{ loadError }}
    </div>

    <template v-if="summary">
      <div class="kpi-grid">
        <article class="kpi-card">
          <span class="kpi-label">Today’s visits</span>
          <strong class="kpi-value tabular">{{ summary.todayCount }}</strong>
        </article>
        <button type="button" class="kpi-card kpi-interactive" @click="emit('goToActive')">
          <span class="kpi-label">Active visitors inside</span>
          <strong class="kpi-value tabular">{{ summary.activeCount }}</strong>
          <span class="kpi-hint">View active list →</span>
        </button>
      </div>

      <div class="breakdown-grid">
        <section class="panel">
          <h3>Today by destination</h3>
          <p v-if="summary.byDestination.length === 0" class="empty-note">
            No visits recorded today yet.
          </p>
          <ul v-else class="bar-list">
            <li v-for="item in summary.byDestination" :key="item.destinationId" class="bar-row">
              <div class="bar-labels">
                <span>{{ item.name }}</span>
                <strong class="tabular">{{ item.count }}</strong>
              </div>
              <div class="bar-track" aria-hidden="true">
                <div
                  class="bar-fill"
                  :style="{ width: `${Math.round((item.count / maxDestinationCount) * 100)}%` }"
                ></div>
              </div>
            </li>
          </ul>
        </section>

        <section class="panel">
          <h3>Today by purpose</h3>
          <p v-if="summary.byPurpose.length === 0" class="empty-note">
            No visits recorded today yet.
          </p>
          <ul v-else class="bar-list">
            <li v-for="item in summary.byPurpose" :key="item.purpose" class="bar-row">
              <div class="bar-labels">
                <span>{{ item.label }}</span>
                <strong class="tabular">{{ item.count }}</strong>
              </div>
              <div class="bar-track" aria-hidden="true">
                <div
                  class="bar-fill bar-fill-navy"
                  :style="{ width: `${Math.round((item.count / maxPurposeCount) * 100)}%` }"
                ></div>
              </div>
            </li>
          </ul>
        </section>
      </div>

      <section class="panel">
        <h3>Recent visits</h3>
        <p v-if="summary.recentVisits.length === 0" class="empty-note">No visits recorded yet.</p>
        <ul v-else class="recent-list">
          <li v-for="visit in summary.recentVisits" :key="visit.id">
            <button type="button" class="recent-row" @click="emit('openVisit', visit.id)">
              <div class="recent-main">
                <div class="recent-title">
                  <strong>{{ visit.fullName }}</strong>
                  <span v-if="!visit.checkedOutAt" class="badge badge-active">Active</span>
                  <span v-else-if="visit.autoClosed" class="badge badge-warn">Auto-closed</span>
                  <span v-if="visit.guardianName" class="badge badge-child">
                    Child of {{ visit.guardianName }}
                  </span>
                </div>
                <span class="recent-meta">
                  {{ visit.purposeLabel }} · {{ formatDestinations(visit.destinations) }}
                </span>
              </div>
              <span class="recent-time tabular">
                {{ formatTime(visit.checkedInAt) }} · {{ formatDate(visit.checkedInAt) }}
              </span>
            </button>
          </li>
        </ul>
      </section>
    </template>
  </section>
</template>

<style scoped>
.dash-stack {
  display: grid;
  gap: 16px;
}

.dash-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

h2 {
  margin: 0;
  font-size: 1.25rem;
}

.dash-subtitle {
  margin: 2px 0 0;
  font-size: 0.9rem;
  color: var(--ink-muted);
}

h3 {
  margin: 0 0 14px;
  font-size: 1.05rem;
}

.btn-ghost {
  min-height: 38px;
  padding: 6px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  font-size: 0.86rem;
  font-weight: 600;
  cursor: pointer;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

@media (max-width: 560px) {
  .kpi-grid {
    grid-template-columns: 1fr;
  }
}

.kpi-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 18px 20px;
  display: grid;
  gap: 6px;
  text-align: left;
}

.kpi-interactive {
  cursor: pointer;
  transition: border-color 0.15s ease;
}

.kpi-interactive:hover {
  border-color: var(--accent);
}

.kpi-label {
  font-size: 0.8rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-muted);
}

.kpi-value {
  font-size: 2.1rem;
  line-height: 1.1;
  color: var(--ink-primary);
}

.kpi-hint {
  font-size: 0.84rem;
  font-weight: 600;
  color: var(--accent);
}

.breakdown-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

@media (max-width: 760px) {
  .breakdown-grid {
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

.empty-note {
  margin: 0;
  font-size: 0.9rem;
  color: var(--ink-muted);
}

.bar-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 12px;
}

.bar-row {
  display: grid;
  gap: 5px;
}

.bar-labels {
  display: flex;
  justify-content: space-between;
  font-size: 0.9rem;
}

.bar-track {
  height: 8px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
}

.bar-fill-navy {
  background: var(--ink-primary);
}

.recent-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 8px;
}

.recent-row {
  width: 100%;
  text-align: left;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px 14px;
  cursor: pointer;
}

.recent-row:hover {
  border-color: var(--accent);
  background: var(--bg-surface);
}

.recent-main {
  display: grid;
  gap: 3px;
}

.recent-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.recent-meta {
  font-size: 0.86rem;
  color: var(--ink-muted);
}

.recent-time {
  font-size: 0.84rem;
  color: var(--ink-muted);
}

.badge {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 700;
}

.badge-active {
  color: var(--status-active);
  background: var(--status-active-bg);
}

.badge-warn,
.badge-child {
  color: var(--status-warn);
  background: var(--status-warn-bg);
}

.tabular {
  font-variant-numeric: tabular-nums;
}

.alert-error {
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--status-error);
  background: var(--status-error-bg);
}
</style>
