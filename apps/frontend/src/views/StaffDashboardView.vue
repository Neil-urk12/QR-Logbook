<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ApiError } from '@/lib/api-client'
import { verifyStaffSession } from '@/lib/auth-api'
import { useAuthStore } from '@/stores/auth'

const router = useRouter()
const auth = useAuthStore()
const isSigningOut = ref(false)
const sessionVerified = ref(false)
const isVerifying = ref(false)
const verificationError = ref('')
const logoutError = ref('')

async function verifySession() {
  isVerifying.value = true
  verificationError.value = ''
  try {
    const user = await verifyStaffSession()
    auth.user = user
    sessionVerified.value = true
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      auth.clearSession()
      await router.replace({ name: 'login', query: { reason: 'expired' } })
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

onMounted(verifySession)

async function handleLogout() {
  isSigningOut.value = true
  logoutError.value = ''
  try {
    await auth.logout()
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

      <section class="panel">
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

        <h2>Staff workspace</h2>
        <p class="lead">
          Authentication and role permissions are active. Guard and administrator tools will appear
          here as the next features are built:
        </p>

        <ul class="roadmap">
          <li>
            <strong>Guard &amp; Admin:</strong> Active visitor list, manual &amp; child check-in,
            guard check-out, logbook search and filters, and daily dashboard.
          </li>
          <li v-if="auth.user?.role === 'admin'">
            <strong>Administrator only:</strong> Gate code regeneration, staff accounts,
            destinations, closing time settings, visit edit/delete audit log, and CSV/PDF reports.
          </li>
        </ul>
      </section>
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
  max-width: 960px;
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
  max-width: 960px;
  margin: 0 auto;
  padding: 24px 16px;
}

.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 24px;
}

.status-line {
  margin: 0 0 18px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 0.88rem;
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

.alert {
  margin-bottom: 16px;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  font-size: 0.9rem;
  font-weight: 600;
}

.alert-error {
  color: var(--status-error);
  background: var(--status-error-bg);
}

.btn-retry {
  margin-left: auto;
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

.btn-retry:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

h2 {
  margin: 0 0 8px;
  font-size: 1.25rem;
}

.lead {
  margin: 0 0 16px;
  color: var(--ink-muted);
}

.roadmap {
  margin: 0;
  padding-left: 20px;
  display: grid;
  gap: 10px;
  color: var(--ink-primary);
}
</style>
