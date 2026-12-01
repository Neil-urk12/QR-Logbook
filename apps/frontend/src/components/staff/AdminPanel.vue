<script setup lang="ts">
import { encode } from 'uqr'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue'
import { ApiError } from '@/lib/api-client'
import {
  createAdminDestination,
  createAdminUser,
  fetchAdminDestinations,
  fetchAdminUsers,
  fetchAuditLogs,
  fetchClosingTime,
  fetchGateCodes,
  regenerateGateCode,
  updateAdminDestination,
  updateAdminUser,
  updateClosingTime,
  type AdminDestination,
  type AdminStaffUser,
  type AuditLogEntry,
  type ClosingTimeSettings,
  type GateCodeRecord,
  type GateCodesResponse,
} from '@/lib/admin-api'
import { formatDate, formatTime } from '@/lib/visit-format'

const props = defineProps<{
  currentUserId: number
}>()

const emit = defineEmits<{
  destinationsUpdated: []
  sessionExpired: []
}>()

type AdminSection = 'accounts' | 'destinations' | 'closing-time' | 'gate-codes' | 'audit-logs'

const activeSection = ref<AdminSection>('accounts')

// Accounts state
const staffUsers = ref<AdminStaffUser[]>([])
const usersLoading = ref(false)
const usersError = ref('')
const userNotice = ref('')
const updatingUserId = ref<number | null>(null)
const isCreatingUser = ref(false)
const newUserForm = reactive({
  fullName: '',
  username: '',
  role: 'guard' as 'guard' | 'admin',
  password: '',
})
const newUserFieldErrors = reactive<Record<string, string>>({})

// Destinations state
const destinationsList = ref<AdminDestination[]>([])
const destsLoading = ref(false)
const destsError = ref('')
const destNotice = ref('')
const newDestName = ref('')
const newDestError = ref('')
const isCreatingDest = ref(false)
const editingDestId = ref<number | null>(null)
const editingDestName = ref('')
const savingDestId = ref<number | null>(null)

// Closing time state
const closingTimeSettings = ref<ClosingTimeSettings | null>(null)
const closingTimeInput = ref('17:00')
const closingTimeLoading = ref(false)
const closingTimeSaving = ref(false)
const closingTimeError = ref('')
const closingTimeNotice = ref('')

// Gate codes state
const gateCodes = ref<GateCodesResponse | null>(null)
const gateCodesLoading = ref(false)
const gateCodesError = ref('')
const gateCodesNotice = ref('')
const confirmRegenerateKind = ref<'entrance' | 'exit' | null>(null)
const regeneratingKind = ref<'entrance' | 'exit' | null>(null)
const printingKind = ref<'entrance' | 'exit' | null>(null)

// Audit log state
const auditLogs = ref<AuditLogEntry[]>([])
const auditTotal = ref(0)
const auditPage = ref(1)
const auditPageSize = 25
const auditLoading = ref(false)
const auditError = ref('')
const auditTotalPages = computed(() => Math.max(1, Math.ceil(auditTotal.value / auditPageSize)))

function handleApiFailure(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status === 401) {
    emit('sessionExpired')
    return ''
  }
  return error instanceof ApiError ? error.message : fallback
}

function buildGateUrl(kind: 'entrance' | 'exit', token: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const path = kind === 'entrance' ? '/check-in' : '/check-out'
  return `${origin}${path}?code=${encodeURIComponent(token)}`
}

function buildQrSvg(url: string): { size: number; path: string } {
  const qr = encode(url, { ecc: 'M', border: 2 })
  const segments: string[] = []
  for (let y = 0; y < qr.size; y++) {
    const row = qr.data[y]
    if (!row) continue
    for (let x = 0; x < qr.size; x++) {
      if (row[x]) {
        segments.push(`M${x},${y}h1v1h-1z`)
      }
    }
  }
  return { size: qr.size, path: segments.join('') }
}

const entranceQr = computed(() => {
  const record = gateCodes.value?.entrance
  if (!record) return null
  const url = buildGateUrl('entrance', record.token)
  return { record, url, qr: buildQrSvg(url) }
})

const exitQr = computed(() => {
  const record = gateCodes.value?.exit
  if (!record) return null
  const url = buildGateUrl('exit', record.token)
  return { record, url, qr: buildQrSvg(url) }
})

