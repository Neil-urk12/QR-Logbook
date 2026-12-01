<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  downloadAdminReportCsv,
  fetchAdminReport,
  type AdminReportResponse,
} from '@/lib/admin-api'
import { ApiError } from '@/lib/api-client'
import type { DestinationOption, PurposeOption } from '@/lib/public-api'
import type { VisitFilterParams } from '@/lib/staff-api'
import { formatDate, formatDestinations, formatTime } from '@/lib/visit-format'

const props = defineProps<{
  purposes: PurposeOption[]
  destinations: DestinationOption[]
  refreshKey?: number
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

const appliedFilters = ref<VisitFilterParams>({})
const report = ref<AdminReportResponse | null>(null)
const generatedAt = ref<string | null>(null)
const isLoading = ref(false)
const isExportingCsv = ref(false)
const loadError = ref('')
const exportError = ref('')
const exportNotice = ref('')

const maxDestinationCount = computed(() =>
  Math.max(1, ...(report.value?.summary.byDestination.map((item) => item.count) ?? [1])),
)

const maxPurposeCount = computed(() =>
  Math.max(1, ...(report.value?.summary.byPurpose.map((item) => item.count) ?? [1])),
)

const activeFilterSummary = computed(() => {
  const f = appliedFilters.value
  const parts: string[] = []
  if (f.dateFrom && f.dateTo) {
    parts.push(`Dates: ${f.dateFrom} to ${f.dateTo}`)
  } else if (f.dateFrom) {
    parts.push(`From: ${f.dateFrom}`)
  } else if (f.dateTo) {
    parts.push(`Through: ${f.dateTo}`)
  } else {
    parts.push('Dates: All dates')
  }

  if (f.purpose) {
    const label = props.purposes.find((item) => item.value === f.purpose)?.label ?? f.purpose
    parts.push(`Purpose: ${label}`)
  }
  if (f.destinationId) {
    const name =
      props.destinations.find((item) => item.id === f.destinationId)?.name ??
      `#${f.destinationId}`
    parts.push(`Destination: ${name}`)
  }
  if (f.personVisited?.trim()) {
    parts.push(`Person visited: ${f.personVisited.trim()}`)
  }
  if (f.q?.trim()) {
    parts.push(`Visitor: ${f.q.trim()}`)
  }
  if (f.autoClosed === 'true') {
    parts.push('Auto-closed only')
  } else if (f.autoClosed === 'false') {
    parts.push('Not auto-closed')
  }
  return parts.join(' · ')
})

function snapshotFilters(): VisitFilterParams {
  return {
    q: filters.q,
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    purpose: filters.purpose,
    destinationId: filters.destinationId,
    personVisited: filters.personVisited,
    autoClosed: filters.autoClosed,
  }
}

function handleFailure(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status === 401) {
    emit('sessionExpired')
    return ''
  }
  if (error instanceof ApiError) {
    const firstFieldError = Object.values(error.fieldErrors)[0]
    return firstFieldError ?? error.message
  }
  return fallback
}

async function loadReport(nextFilters: VisitFilterParams = snapshotFilters()) {
  isLoading.value = true
  loadError.value = ''
  exportError.value = ''
  exportNotice.value = ''

  try {
    report.value = await fetchAdminReport(nextFilters)
    appliedFilters.value = { ...nextFilters }
    generatedAt.value = new Date().toISOString()
  } catch (error) {
    const msg = handleFailure(error, 'Unable to generate the report.')
    if (msg) loadError.value = msg
  } finally {
    isLoading.value = false
  }
}

function resetFilters() {
  filters.q = ''
  filters.dateFrom = ''
  filters.dateTo = ''
  filters.purpose = ''
  filters.destinationId = ''
  filters.personVisited = ''
  filters.autoClosed = ''
  void loadReport()
}

async function handleExportCsv() {
  if (isLoading.value || isExportingCsv.value || !report.value) return
  isExportingCsv.value = true
  exportError.value = ''
  exportNotice.value = ''
  try {
    const result = await downloadAdminReportCsv(appliedFilters.value)
    if (result.truncated) {
      const limitLabel = (result.rowLimit ?? 5000).toLocaleString('en-US')
      exportNotice.value = `CSV export reached the ${limitLabel}-row limit; narrow your filters to export older records.`
    }
  } catch (error) {
    const msg = handleFailure(error, 'Unable to export CSV right now.')
    if (msg) exportError.value = msg
  } finally {
    isExportingCsv.value = false
  }
}

function handlePrintPdf() {
  if (isLoading.value || !report.value) return
  window.print()
}

watch(
  () => props.refreshKey,
  () => {
    void loadReport(appliedFilters.value)
  },
)

onMounted(() => {
  void loadReport()
})
</script>

