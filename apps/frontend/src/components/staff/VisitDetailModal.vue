<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { ApiError } from '@/lib/api-client'
import { fetchVisitDetail, type VisitDetail } from '@/lib/staff-api'
import { formatDate, formatDestinations, formatTime } from '@/lib/visit-format'

const props = defineProps<{
  visitId: number | null
}>()

const emit = defineEmits<{
  close: []
  selectVisit: [visitId: number]
  sessionExpired: []
}>()

const detail = ref<VisitDetail | null>(null)
const isLoading = ref(false)
const loadError = ref('')
let latestRequestId = 0

async function loadDetail(id: number | null) {
  const requestId = ++latestRequestId
  if (!id) {
    isLoading.value = false
    detail.value = null
    loadError.value = ''
    return
  }

  isLoading.value = true
  loadError.value = ''
  try {
    const result = await fetchVisitDetail(id)
    if (requestId !== latestRequestId) return
    detail.value = result
  } catch (error) {
    if (requestId !== latestRequestId) return
    if (error instanceof ApiError && error.status === 401) {
      emit('sessionExpired')
      return
    }
    detail.value = null
    loadError.value = error instanceof ApiError ? error.message : 'Unable to load visit details.'
  } finally {
    if (requestId === latestRequestId) {
      isLoading.value = false
    }
  }
}

watch(() => props.visitId, loadDetail, { immediate: true })

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.visitId !== null) {
    emit('close')
  }
}

onMounted(() => document.addEventListener('keydown', handleKeydown))
onUnmounted(() => document.removeEventListener('keydown', handleKeydown))
</script>

<template>
  <div
    v-if="visitId !== null"
    class="modal-backdrop"
    role="presentation"
    @click.self="emit('close')"
  >
    <section
      class="modal-card"
      role="dialog"
      aria-modal="true"
      aria-labelledby="visit-detail-title"
    >
      <header class="modal-header">
        <div>
          <span class="eyebrow">Visit Record #{{ visitId }}</span>
          <h2 id="visit-detail-title">
            {{ detail ? detail.fullName : 'Visit details' }}
          </h2>
        </div>
        <button type="button" class="btn-close" aria-label="Close" @click="emit('close')">
          Close
        </button>
      </header>

      <div v-if="isLoading" class="modal-state">Loading visit details…</div>

      <div v-else-if="loadError" class="alert alert-error" role="alert">
        {{ loadError }}
      </div>

      <div v-else-if="detail" class="modal-body">
        <div class="status-badges">
          <span class="badge" :data-method="detail.entryMethod">
            {{ detail.entryMethod === 'qr' ? 'QR registration' : 'Manual registration' }}
          </span>
          <span v-if="!detail.checkedOutAt" class="badge badge-active">Active</span>
          <span v-else-if="detail.autoClosed" class="badge badge-warn">Auto-closed</span>
          <span v-else class="badge badge-muted">Checked out</span>
          <span v-if="detail.isAnonymized" class="badge badge-muted">Anonymized</span>
        </div>

        <dl class="detail-grid">
          <div>
            <dt>Check-in</dt>
            <dd class="tabular">
              {{ formatDate(detail.checkedInAt) }} · {{ formatTime(detail.checkedInAt) }}
            </dd>
          </div>
          <div>
            <dt>Check-out</dt>
            <dd class="tabular">
              {{
                detail.checkedOutAt
                  ? `${formatDate(detail.checkedOutAt)} · ${formatTime(detail.checkedOutAt)}`
                  : 'Still inside'
              }}
            </dd>
          </div>
          <div>
            <dt>Contact number</dt>
            <dd class="tabular">{{ detail.contactNumber ?? 'Removed (anonymized)' }}</dd>
          </div>
          <div>
            <dt>Purpose</dt>
            <dd>
              {{
                detail.purposeOther
                  ? `${detail.purposeLabel} — ${detail.purposeOther}`
                  : detail.purposeLabel
              }}
            </dd>
          </div>
          <div>
            <dt>Destinations</dt>
            <dd>{{ formatDestinations(detail.destinations) }}</dd>
          </div>
          <div>
            <dt>Person visited</dt>
            <dd>{{ detail.personVisited ?? 'None specified' }}</dd>
          </div>
          <div>
            <dt>Registered by</dt>
            <dd>
              {{
                detail.registeredBy
                  ? `${detail.registeredBy.fullName} (@${detail.registeredBy.username})`
                  : 'Visitor via entrance code'
              }}
            </dd>
          </div>
          <div>
            <dt>Checked out by</dt>
            <dd>
              <template v-if="!detail.checkedOutAt">Not yet checked out</template>
              <template v-else-if="detail.autoClosed">System (auto-closed at closing time)</template>
              <template v-else-if="detail.checkedOutBy">
                {{ detail.checkedOutBy.fullName }} (@{{ detail.checkedOutBy.username }})
              </template>
              <template v-else>Visitor via exit code</template>
            </dd>
          </div>
        </dl>

        <div v-if="detail.guardian" class="linked-box">
          <h3>Accompanied by</h3>
          <button
            type="button"
            class="linked-btn"
            @click="emit('selectVisit', detail.guardian.id)"
          >
            <strong>{{ detail.guardian.fullName }}</strong>
            <span class="tabular">
              Checked in {{ formatTime(detail.guardian.checkedInAt) }}
            </span>
          </button>
        </div>

        <div v-if="detail.children.length > 0" class="linked-box">
          <h3>Accompanied children ({{ detail.children.length }})</h3>
          <ul class="linked-list">
            <li v-for="child in detail.children" :key="child.id">
              <button type="button" class="linked-btn" @click="emit('selectVisit', child.id)">
                <strong>{{ child.fullName }}</strong>
                <span>
                  {{ formatDestinations(child.destinations) }} ·
                  {{ child.checkedOutAt ? 'Checked out' : 'Active' }}
                </span>
              </button>
            </li>
          </ul>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  background: rgba(15, 35, 58, 0.52);
  display: grid;
  place-items: center;
  padding: 16px;
}

