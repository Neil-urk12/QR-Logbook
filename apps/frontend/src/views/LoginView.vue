<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ApiError } from '@/lib/api-client'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const username = ref('')
const password = ref('')
const showPassword = ref(false)
const isSubmitting = ref(false)
const formError = ref('')
const fieldErrors = reactive<Record<string, string>>({})

const expiredNotice = computed(() => route.query.reason === 'expired')

function safeRedirectTarget(): string {
  const raw = route.query.redirect
  if (typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//')) {
    return raw
  }
  return '/staff'
}

function clearFieldError(field: string) {
  delete fieldErrors[field]
}

async function handleSubmit() {
  formError.value = ''
  delete fieldErrors.username
  delete fieldErrors.password

  if (!username.value.trim()) {
    fieldErrors.username = 'Enter your username.'
  }
  if (!password.value) {
    fieldErrors.password = 'Enter your password.'
  }
  if (fieldErrors.username || fieldErrors.password) return

  isSubmitting.value = true
  try {
    await auth.login(username.value.trim(), password.value)
    await router.replace(safeRedirectTarget())
  } catch (error) {
    if (error instanceof ApiError) {
      Object.assign(fieldErrors, error.fieldErrors)
      formError.value = error.message
    } else {
      formError.value = 'Unable to reach the server. Check your connection and try again.'
    }
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <main class="login-shell">
    <section class="login-card">
      <div class="eyebrow">School Main Entrance</div>
      <h1>Staff sign in</h1>
      <p class="subtitle">Sign in with your guard or administrator account.</p>

      <div v-if="expiredNotice" class="alert alert-warn" role="status">
        Your session expired due to inactivity. Sign in again.
      </div>

      <div v-if="formError" class="alert alert-error" role="alert">
        {{ formError }}
      </div>

      <form class="login-form" novalidate @submit.prevent="handleSubmit">
        <div class="field">
          <label for="username">Username</label>
          <input
            id="username"
            v-model="username"
            type="text"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            :aria-invalid="Boolean(fieldErrors.username)"
            required
            @input="clearFieldError('username')"
          />
          <p v-if="fieldErrors.username" class="field-error">{{ fieldErrors.username }}</p>
        </div>

        <div class="field">
          <label for="password">Password</label>
          <div class="password-row">
            <input
              id="password"
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              autocomplete="current-password"
              :aria-invalid="Boolean(fieldErrors.password)"
              required
              @input="clearFieldError('password')"
            />
            <button
              type="button"
              class="toggle-btn"
              :aria-pressed="showPassword"
              @click="showPassword = !showPassword"
            >
              {{ showPassword ? 'Hide' : 'Show' }}
            </button>
          </div>
          <p v-if="fieldErrors.password" class="field-error">{{ fieldErrors.password }}</p>
        </div>

        <button type="submit" class="btn-submit" :disabled="isSubmitting">
          {{ isSubmitting ? 'Signing in…' : 'Sign in' }}
        </button>
      </form>

      <div class="card-footer">
        <RouterLink to="/" class="back-link">Back to main entrance info</RouterLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.login-shell {
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 20px 16px;
}

.login-card {
  width: 100%;
  max-width: 420px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  padding: 28px 24px;
}

.eyebrow {
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
  margin-bottom: 6px;
}

h1 {
  margin: 0 0 6px;
  font-size: 1.65rem;
  line-height: 1.15;
  letter-spacing: -0.02em;
}

.subtitle {
  margin: 0 0 20px;
  color: var(--ink-muted);
  font-size: 0.95rem;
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

.alert-warn {
  color: var(--status-warn);
  background: var(--status-warn-bg);
}

.login-form {
  display: grid;
  gap: 16px;
}

.field {
  display: grid;
  gap: 6px;
}

label {
  font-size: 0.92rem;
  font-weight: 600;
}

input {
  width: 100%;
  min-height: 48px;
  padding: 10px 14px;
  font-size: 1rem;
  background: var(--bg-surface);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
}

input:focus {
  border-color: var(--accent);
  outline: none;
  box-shadow: 0 0 0 3px rgba(14, 116, 144, 0.2);
}

input[aria-invalid='true'] {
  border-color: var(--status-error);
}

.password-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px;
}

.toggle-btn {
  min-height: 48px;
  padding: 0 14px;
  background: var(--bg-subtle);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
}

.field-error {
  margin: 0;
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--status-error);
}

.btn-submit {
  min-height: 48px;
  margin-top: 4px;
  padding: 12px 18px;
  background: var(--accent);
  color: #ffffff;
  border: 0;
  border-radius: var(--radius-sm);
  font-size: 1rem;
  font-weight: 700;
  cursor: pointer;
}

.btn-submit:hover:not(:disabled) {
  background: var(--accent-hover);
}

.btn-submit:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.card-footer {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  text-align: center;
}

.back-link {
  color: var(--ink-muted);
  font-size: 0.9rem;
  text-decoration: none;
}

.back-link:hover {
  color: var(--accent);
  text-decoration: underline;
}
</style>
