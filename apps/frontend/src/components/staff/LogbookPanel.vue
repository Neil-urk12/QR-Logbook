<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ApiError } from '@/lib/api-client'
import type { DestinationOption, PurposeOption } from '@/lib/public-api'
import { fetchLogbookVisits, type LogbookVisit } from '@/lib/staff-api'
import { formatDate, formatDestinations, formatTime } from '@/lib/visit-format'

defineProps<{
  purposes: PurposeOption[]
  destinations: DestinationOption[]
}>()

const emit = defineEmits<{
  openVisit: [visitId: number]
  sessionExpired: []
}>()

const filters = reactive({
  q: '',
  dateFrom: '',
  dateTo: '',
  purpose: '',
  destinationId: '' as number | '',
  personVisited: '',
  autoClosed: '' as '' | 'true' | 'false',
})

const page = ref(1)
const pageSize = 25
const total = ref(0)
const visits = ref<LogbookVisit[]>([])
const isLoading = ref(false)
const loadError = ref('')

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))

async function loadLogbook(targetPage = page.value) {
  isLoading.value = true
  loadError.value = ''
  page.value = targetPage

  try {
    const res = await fetchLogbookVisits({
      ...filters,
      page: targetPage,
      pageSize,
    })
    visits.value = res.visits
    total.value = res.total
    page.value = res.page
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      emit('sessionExpired')
      return
    }
    if (error instanceof ApiError) {
      const firstFieldError = Object.values(error.fieldErrors)[0]
      loadError.value = firstFieldError ?? error.message
    } else {
      loadError.value = 'Unable to load the logbook.'
    }
  } finally {
    isLoading.value = false
  }
}

function applyFilters() {
  if (isLoading.value) return
  void loadLogbook(1)
}

function resetFilters() {
  filters.q = ''
  filters.dateFrom = ''
  filters.dateTo = ''
  filters.purpose = ''
  filters.destinationId = ''
  filters.personVisited = ''
  filters.autoClosed = ''
  void loadLogbook(1)
}

onMounted(() => loadLogbook(1))
</script>

