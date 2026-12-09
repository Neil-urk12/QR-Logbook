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
    <div class="book">
      <div class="cover">
        <div class="label-plate">
          <span class="plate-title">Visitor Logbook</span>
          <span class="plate-sub">School main entrance</span>
        </div>
        <p class="cover-note">
          Visiting the school? You don’t need an account. Scan the entrance code at the gate.
        </p>
      </div>

      <section class="page" aria-labelledby="login-heading">
        <h1 id="login-heading">Staff sign in</h1>
        <p class="subtitle">For gate guards and administrators.</p>

        <div v-if="expiredNotice" class="alert alert-warn" role="status">
          You were signed out after an hour without activity. Sign in again to continue.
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
              :aria-describedby="fieldErrors.username ? 'err-username' : undefined"
              required
              @input="clearFieldError('username')"
            />
            <p v-if="fieldErrors.username" id="err-username" class="field-error">
              {{ fieldErrors.username }}
            </p>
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
                :aria-describedby="fieldErrors.password ? 'err-password' : undefined"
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
            <p v-if="fieldErrors.password" id="err-password" class="field-error">
              {{ fieldErrors.password }}
            </p>
          </div>

          <button type="submit" class="btn-submit" :disabled="isSubmitting">
            {{ isSubmitting ? 'Signing in…' : 'Sign in' }}
          </button>
        </form>

        <RouterLink to="/" class="back-link">Back to the visitor page</RouterLink>
      </section>
    </div>
  </main>
</template>

<style scoped>
.login-shell {
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 24px 16px;
}

/* An open record book: cloth cover on the left, ruled first page on the right. */
.book {
  width: 100%;
  max-width: 820px;
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1fr);
  border-radius: var(--radius-lg);
  overflow: hidden;
  border: 1px solid var(--border);
  box-shadow: 0 18px 40px -24px rgba(28, 37, 51, 0.45);
}

.cover {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 32px;
  padding: 56px 32px 28px 52px;
  background:
    linear-gradient(to right, var(--spine-deep) 0 22px, transparent 22px),
    var(--spine);
  color: var(--spine-ink);
}

.label-plate {
  display: grid;
  gap: 4px;
  padding: 18px 20px;
  background: var(--spine-ink);
  color: var(--ink-primary);
  border-radius: 3px;
  box-shadow:
    inset 0 0 0 3px var(--spine-ink),
    inset 0 0 0 4px var(--spine);
}

.plate-title {
  font-family: var(--font-display);
  font-weight: 800;
  font-size: 1.6rem;
  letter-spacing: -0.02em;
  line-height: 1.05;
}

.plate-sub {
  font-size: 0.9rem;
  color: var(--ink-muted);
}

.cover-note {
  margin: 0;
  font-size: 0.9rem;
  line-height: 1.5;
  max-width: 34ch;
}

.page {
  padding: 40px 36px 28px;
  background: var(--bg-surface);
  display: grid;
  align-content: start;
  gap: 0;
}

h1 {
  margin: 0 0 4px;
  font-family: var(--font-display);
  font-weight: 800;
  font-size: 1.75rem;
  line-height: 1.15;
  letter-spacing: -0.02em;
}

.subtitle {
  margin: 0 0 22px;
  padding-bottom: 14px;
  border-bottom: 3px double color-mix(in srgb, var(--rule-blue) 45%, white);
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
  border-color: var(--rule-blue);
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rule-blue) 22%, transparent);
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
  min-width: 64px;
  padding: 0 14px;
  background: var(--bg-surface);
  border: 1.5px solid var(--border);
  border-radius: var(--radius-sm);
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
}

.toggle-btn:hover {
  background: var(--bg-subtle);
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

.back-link {
  justify-self: start;
  margin-top: 22px;
  padding: 6px 0;
  color: var(--rule-blue);
  font-size: 0.9rem;
  font-weight: 600;
}

.back-link:hover {
  color: var(--ink-primary);
}

@media (max-width: 700px) {
  .login-shell {
    place-items: start center;
    padding: 0;
  }

  .book {
    grid-template-columns: 1fr;
    border: 0;
    border-radius: 0;
    box-shadow: none;
    min-height: 100dvh;
    grid-template-rows: auto 1fr;
  }

  .cover {
    padding: 20px 20px 20px 36px;
    gap: 14px;
    background:
      linear-gradient(to right, var(--spine-deep) 0 14px, transparent 14px),
      var(--spine);
  }

  .label-plate {
    padding: 12px 14px;
  }

  .plate-title {
    font-size: 1.25rem;
  }

  .page {
    padding: 28px 20px;
  }
}
</style>
