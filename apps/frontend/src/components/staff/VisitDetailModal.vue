<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { deleteVisitAsAdmin, updateVisitAsAdmin } from '@/lib/admin-api'
import { ApiError } from '@/lib/api-client'
import type { DestinationOption, PurposeOption } from '@/lib/public-api'
import { fetchVisitDetail, type VisitDetail } from '@/lib/staff-api'
import { formatDate, formatDestinations, formatTime, isValidPhone } from '@/lib/visit-format'

const props = defineProps<{
  visitId: number | null
  isAdmin?: boolean
  purposes?: PurposeOption[]
  destinations?: DestinationOption[]
}>()

const emit = defineEmits<{
  close: []
  selectVisit: [visitId: number]
  sessionExpired: []
  visitUpdated: [visitId: number]
  visitDeleted: [visitId: number]
}>()

const detail = ref<VisitDetail | null>(null)
const isLoading = ref(false)
const loadError = ref('')
let latestRequestId = 0

// Admin edit / delete state
const isEditing = ref(false)
const isSavingEdit = ref(false)
const editError = ref('')
const editFieldErrors = reactive<Record<string, string>>({})
const confirmDelete = ref(false)
const isDeleting = ref(false)
const deleteError = ref('')

const editForm = reactive({
  fullName: '',
  contactNumber: '',
  purpose: '',
  purposeOther: '',
  destinationIds: [] as number[],
  otherDestinationText: '',
  personVisited: '',
  checkedInAt: '',
  checkedOutAt: '',
})

function toLocalDateTimeInput(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

const availableDestinations = computed(() => {
  const list = [...(props.destinations ?? [])]
  const knownIds = new Set(list.map((d) => d.id))
  for (const existing of detail.value?.destinations ?? []) {
    if (!knownIds.has(existing.id)) {
      list.push({
        id: existing.id,
        name: `${existing.name} (inactive)`,
        isOther: existing.name.trim().toLowerCase() === 'other',
      })
    }
  }
  return list
})

const selectedOtherDestination = computed(() => {
  const other = availableDestinations.value.find((d) => d.isOther)
  return other ? editForm.destinationIds.includes(other.id) : false
})

function resetAdminActions() {
  isEditing.value = false
  isSavingEdit.value = false
  editError.value = ''
  for (const key of Object.keys(editFieldErrors)) delete editFieldErrors[key]
  confirmDelete.value = false
  isDeleting.value = false
  deleteError.value = ''
}

function startEditing() {
  if (!detail.value || detail.value.isAnonymized) return
  resetAdminActions()
  editForm.fullName = detail.value.fullName
  editForm.contactNumber = detail.value.contactNumber ?? ''
  editForm.purpose = detail.value.purpose
  editForm.purposeOther = detail.value.purposeOther ?? ''
  editForm.destinationIds = detail.value.destinations.map((d) => d.id)
  const otherItem = detail.value.destinations.find(
    (d) => d.name.trim().toLowerCase() === 'other',
  )
  editForm.otherDestinationText = otherItem?.otherText ?? ''
  editForm.personVisited = detail.value.personVisited ?? ''
  editForm.checkedInAt = toLocalDateTimeInput(detail.value.checkedInAt)
  editForm.checkedOutAt = toLocalDateTimeInput(detail.value.checkedOutAt)
  isEditing.value = true
}

function toggleEditDestination(id: number) {
  const index = editForm.destinationIds.indexOf(id)
  if (index === -1) editForm.destinationIds.push(id)
  else editForm.destinationIds.splice(index, 1)
  delete editFieldErrors.destinations
}

async function handleSaveEdit() {
  if (!detail.value) return
  editError.value = ''
  for (const key of Object.keys(editFieldErrors)) delete editFieldErrors[key]

  if (editForm.fullName.trim().length < 2) {
    editFieldErrors.fullName = 'Enter the visitor’s full name.'
  }
  if (!isValidPhone(editForm.contactNumber)) {
    editFieldErrors.contactNumber = 'Enter a valid contact number (7 to 15 digits).'
  }
  if (!editForm.purpose) {
    editFieldErrors.purpose = 'Select a purpose.'
  } else if (editForm.purpose === 'other' && editForm.purposeOther.trim().length < 2) {
    editFieldErrors.purposeOther = 'Describe the purpose of the visit.'
  }
  if (editForm.destinationIds.length === 0) {
    editFieldErrors.destinations = 'Select at least one destination.'
  }
  if (selectedOtherDestination.value && editForm.otherDestinationText.trim().length < 2) {
    editFieldErrors.otherDestinationText = 'Specify the other destination.'
  }
  const inDate = new Date(editForm.checkedInAt)
  if (!editForm.checkedInAt || Number.isNaN(inDate.getTime())) {
    editFieldErrors.checkedInAt = 'Enter a valid check-in time.'
  }
  let outIso: string | null = null
  if (editForm.checkedOutAt) {
    const outDate = new Date(editForm.checkedOutAt)
    if (Number.isNaN(outDate.getTime())) {
      editFieldErrors.checkedOutAt = 'Enter a valid check-out time.'
    } else if (!Number.isNaN(inDate.getTime()) && outDate.getTime() < inDate.getTime()) {
      editFieldErrors.checkedOutAt = 'Check-out time cannot be earlier than check-in time.'
    } else {
      outIso = outDate.toISOString()
    }
  }

  if (Object.keys(editFieldErrors).length > 0) return

  const otherDest = availableDestinations.value.find((d) => d.isOther)
  const targetId = detail.value.id
  const requestSeq = latestRequestId
  isSavingEdit.value = true
  try {
    await updateVisitAsAdmin(targetId, {
      fullName: editForm.fullName.trim(),
      contactNumber: editForm.contactNumber.trim(),
      purpose: editForm.purpose,
      purposeOther: editForm.purpose === 'other' ? editForm.purposeOther.trim() : null,
      destinations: editForm.destinationIds.map((destinationId) => ({
        destinationId,
        otherText:
          otherDest && destinationId === otherDest.id
            ? editForm.otherDestinationText.trim()
            : undefined,
      })),
      personVisited: editForm.personVisited.trim() || null,
      checkedInAt: inDate.toISOString(),
      checkedOutAt: outIso,
    })
    if (requestSeq !== latestRequestId || props.visitId !== targetId) {
      emit('visitUpdated', targetId)
      return
    }
    isEditing.value = false
    await loadDetail(targetId)
    emit('visitUpdated', targetId)
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        emit('sessionExpired')
        return
      }
      if (requestSeq !== latestRequestId || props.visitId !== targetId) return
      Object.assign(editFieldErrors, error.fieldErrors)
      editError.value = error.message
    } else if (requestSeq === latestRequestId && props.visitId === targetId) {
      editError.value = 'Unable to save visit changes.'
    }
  } finally {
    if (requestSeq === latestRequestId) {
      isSavingEdit.value = false
    }
  }
}