<template>
  <section class="reports-stack" aria-label="Visitor reports">
    <div class="panel no-print">
      <div class="reports-header">
        <div>
          <h2>Reports</h2>
          <p class="subtitle">
            Generate a summary for a date range and filters, then export as CSV or print to PDF.
          </p>
        </div>

        <div class="export-actions">
          <button
            type="button"
            class="btn-ghost"
            :disabled="isLoading || isExportingCsv || !report"
            @click="handleExportCsv"
          >
            {{ isExportingCsv ? 'Exporting CSV…' : 'Export CSV' }}
          </button>
          <button
            type="button"
            class="btn-primary"
            :disabled="isLoading || !report"
            @click="handlePrintPdf"
          >
            Export PDF
          </button>
        </div>
      </div>

      <form class="filter-form" @submit.prevent="loadReport()">
        <div class="filter-grid">
          <div class="field">
            <label for="reportDateFrom">From date</label>
            <input id="reportDateFrom" v-model="filters.dateFrom" type="date" />
          </div>

          <div class="field">
            <label for="reportDateTo">To date</label>
            <input id="reportDateTo" v-model="filters.dateTo" type="date" />
          </div>

          <div class="field">
            <label for="reportPurpose">Purpose</label>
            <select id="reportPurpose" v-model="filters.purpose">
              <option value="">All purposes</option>
              <option v-for="item in purposes" :key="item.value" :value="item.value">
                {{ item.label }}
              </option>
            </select>
          </div>

          <div class="field">
            <label for="reportDestination">Destination</label>
            <select id="reportDestination" v-model="filters.destinationId">
              <option value="">All destinations</option>
              <option v-for="dest in destinations" :key="dest.id" :value="dest.id">
                {{ dest.name }}
              </option>
            </select>
          </div>

          <div class="field">
            <label for="reportSearchName">Visitor name</label>
            <input
              id="reportSearchName"
              v-model="filters.q"
              type="search"
              placeholder="Filter by visitor name…"
            />
          </div>

          <div class="field">
            <label for="reportPersonVisited">Person visited</label>
            <input
              id="reportPersonVisited"
              v-model="filters.personVisited"
              type="text"
              placeholder="Filter by person visited…"
            />
          </div>

          <div class="field">
            <label for="reportAutoClosed">Auto-closed</label>
            <select id="reportAutoClosed" v-model="filters.autoClosed">
              <option value="">All visits</option>
              <option value="true">Auto-closed only</option>
              <option value="false">Not auto-closed</option>
            </select>
          </div>
        </div>

        <div class="filter-actions">
          <button type="submit" class="btn-primary" :disabled="isLoading">
            {{ isLoading ? 'Generating…' : 'Generate report' }}
          </button>
          <button type="button" class="btn-ghost" :disabled="isLoading" @click="resetFilters">
            Reset
          </button>
        </div>
      </form>

      <div v-if="loadError" class="alert alert-error" role="alert">
        {{ loadError }}
      </div>
      <div v-if="exportError" class="alert alert-error" role="alert">
        {{ exportError }}
      </div>
      <div v-if="exportNotice" class="alert alert-warn" role="status">
        {{ exportNotice }}
      </div>
    </div>

    <template v-if="report">
      <div class="panel print-banner">
        <div class="banner-top">
          <div>
            <h3>Visitor Logbook Report</h3>
            <p class="subtitle">{{ activeFilterSummary }}</p>
          </div>
          <span v-if="generatedAt" class="generated-meta tabular">
            Generated {{ formatDate(generatedAt) }} {{ formatTime(generatedAt) }}
          </span>
        </div>
      </div>

      <div class="kpi-grid">
        <article class="kpi-card">
          <span class="kpi-label">Total visits</span>
          <strong class="kpi-value tabular">{{ report.summary.totalCount }}</strong>
        </article>
        <article class="kpi-card">
          <span class="kpi-label">Checked out</span>
          <strong class="kpi-value tabular">{{ report.summary.checkedOutCount }}</strong>
        </article>
        <article class="kpi-card">
          <span class="kpi-label">Active inside</span>
          <strong class="kpi-value tabular">{{ report.summary.activeCount }}</strong>
        </article>
        <article class="kpi-card">
          <span class="kpi-label">Auto-closed</span>
          <strong class="kpi-value tabular">{{ report.summary.autoClosedCount }}</strong>
        </article>
      </div>

      <div class="breakdown-grid">
        <section class="panel">
          <h3>By destination</h3>
          <p v-if="report.summary.byDestination.length === 0" class="empty-note">
            No matching destination entries.
          </p>
          <ul v-else class="bar-list">
            <li
              v-for="item in report.summary.byDestination"
              :key="item.destinationId"
              class="bar-row"
            >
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
          <h3>By purpose</h3>
          <p v-if="report.summary.byPurpose.length === 0" class="empty-note">
            No matching purpose entries.
          </p>
          <ul v-else class="bar-list">
            <li v-for="item in report.summary.byPurpose" :key="item.purpose" class="bar-row">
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
        <div class="table-header">
          <div>
            <h3>Visit records</h3>
            <p class="subtitle">
              {{
                `${report.summary.totalCount} matching ${
                  report.summary.totalCount === 1 ? 'visit' : 'visits'
                }${
                  report.summary.anonymizedCount > 0
                    ? ` (${report.summary.anonymizedCount} anonymized)`
                    : ''
                }`
              }}
            </p>
          </div>
          <p v-if="report.truncated" class="truncate-note">
            Showing the latest {{ report.rowLimit }} visits on screen. Export CSV for up to 5,000
            rows.
          </p>
        </div>

        <div v-if="report.visits.length === 0" class="empty-state">
          <p>No matching visits found.</p>
          <span>Try adjusting the date range or clearing filters.</span>
        </div>

        <div v-else class="table-wrap">
          <table class="report-table">
            <thead>
              <tr>
                <th>Visitor</th>
                <th>Contact</th>
                <th>Purpose</th>
                <th>Destinations</th>
                <th>Person visited</th>
                <th>Check-in</th>
                <th>Check-out</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="visit in report.visits" :key="visit.id">
                <td>
                  <button
                    type="button"
                    class="visit-link no-print-link"
                    @click="emit('openVisit', visit.id)"
                  >
                    {{ visit.fullName }}
                  </button>
                  <span class="print-only-text">{{ visit.fullName }}</span>
                  <div v-if="visit.guardianName" class="cell-note">
                    Child · Guardian: {{ visit.guardianName }}
                  </div>
                </td>
                <td class="tabular">{{ visit.contactNumber ?? '—' }}</td>
                <td>
                  {{
                    visit.purposeOther
                      ? `${visit.purposeLabel} — ${visit.purposeOther}`
                      : visit.purposeLabel
                  }}
                </td>
                <td>{{ formatDestinations(visit.destinations) }}</td>
                <td>{{ visit.personVisited ?? '—' }}</td>
                <td class="tabular">
                  {{ formatDate(visit.checkedInAt) }} {{ formatTime(visit.checkedInAt) }}
                </td>
                <td class="tabular">
                  {{
                    visit.checkedOutAt
                      ? `${formatDate(visit.checkedOutAt)} ${formatTime(visit.checkedOutAt)}`
                      : 'Still inside'
                  }}
                </td>
                <td>
                  <span v-if="!visit.checkedOutAt" class="badge badge-active">Active</span>
                  <span v-else-if="visit.autoClosed" class="badge badge-warn">Auto-closed</span>
                  <span v-else class="badge badge-muted">Checked out</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.reports-stack {
  display: grid;
  gap: 16px;
}