async function loadUsers() {
  usersLoading.value = true
  usersError.value = ''
  try {
    staffUsers.value = await fetchAdminUsers()
  } catch (error) {
    usersError.value = handleApiFailure(error, 'Unable to load staff accounts.')
  } finally {
    usersLoading.value = false
  }
}

async function handleCreateUser() {
  usersError.value = ''
  userNotice.value = ''
  for (const key of Object.keys(newUserFieldErrors)) delete newUserFieldErrors[key]

  if (newUserForm.fullName.trim().length < 2) {
    newUserFieldErrors.fullName = 'Enter the staff member’s full name.'
  }
  if (!/^[a-z0-9._-]{3,32}$/.test(newUserForm.username.trim().toLowerCase())) {
    newUserFieldErrors.username = 'Use 3 to 32 lowercase letters, numbers, ".", "_" or "-".'
  }
  if (newUserForm.password.length < 10) {
    newUserFieldErrors.password = 'Password must be at least 10 characters.'
  }
  if (Object.keys(newUserFieldErrors).length > 0) return

  isCreatingUser.value = true
  try {
    const created = await createAdminUser({
      fullName: newUserForm.fullName.trim(),
      username: newUserForm.username.trim().toLowerCase(),
      role: newUserForm.role,
      password: newUserForm.password,
    })
    staffUsers.value = [...staffUsers.value, created].sort((a, b) =>
      a.fullName.localeCompare(b.fullName),
    )
    userNotice.value = `Created ${created.role} account @${created.username}.`
    newUserForm.fullName = ''
    newUserForm.username = ''
    newUserForm.role = 'guard'
    newUserForm.password = ''
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        emit('sessionExpired')
        return
      }
      Object.assign(newUserFieldErrors, error.fieldErrors)
      usersError.value = error.message
    } else {
      usersError.value = 'Unable to create account.'
    }
  } finally {
    isCreatingUser.value = false
  }
}

async function handleRoleChange(user: AdminStaffUser, nextRole: 'guard' | 'admin') {
  if (user.role === nextRole) return
  usersError.value = ''
  userNotice.value = ''
  updatingUserId.value = user.id
  try {
    const updated = await updateAdminUser(user.id, { role: nextRole })
    staffUsers.value = staffUsers.value.map((item) => (item.id === user.id ? updated : item))
    userNotice.value = `Updated @${updated.username} role to ${updated.role}.`
  } catch (error) {
    usersError.value = handleApiFailure(error, 'Unable to update role.')
  } finally {
    updatingUserId.value = null
  }
}

async function handleToggleUserActive(user: AdminStaffUser) {
  usersError.value = ''
  userNotice.value = ''
  updatingUserId.value = user.id
  try {
    const updated = await updateAdminUser(user.id, { isActive: !user.isActive })
    staffUsers.value = staffUsers.value.map((item) => (item.id === user.id ? updated : item))
    userNotice.value = updated.isActive
      ? `Reactivated @${updated.username}.`
      : `Deactivated @${updated.username} and signed them out.`
  } catch (error) {
    usersError.value = handleApiFailure(error, 'Unable to update account status.')
  } finally {
    updatingUserId.value = null
  }
}

async function loadDestinations() {
  destsLoading.value = true
  destsError.value = ''
  try {
    destinationsList.value = await fetchAdminDestinations()
  } catch (error) {
    destsError.value = handleApiFailure(error, 'Unable to load destinations.')
  } finally {
    destsLoading.value = false
  }
}

async function handleCreateDestination() {
  destsError.value = ''
  destNotice.value = ''
  newDestError.value = ''
  const name = newDestName.value.trim()
  if (name.length < 2) {
    newDestError.value = 'Enter a destination name (at least 2 characters).'
    return
  }

  isCreatingDest.value = true
  try {
    const created = await createAdminDestination(name)
    newDestName.value = ''
    destNotice.value = `Added destination "${created.name}".`
    await loadDestinations()
    emit('destinationsUpdated')
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        emit('sessionExpired')
        return
      }
      newDestError.value = error.fieldErrors.name ?? error.message
    } else {
      destsError.value = 'Unable to add destination.'
    }
  } finally {
    isCreatingDest.value = false
  }
}

function startRenameDest(dest: AdminDestination) {
  editingDestId.value = dest.id
  editingDestName.value = dest.name
  destsError.value = ''
}