.modal-card {
  width: 100%;
  max-width: 580px;
  max-height: 90dvh;
  overflow-y: auto;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: 0 18px 48px rgba(15, 35, 58, 0.25);
  padding: 20px;
  display: grid;
  gap: 16px;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}

.eyebrow {
  display: block;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
}

h2 {
  margin: 2px 0 0;
  font-size: 1.35rem;
}

.btn-close {
  min-height: 36px;
  padding: 6px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
}

.modal-state {
  color: var(--ink-muted);
}

.modal-body {
  display: grid;
  gap: 16px;
}

.status-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.badge {
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 700;
  background: var(--bg-subtle);
  color: var(--ink-muted);
}

.badge[data-method='qr'] {
  background: var(--accent-soft);
  color: var(--accent);
}

.badge-active {
  color: var(--status-active);
  background: var(--status-active-bg);
}

.badge-warn {
  color: var(--status-warn);
  background: var(--status-warn-bg);
}

.detail-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}

@media (max-width: 520px) {
  .detail-grid {
    grid-template-columns: 1fr;
  }
}

.detail-grid dt {
  font-size: 0.74rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-muted);
}

.detail-grid dd {
  margin: 2px 0 0;
  font-size: 0.94rem;
}

.linked-box {
  border-top: 1px solid var(--border);
  padding-top: 12px;
  display: grid;
  gap: 8px;
}

.linked-box h3 {
  margin: 0;
  font-size: 0.92rem;
  color: var(--ink-muted);
}

.linked-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 8px;
}

.linked-btn {
  width: 100%;
  text-align: left;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.linked-btn:hover {
  border-color: var(--accent);
}

.linked-btn span {
  font-size: 0.85rem;
  color: var(--ink-muted);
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