<template>
  <section class="panel logbook-panel" aria-label="Visitor logbook">
    <div class="logbook-header">
      <div>
        <h2>Visitor logbook</h2>
        <p class="subtitle">Search past and active visits across all filters.</p>
      </div>
      <span class="count-pill tabular">{{ total }} {{ total === 1 ? 'visit' : 'visits' }}</span>
    </div>

    <form class="filter-form" @submit.prevent="applyFilters">
      <div class="filter-grid">
        <div class="field">
          <label for="logSearchName">Visitor name</label>
          <input
            id="logSearchName"
            v-model="filters.q"
            type="search"
            placeholder="Search by full name…"
          />
        </div>

        <div class="field">
          <label for="logPersonVisited">Person visited</label>
          <input
            id="logPersonVisited"
            v-model="filters.personVisited"
            type="text"
            placeholder="Filter by person visited…"
          />
        </div>

        <div class="field">
          <label for="logDateFrom">From date</label>
          <input id="logDateFrom" v-model="filters.dateFrom" type="date" />
        </div>

        <div class="field">
          <label for="logDateTo">To date</label>
          <input id="logDateTo" v-model="filters.dateTo" type="date" />
        </div>

        <div class="field">
          <label for="logPurpose">Purpose</label>
          <select id="logPurpose" v-model="filters.purpose">
            <option value="">All purposes</option>
            <option v-for="item in purposes" :key="item.value" :value="item.value">
              {{ item.label }}
            </option>
          </select>
        </div>

        <div class="field">
          <label for="logDestination">Destination</label>
          <select id="logDestination" v-model="filters.destinationId">
            <option value="">All destinations</option>
            <option v-for="dest in destinations" :key="dest.id" :value="dest.id">
              {{ dest.name }}
            </option>
          </select>
        </div>

        <div class="field">
          <label for="logAutoClosed">Auto-closed</label>
          <select id="logAutoClosed" v-model="filters.autoClosed">
            <option value="">All visits</option>
            <option value="true">Auto-closed only</option>
            <option value="false">Not auto-closed</option>
          </select>
        </div>
      </div>

      <div class="filter-actions">
        <button type="submit" class="btn-primary" :disabled="isLoading">
          {{ isLoading ? 'Searching…' : 'Apply filters' }}
        </button>
        <button type="button" class="btn-ghost" :disabled="isLoading" @click="resetFilters">
          Reset
        </button>
      </div>
    </form>

    <div v-if="loadError" class="alert alert-error" role="alert">
      {{ loadError }}
    </div>

    <div v-else-if="visits.length === 0 && !isLoading" class="empty-state">
      <p>No matching visits found.</p>
      <span>Try clearing one or more filters.</span>
    </div>

    <div v-else class="results-list">
      <article v-for="visit in visits" :key="visit.id" class="log-row">
        <div class="log-main">
          <div class="log-title">
            <strong>{{ visit.fullName }}</strong>
            <span v-if="visit.isAnonymized" class="badge badge-muted">Anonymized</span>
            <span v-if="!visit.checkedOutAt" class="badge badge-active">Active</span>
            <span v-else-if="visit.autoClosed" class="badge badge-warn">Auto-closed</span>
            <span v-if="visit.guardianName" class="badge badge-warn">
              Child · Guardian: {{ visit.guardianName }}
            </span>
          </div>

          <div class="log-meta">
            <span class="tabular">
              In: {{ formatDate(visit.checkedInAt) }} {{ formatTime(visit.checkedInAt) }}
            </span>
            <span class="tabular">
              Out:
              {{
                visit.checkedOutAt
                  ? `${formatDate(visit.checkedOutAt)} ${formatTime(visit.checkedOutAt)}`
                  : 'Still inside'
              }}
            </span>
            <span>
              {{
                visit.purposeOther
                  ? `${visit.purposeLabel} — ${visit.purposeOther}`
                  : visit.purposeLabel
              }}
            </span>
            <span>{{ formatDestinations(visit.destinations) }}</span>
            <span v-if="visit.personVisited">Visited: {{ visit.personVisited }}</span>
          </div>
        </div>

        <button type="button" class="btn-details" @click="emit('openVisit', visit.id)">
          Details
        </button>
      </article>
    </div>

    <div v-if="total > pageSize" class="pagination">
      <button
        type="button"
        class="btn-ghost"
        :disabled="page <= 1 || isLoading"
        @click="loadLogbook(page - 1)"
      >
        Previous
      </button>
      <span class="tabular">Page {{ page }} of {{ totalPages }}</span>
      <button
        type="button"
        class="btn-ghost"
        :disabled="page >= totalPages || isLoading"
        @click="loadLogbook(page + 1)"
      >
        Next
      </button>
    </div>
  </section>
</template>

<style scoped>
.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 20px;
  display: grid;
  gap: 16px;
}

.logbook-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

h2 {
  margin: 0;
  font-size: 1.2rem;
}

.subtitle {
  margin: 2px 0 0;
  font-size: 0.9rem;
  color: var(--ink-muted);
}

.count-pill {
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 0.82rem;
  font-weight: 700;
  background: var(--accent-soft);
  color: var(--accent);
}

.filter-form {
  background: var(--bg-canvas);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 14px;
  display: grid;
  gap: 12px;
}

.filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 10px 12px;
}

.field {
  display: grid;
  gap: 4px;
}

label {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--ink-muted);
}

input,
select {
  width: 100%;
  min-height: 40px;
  padding: 7px 10px;
  font-size: 0.92rem;
  background: var(--bg-surface);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
}

.filter-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.btn-primary {
  min-height: 40px;
  padding: 8px 16px;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--accent);
  color: #ffffff;
  font-size: 0.9rem;
  font-weight: 700;
  cursor: pointer;
}

.btn-ghost,
.btn-details {
  min-height: 40px;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
}

.btn-details:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.results-list {
  display: grid;
  gap: 10px;
}

.log-row {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  padding: 12px 14px;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.log-main {
  flex: 1 1 300px;
  display: grid;
  gap: 4px;
}

.log-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.log-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 0.85rem;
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

.badge-warn {
  color: var(--status-warn);
  background: var(--status-warn-bg);
}

.badge-muted {
  color: var(--ink-muted);
  background: var(--bg-subtle);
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
  font-size: 0.88rem;
  color: var(--ink-muted);
}

.pagination {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 12px;
  font-size: 0.9rem;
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