async function handleSaveRenameDest(dest: AdminDestination) {
  const nextName = editingDestName.value.trim()
  if (nextName.length < 2) {
    destsError.value = 'Destination name must be at least 2 characters.'
    return
  }

  savingDestId.value = dest.id
  destsError.value = ''
  destNotice.value = ''
  try {
    const updated = await updateAdminDestination(dest.id, { name: nextName })
    editingDestId.value = null
    destNotice.value = `Renamed destination to "${updated.name}".`
    await loadDestinations()
    emit('destinationsUpdated')
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        emit('sessionExpired')
        return
      }
      destsError.value = error.fieldErrors.name ?? error.message
    } else {
      destsError.value = 'Unable to rename destination.'
    }
  } finally {
    savingDestId.value = null
  }
}

async function handleToggleDestActive(dest: AdminDestination) {
  savingDestId.value = dest.id
  destsError.value = ''
  destNotice.value = ''
  try {
    const updated = await updateAdminDestination(dest.id, { isActive: !dest.isActive })
    destNotice.value = updated.isActive
      ? `Activated "${updated.name}".`
      : `Deactivated "${updated.name}".`
    await loadDestinations()
    emit('destinationsUpdated')
  } catch (error) {
    destsError.value = handleApiFailure(error, 'Unable to update destination.')
  } finally {
    savingDestId.value = null
  }
}

async function loadClosingTime() {
  closingTimeLoading.value = true
  closingTimeError.value = ''
  try {
    const res = await fetchClosingTime()
    closingTimeSettings.value = res
    closingTimeInput.value = res.closingTime
  } catch (error) {
    closingTimeError.value = handleApiFailure(error, 'Unable to load closing time.')
  } finally {
    closingTimeLoading.value = false
  }
}

async function handleSaveClosingTime() {
  closingTimeError.value = ''
  closingTimeNotice.value = ''
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(closingTimeInput.value.trim())) {
    closingTimeError.value = 'Enter a valid 24-hour time (HH:MM).'
    return
  }

  closingTimeSaving.value = true
  try {
    const updated = await updateClosingTime(closingTimeInput.value.trim())
    closingTimeSettings.value = updated
    closingTimeInput.value = updated.closingTime
    closingTimeNotice.value = `Closing time updated to ${updated.closingTime}.`
  } catch (error) {
    closingTimeError.value = handleApiFailure(error, 'Unable to update closing time.')
  } finally {
    closingTimeSaving.value = false
  }
}

async function loadGateCodes() {
  gateCodesLoading.value = true
  gateCodesError.value = ''
  try {
    gateCodes.value = await fetchGateCodes()
  } catch (error) {
    gateCodesError.value = handleApiFailure(error, 'Unable to load gate codes.')
  } finally {
    gateCodesLoading.value = false
  }
}

async function handleRegenerateGateCode(kind: 'entrance' | 'exit') {
  gateCodesError.value = ''
  gateCodesNotice.value = ''
  regeneratingKind.value = kind
  try {
    const created = await regenerateGateCode(kind)
    confirmRegenerateKind.value = null
    gateCodesNotice.value = `Generated a new ${created.kind} code. The previous code stopped working immediately.`
    await loadGateCodes()
  } catch (error) {
    gateCodesError.value = handleApiFailure(error, 'Unable to regenerate gate code.')
  } finally {
    regeneratingKind.value = null
  }
}

async function handlePrintGateCode(kind: 'entrance' | 'exit') {
  printingKind.value = kind
  await nextTick()
  window.print()
}

function handleAfterPrint() {
  printingKind.value = null
}

async function loadAuditLogs(targetPage = auditPage.value) {
  auditLoading.value = true
  auditError.value = ''
  auditPage.value = targetPage
  try {
    const res = await fetchAuditLogs(targetPage, auditPageSize)
    auditLogs.value = res.logs
    auditTotal.value = res.total
    auditPage.value = res.page
  } catch (error) {
    auditError.value = handleApiFailure(error, 'Unable to load audit log.')
  } finally {
    auditLoading.value = false
  }
}

function selectSection(section: AdminSection) {
  activeSection.value = section
  if (section === 'accounts') void loadUsers()
  else if (section === 'destinations') void loadDestinations()
  else if (section === 'closing-time') void loadClosingTime()
  else if (section === 'gate-codes') void loadGateCodes()
  else if (section === 'audit-logs') void loadAuditLogs(1)
}