.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 20px;
  display: grid;
  gap: 14px;
}

.reports-header,
.banner-top,
.table-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

h2,
h3 {
  margin: 0;
}

h2 {
  font-size: 1.2rem;
}

h3 {
  font-size: 1.05rem;
}

.subtitle,
.generated-meta,
.truncate-note {
  margin: 2px 0 0;
  font-size: 0.88rem;
  color: var(--ink-muted);
}

.export-actions,
.filter-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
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

.btn-primary:disabled,
.btn-ghost:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.btn-ghost {
  min-height: 40px;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 14px;
}

.kpi-card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 16px 18px;
  display: grid;
  gap: 4px;
}

.kpi-label {
  font-size: 0.78rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-muted);
}

.kpi-value {
  font-size: 1.9rem;
  line-height: 1.1;
  color: var(--ink-primary);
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

.bar-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 10px;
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

.table-wrap {
  overflow-x: auto;
}

.report-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.86rem;
}

.report-table th,
.report-table td {
  text-align: left;
  padding: 10px 8px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}

.report-table th {
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ink-muted);
  white-space: nowrap;
}

.visit-link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font-weight: 700;
  text-align: left;
  cursor: pointer;
}

.visit-link:hover {
  text-decoration: underline;
}

.print-only-text {
  display: none;
  font-weight: 700;
}

.cell-note {
  margin-top: 2px;
  font-size: 0.78rem;
  color: var(--ink-muted);
}

.badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 700;
  white-space: nowrap;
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

.empty-note {
  margin: 0;
  font-size: 0.9rem;
  color: var(--ink-muted);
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

.tabular {
  font-variant-numeric: tabular-nums;
}

.alert-error,
.alert-warn {
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  font-size: 0.9rem;
  font-weight: 600;
}

.alert-error {
  color: var(--status-error);
  background: var(--status-error-bg);
}

.alert-warn {
  color: var(--status-warn);
  background: var(--status-warn-bg);
}

@media print {
  .no-print,
  .no-print-link {
    display: none !important;
  }

  .print-only-text {
    display: inline;
  }

  .panel,
  .kpi-card {
    box-shadow: none;
    break-inside: avoid;
  }

  .table-wrap {
    overflow: visible;
  }

  .report-table tr {
    break-inside: avoid;
  }
}
</style>