async function handleDeleteVisit() {
  if (!detail.value) return
  const targetId = detail.value.id
  const requestSeq = latestRequestId
  deleteError.value = ''
  isDeleting.value = true
  try {
    await deleteVisitAsAdmin(targetId)
    if (requestSeq === latestRequestId && props.visitId === targetId) {
      resetAdminActions()
      emit('close')
    }
    emit('visitDeleted', targetId)
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      emit('sessionExpired')
      return
    }
    if (requestSeq !== latestRequestId || props.visitId !== targetId) return
    deleteError.value = error instanceof ApiError ? error.message : 'Unable to delete visit.'
  } finally {
    if (requestSeq === latestRequestId) {
      isDeleting.value = false
    }
  }
}

async function loadDetail(id: number | null) {
  const requestId = ++latestRequestId
  resetAdminActions()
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

        <form v-if="isEditing" class="edit-form" novalidate @submit.prevent="handleSaveEdit">
          <div v-if="editError" class="alert alert-error" role="alert">{{ editError }}</div>

          <div class="edit-grid">
            <div class="field">
              <label for="editFullName">Full name</label>
              <input id="editFullName" v-model="editForm.fullName" type="text" />
              <p v-if="editFieldErrors.fullName" class="field-error">{{ editFieldErrors.fullName }}</p>
            </div>
            <div class="field">
              <label for="editContact">Contact number</label>
              <input id="editContact" v-model="editForm.contactNumber" type="tel" />
              <p v-if="editFieldErrors.contactNumber" class="field-error">
                {{ editFieldErrors.contactNumber }}
              </p>
            </div>
            <div class="field">
              <label for="editPurpose">Purpose</label>
              <select id="editPurpose" v-model="editForm.purpose">
                <option v-for="item in purposes ?? []" :key="item.value" :value="item.value">
                  {{ item.label }}
                </option>
              </select>
              <p v-if="editFieldErrors.purpose" class="field-error">{{ editFieldErrors.purpose }}</p>
            </div>
            <div v-if="editForm.purpose === 'other'" class="field">
              <label for="editPurposeOther">Other purpose</label>
              <input id="editPurposeOther" v-model="editForm.purposeOther" type="text" />
              <p v-if="editFieldErrors.purposeOther" class="field-error">
                {{ editFieldErrors.purposeOther }}
              </p>
            </div>
            <div class="field">
              <label for="editPersonVisited">Person visited</label>
              <input id="editPersonVisited" v-model="editForm.personVisited" type="text" maxlength="120" />
              <p v-if="editFieldErrors.personVisited" class="field-error">
                {{ editFieldErrors.personVisited }}
              </p>
            </div>
            <div class="field">
              <label for="editCheckedInAt">Check-in time</label>
              <input id="editCheckedInAt" v-model="editForm.checkedInAt" type="datetime-local" step="1" />
              <p v-if="editFieldErrors.checkedInAt" class="field-error">
                {{ editFieldErrors.checkedInAt }}
              </p>
            </div>
            <div class="field">
              <label for="editCheckedOutAt">Check-out time (blank = active)</label>
              <div class="checkout-input-row">
                <input
                  id="editCheckedOutAt"
                  v-model="editForm.checkedOutAt"
                  type="datetime-local"
                  step="1"
                />
                <button
                  v-if="editForm.checkedOutAt"
                  type="button"
                  class="btn-close"
                  @click="editForm.checkedOutAt = ''"
                >
                  Clear
                </button>
              </div>
              <p v-if="editFieldErrors.checkedOutAt" class="field-error">
                {{ editFieldErrors.checkedOutAt }}
              </p>
            </div>
          </div>

          <div class="field">
            <span class="edit-label">Destinations</span>
            <div class="dest-checks">
              <label
                v-for="dest in availableDestinations"
                :key="dest.id"
                class="dest-check"
              >
                <input
                  type="checkbox"
                  :checked="editForm.destinationIds.includes(dest.id)"
                  @change="toggleEditDestination(dest.id)"
                />
                <span>{{ dest.name }}</span>
              </label>
            </div>
            <p v-if="editFieldErrors.destinations" class="field-error">
              {{ editFieldErrors.destinations }}
            </p>
            <div v-if="selectedOtherDestination" class="field">
              <label for="editOtherDest">Other destination</label>
              <input id="editOtherDest" v-model="editForm.otherDestinationText" type="text" />
              <p v-if="editFieldErrors.otherDestinationText" class="field-error">
                {{ editFieldErrors.otherDestinationText }}
              </p>
            </div>
          </div>

          <div class="admin-actions">
            <button type="submit" class="btn-primary" :disabled="isSavingEdit">
              {{ isSavingEdit ? 'Saving…' : 'Save changes' }}
            </button>
            <button type="button" class="btn-close" @click="isEditing = false">Cancel</button>
          </div>
        </form>

        <template v-else>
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

          <div v-if="isAdmin" class="admin-box">
            <div v-if="deleteError" class="alert alert-error" role="alert">{{ deleteError }}</div>
            <div class="admin-actions">
              <button
                v-if="!detail.isAnonymized"
                type="button"
                class="btn-close btn-edit"
                @click="startEditing"
              >
                Edit visit
              </button>
              <template v-if="confirmDelete">
                <button
                  type="button"
                  class="btn-danger"
                  :disabled="isDeleting"
                  @click="handleDeleteVisit"
                >
                  {{ isDeleting ? 'Deleting…' : 'Confirm delete' }}
                </button>
                <button type="button" class="btn-close" @click="confirmDelete = false">
                  Cancel
                </button>
              </template>
              <button
                v-else
                type="button"
                class="btn-danger-outline"
                @click="confirmDelete = true"
              >
                Delete visit
              </button>
            </div>
          </div>
        </template>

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

.admin-box {
  border-top: 1px solid var(--border);
  padding-top: 12px;
  display: grid;
  gap: 10px;
}

.admin-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.btn-primary {
  min-height: 36px;
  padding: 6px 14px;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--accent);
  color: #ffffff;
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
}

.btn-danger {
  min-height: 36px;
  padding: 6px 14px;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--status-error);
  color: #ffffff;
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
}

.btn-danger-outline {
  min-height: 36px;
  padding: 6px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--status-error);
  background: var(--bg-surface);
  color: var(--status-error);
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
}

.edit-form {
  display: grid;
  gap: 14px;
}

.edit-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
}

@media (max-width: 520px) {
  .edit-grid {
    grid-template-columns: 1fr;
  }
}

.field {
  display: grid;
  gap: 4px;
}

.field label,
.edit-label {
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--ink-muted);
}

.field input,
.field select {
  min-height: 38px;
  padding: 6px 10px;
  font-size: 0.9rem;
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
}

.checkout-input-row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.checkout-input-row input {
  flex: 1 1 auto;
}

.dest-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.dest-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.88rem;
  cursor: pointer;
}

.field-error {
  margin: 0;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--status-error);
}
</style>