function formatAuditSummary(entry: AuditLogEntry): string {
  if (!entry.details || typeof entry.details !== 'object') return ''
  const record = entry.details as Record<string, unknown>
  if (entry.action === 'visit.delete' && record.deleted && typeof record.deleted === 'object') {
    const del = record.deleted as Record<string, unknown>
    return typeof del.fullName === 'string' ? `Deleted "${del.fullName}"` : 'Deleted visit'
  }
  if (entry.action === 'visit.update' && record.after && typeof record.after === 'object') {
    const after = record.after as Record<string, unknown>
    return typeof after.fullName === 'string' ? `Updated "${after.fullName}"` : 'Updated visit'
  }
  return ''
}

onMounted(() => {
  window.addEventListener('afterprint', handleAfterPrint)
  void loadUsers()
})

onUnmounted(() => {
  window.removeEventListener('afterprint', handleAfterPrint)
})
</script>

<template>
  <section class="admin-stack" aria-label="Administrator tools">
    <nav class="admin-tabs no-print" aria-label="Admin sections">
      <button
        type="button"
        class="subtab-btn"
        :class="{ active: activeSection === 'accounts' }"
        @click="selectSection('accounts')"
      >
        Accounts
      </button>
      <button
        type="button"
        class="subtab-btn"
        :class="{ active: activeSection === 'destinations' }"
        @click="selectSection('destinations')"
      >
        Destinations
      </button>
      <button
        type="button"
        class="subtab-btn"
        :class="{ active: activeSection === 'closing-time' }"
        @click="selectSection('closing-time')"
      >
        Closing time
      </button>
      <button
        type="button"
        class="subtab-btn"
        :class="{ active: activeSection === 'gate-codes' }"
        @click="selectSection('gate-codes')"
      >
        Gate codes
      </button>
      <button
        type="button"
        class="subtab-btn"
        :class="{ active: activeSection === 'audit-logs' }"
        @click="selectSection('audit-logs')"
      >
        Audit log
      </button>
    </nav>

    <!-- Accounts (FR-24) -->
    <section v-if="activeSection === 'accounts'" class="panel">
      <div class="section-header">
        <div>
          <h2>Staff accounts</h2>
          <p class="subtitle">Create guard or administrator accounts, change roles, or deactivate access.</p>
        </div>
        <button type="button" class="btn-ghost" :disabled="usersLoading" @click="loadUsers">
          {{ usersLoading ? 'Refreshing…' : 'Refresh' }}
        </button>
      </div>

      <div v-if="usersError" class="alert alert-error" role="alert">{{ usersError }}</div>
      <div v-if="userNotice" class="alert alert-success" role="status">{{ userNotice }}</div>

      <form class="inline-card" novalidate @submit.prevent="handleCreateUser">
        <h3>Create staff account</h3>
        <div class="form-grid">
          <div class="field">
            <label for="newUserFullName">Full name</label>
            <input id="newUserFullName" v-model="newUserForm.fullName" type="text" placeholder="e.g. Jose Santos" />
            <p v-if="newUserFieldErrors.fullName" class="field-error">{{ newUserFieldErrors.fullName }}</p>
          </div>
          <div class="field">
            <label for="newUserUsername">Username</label>
            <input id="newUserUsername" v-model="newUserForm.username" type="text" placeholder="e.g. guard_santos" />
            <p v-if="newUserFieldErrors.username" class="field-error">{{ newUserFieldErrors.username }}</p>
          </div>
          <div class="field">
            <label for="newUserRole">Role</label>
            <select id="newUserRole" v-model="newUserForm.role">
              <option value="guard">Guard</option>
              <option value="admin">Administrator</option>
            </select>
          </div>
          <div class="field">
            <label for="newUserPassword">Password (min 10 chars)</label>
            <input id="newUserPassword" v-model="newUserForm.password" type="password" autocomplete="new-password" />
            <p v-if="newUserFieldErrors.password" class="field-error">{{ newUserFieldErrors.password }}</p>
          </div>
        </div>
        <button type="submit" class="btn-primary" :disabled="isCreatingUser">
          {{ isCreatingUser ? 'Creating…' : 'Create account' }}
        </button>
      </form>

      <ul class="item-list">
        <li v-for="user in staffUsers" :key="user.id" class="item-row">
          <div class="item-main">
            <div class="item-title">
              <strong>{{ user.fullName }}</strong>
              <span class="muted">@{{ user.username }}</span>
              <span class="badge" :class="user.isActive ? 'badge-active' : 'badge-muted'">
                {{ user.isActive ? 'Active' : 'Deactivated' }}
              </span>
              <span v-if="user.isLocked" class="badge badge-warn">Locked</span>
            </div>
          </div>
          <div class="item-actions">
            <select
              :aria-label="`Role for ${user.username}`"
              :value="user.role"
              :disabled="updatingUserId === user.id || user.id === currentUserId"
              @change="handleRoleChange(user, ($event.target as HTMLSelectElement).value as 'guard' | 'admin')"
            >
              <option value="guard">Guard</option>
              <option value="admin">Administrator</option>
            </select>
            <button
              type="button"
              class="btn-ghost"
              :disabled="updatingUserId === user.id || user.id === currentUserId"
              @click="handleToggleUserActive(user)"
            >
              {{ user.isActive ? 'Deactivate' : 'Reactivate' }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- Destinations (FR-25) -->
    <section v-else-if="activeSection === 'destinations'" class="panel">
      <div class="section-header">
        <div>
          <h2>Destinations</h2>
          <p class="subtitle">Manage school offices available on check-in forms.</p>
        </div>
        <button type="button" class="btn-ghost" :disabled="destsLoading" @click="loadDestinations">
          {{ destsLoading ? 'Refreshing…' : 'Refresh' }}
        </button>
      </div>

      <div v-if="destsError" class="alert alert-error" role="alert">{{ destsError }}</div>
      <div v-if="destNotice" class="alert alert-success" role="status">{{ destNotice }}</div>

      <form class="inline-card add-row" novalidate @submit.prevent="handleCreateDestination">
        <div class="field grow">
          <label for="newDestName">Add destination</label>
          <input id="newDestName" v-model="newDestName" type="text" maxlength="80" placeholder="e.g. Science Building" />
          <p v-if="newDestError" class="field-error">{{ newDestError }}</p>
        </div>
        <button type="submit" class="btn-primary" :disabled="isCreatingDest">
          {{ isCreatingDest ? 'Adding…' : 'Add destination' }}
        </button>
      </form>

      <ul class="item-list">
        <li v-for="dest in destinationsList" :key="dest.id" class="item-row">
          <div class="item-main">
            <template v-if="editingDestId === dest.id">
              <div class="edit-inline">
                <input
                  v-model="editingDestName"
                  type="text"
                  maxlength="80"
                  :aria-label="`Rename ${dest.name}`"
                />
                <button
                  type="button"
                  class="btn-primary"
                  :disabled="savingDestId === dest.id"
                  @click="handleSaveRenameDest(dest)"
                >
                  Save
                </button>
                <button type="button" class="btn-ghost" @click="editingDestId = null">Cancel</button>
              </div>
            </template>
            <div v-else class="item-title">
              <strong>{{ dest.name }}</strong>
              <span class="badge" :class="dest.isActive ? 'badge-active' : 'badge-muted'">
                {{ dest.isActive ? 'Active' : 'Inactive' }}
              </span>
              <span v-if="dest.isOther" class="badge badge-muted">Protected</span>
            </div>
          </div>
          <div v-if="!dest.isOther && editingDestId !== dest.id" class="item-actions">
            <button type="button" class="btn-ghost" @click="startRenameDest(dest)">Rename</button>
            <button
              type="button"
              class="btn-ghost"
              :disabled="savingDestId === dest.id"
              @click="handleToggleDestActive(dest)"
            >
              {{ dest.isActive ? 'Deactivate' : 'Activate' }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- Closing Time (FR-26) -->
    <section v-else-if="activeSection === 'closing-time'" class="panel">
      <div class="section-header">
        <div>
          <h2>Closing time</h2>
          <p class="subtitle">Daily time when active visits are auto-closed.</p>
        </div>
      </div>

      <div v-if="closingTimeError" class="alert alert-error" role="alert">{{ closingTimeError }}</div>
      <div v-if="closingTimeNotice" class="alert alert-success" role="status">{{ closingTimeNotice }}</div>

      <form class="inline-card add-row" novalidate @submit.prevent="handleSaveClosingTime">
        <div class="field">
          <label for="closingTimeInput">Closing time (24-hour)</label>
          <input id="closingTimeInput" v-model="closingTimeInput" type="time" :disabled="closingTimeLoading" />
        </div>
        <button type="submit" class="btn-primary" :disabled="closingTimeSaving || closingTimeLoading">
          {{ closingTimeSaving ? 'Saving…' : 'Save closing time' }}
        </button>
      </form>

      <p v-if="closingTimeSettings?.updatedAt" class="muted">
        Last updated {{ formatDate(closingTimeSettings.updatedAt) }} at
        {{ formatTime(closingTimeSettings.updatedAt) }}
        <template v-if="closingTimeSettings.updatedBy">
          by {{ closingTimeSettings.updatedBy.fullName }} (@{{ closingTimeSettings.updatedBy.username }})
        </template>
      </p>
    </section>

    <!-- Gate Codes (FR-28) -->
    <section v-else-if="activeSection === 'gate-codes'" class="panel">
      <div class="section-header no-print">
        <div>
          <h2>Entrance &amp; exit gate codes</h2>
          <p class="subtitle">Print posters for the main gate or regenerate codes to invalidate old copies at once.</p>
        </div>
        <button type="button" class="btn-ghost" :disabled="gateCodesLoading" @click="loadGateCodes">
          {{ gateCodesLoading ? 'Refreshing…' : 'Refresh' }}
        </button>
      </div>

      <div v-if="gateCodesError" class="alert alert-error no-print" role="alert">{{ gateCodesError }}</div>
      <div v-if="gateCodesNotice" class="alert alert-success no-print" role="status">{{ gateCodesNotice }}</div>

      <div class="gate-grid">
        <article
          v-for="item in [
            { kind: 'entrance' as const, title: 'Entrance Code', hint: 'Visitors scan to check in', data: entranceQr },
            { kind: 'exit' as const, title: 'Exit Code', hint: 'Visitors scan to check out', data: exitQr },
          ]"
          :key="item.kind"
          class="gate-poster"
          :class="{ 'hide-on-print': printingKind !== null && printingKind !== item.kind }"
        >
          <header class="poster-head">
            <span class="poster-eyebrow">School Main Entrance</span>
            <h3>{{ item.title }}</h3>
            <p class="muted">{{ item.hint }}</p>
          </header>

          <div v-if="item.data" class="qr-box">
            <svg
              class="qr-svg"
              :viewBox="`0 0 ${item.data.qr.size} ${item.data.qr.size}`"
              role="img"
              :aria-label="`${item.title} QR code`"
              shape-rendering="crispEdges"
            >
              <rect width="100%" height="100%" fill="#ffffff" />
              <path :d="item.data.qr.path" fill="#0f233a" />
            </svg>
            <code class="qr-url">{{ item.data.url }}</code>
            <span class="muted tabular no-print">
              Created {{ formatDate(item.data.record.createdAt) }}
              {{ formatTime(item.data.record.createdAt) }}
            </span>
          </div>
          <p v-else class="muted">No active {{ item.kind }} code yet.</p>

          <div class="gate-actions no-print">
            <button
              v-if="item.data"
              type="button"
              class="btn-primary"
              @click="handlePrintGateCode(item.kind)"
            >
              Print poster
            </button>
            <template v-if="confirmRegenerateKind === item.kind">
              <button
                type="button"
                class="btn-danger"
                :disabled="regeneratingKind === item.kind"
                @click="handleRegenerateGateCode(item.kind)"
              >
                {{ regeneratingKind === item.kind ? 'Regenerating…' : 'Confirm regenerate' }}
              </button>
              <button type="button" class="btn-ghost" @click="confirmRegenerateKind = null">
                Cancel
              </button>
            </template>
            <button
              v-else
              type="button"
              class="btn-ghost"
              @click="confirmRegenerateKind = item.kind"
            >
              Regenerate
            </button>
          </div>
        </article>
      </div>
    </section>

    <!-- Audit Logs (FR-27) -->
    <section v-else-if="activeSection === 'audit-logs'" class="panel">
      <div class="section-header">
        <div>
          <h2>Audit log</h2>
          <p class="subtitle">Record of visit edits and deletions by administrators.</p>
        </div>
        <button type="button" class="btn-ghost" :disabled="auditLoading" @click="loadAuditLogs(auditPage)">
          {{ auditLoading ? 'Refreshing…' : 'Refresh' }}
        </button>
      </div>

      <div v-if="auditError" class="alert alert-error" role="alert">{{ auditError }}</div>
      <p v-else-if="auditLogs.length === 0 && !auditLoading" class="muted">
        No visit edits or deletions recorded yet.
      </p>

      <ul v-else class="item-list">
        <li v-for="entry in auditLogs" :key="entry.id" class="item-row">
          <div class="item-main">
            <div class="item-title">
              <span class="badge badge-warn">{{ entry.action }}</span>
              <strong v-if="entry.visitId">Visit #{{ entry.visitId }}</strong>
              <span>{{ formatAuditSummary(entry) }}</span>
            </div>
            <span class="muted tabular">
              {{ formatDate(entry.createdAt) }} {{ formatTime(entry.createdAt) }}
              <template v-if="entry.user">
                · {{ entry.user.fullName }} (@{{ entry.user.username }})
              </template>
            </span>
          </div>
        </li>
      </ul>

      <div v-if="auditTotal > auditPageSize" class="pagination">
        <button
          type="button"
          class="btn-ghost"
          :disabled="auditPage <= 1 || auditLoading"
          @click="loadAuditLogs(auditPage - 1)"
        >
          Previous
        </button>
        <span class="tabular">Page {{ auditPage }} of {{ auditTotalPages }}</span>
        <button
          type="button"
          class="btn-ghost"
          :disabled="auditPage >= auditTotalPages || auditLoading"
          @click="loadAuditLogs(auditPage + 1)"
        >
          Next
        </button>
      </div>
    </section>
  </section>
</template>

<style scoped>
.admin-stack {
  display: grid;
  gap: 14px;
}

.admin-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.subtab-btn {
  min-height: 38px;
  padding: 6px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--ink-muted);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
}

.subtab-btn.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 700;
}

.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 20px;
  display: grid;
  gap: 16px;
}

.section-header {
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

h3 {
  margin: 0;
  font-size: 1rem;
}

.subtitle,
.muted {
  margin: 2px 0 0;
  font-size: 0.88rem;
  color: var(--ink-muted);
}

.inline-card {
  background: var(--bg-canvas);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 14px;
  display: grid;
  gap: 12px;
}

.add-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
}

.grow {
  flex: 1 1 240px;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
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
  min-height: 40px;
  padding: 7px 10px;
  font-size: 0.92rem;
  background: var(--bg-surface);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
}

.field-error {
  margin: 0;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--status-error);
}

.item-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 10px;
}

.item-row {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  padding: 12px 14px;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}

.item-main {
  display: grid;
  gap: 4px;
}

.item-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.item-actions,
.edit-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.btn-primary,
.btn-danger,
.btn-ghost {
  min-height: 38px;
  padding: 7px 14px;
  border-radius: var(--radius-sm);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
}

.btn-primary {
  border: 0;
  background: var(--accent);
  color: #ffffff;
  font-weight: 700;
  justify-self: start;
}

.btn-danger {
  border: 0;
  background: var(--status-error);
  color: #ffffff;
  font-weight: 700;
}

.btn-ghost {
  border: 1px solid var(--border);
  background: var(--bg-surface);
}

.btn-primary:disabled,
.btn-danger:disabled,
.btn-ghost:disabled {
  opacity: 0.65;
  cursor: not-allowed;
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

.gate-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 16px;
}

.gate-poster {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  padding: 18px;
  display: grid;
  gap: 14px;
  justify-items: center;
  text-align: center;
}

.poster-head {
  display: grid;
  gap: 4px;
}

.poster-eyebrow {
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
}

.qr-box {
  display: grid;
  gap: 10px;
  justify-items: center;
}

.qr-svg {
  width: 200px;
  height: 200px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: #ffffff;
}

.qr-url {
  font-size: 0.78rem;
  word-break: break-all;
  color: var(--ink-muted);
}

.gate-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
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

.alert {
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  font-size: 0.9rem;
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

@media print {
  .no-print,
  .hide-on-print {
    display: none !important;
  }

  .panel {
    border: 0;
    box-shadow: none;
    padding: 0;
  }

  .gate-poster {
    border: 2px solid #0f233a;
    background: #ffffff;
    padding: 28px;
  }

  .qr-svg {
    width: 280px;
    height: 280px;
  }
}
</style>
