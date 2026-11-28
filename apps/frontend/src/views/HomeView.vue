<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'

const apiStatus = ref<'checking' | 'online' | 'offline'>('checking')

onMounted(async () => {
  try {
    const res = await fetch('/api/health')
    apiStatus.value = res.ok ? 'online' : 'offline'
  } catch {
    apiStatus.value = 'offline'
  }
})
</script>

<template>
  <main class="gate-shell">
    <section class="welcome-card">
      <div class="eyebrow">School Main Entrance</div>
      <h1>Visitor Logbook</h1>
      <p class="lead">
        Visitors entering the campus register using the QR code posted at the main entrance.
      </p>

      <ol class="steps">
        <li>
          <strong>Arriving:</strong>
          <span>Scan the posted entrance code with your phone camera to open the check-in form.</span>
        </li>
        <li>
          <strong>Leaving:</strong>
          <span>Scan the posted exit code at the gate to check out.</span>
        </li>
        <li>
          <strong>Need help or no smartphone?</strong>
          <span>Ask the guard at the main entrance to register or check out your visit.</span>
        </li>
      </ol>

      <p class="service-note" :data-state="apiStatus">
        <span class="dot" aria-hidden="true"></span>
        <span v-if="apiStatus === 'checking'">Checking entrance log service…</span>
        <span v-else-if="apiStatus === 'online'">Entrance log service ready</span>
        <span v-else>Entrance log service unavailable — use the paper logbook with the guard</span>
      </p>

      <div class="staff-link-row">
        <RouterLink to="/login" class="staff-link">Staff sign in</RouterLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.gate-shell {
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 20px 16px;
}

.welcome-card {
  width: 100%;
  max-width: 480px;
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
  margin: 0 0 10px;
  font-size: clamp(1.65rem, 4vw, 2rem);
  line-height: 1.15;
  letter-spacing: -0.02em;
}

.lead {
  margin: 0 0 22px;
  color: var(--ink-muted);
}

.steps {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 12px;
}

.steps li {
  display: grid;
  gap: 2px;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
}

.steps strong {
  font-size: 0.95rem;
}

.steps span {
  font-size: 0.92rem;
  color: var(--ink-muted);
}

.service-note {
  margin: 22px 0 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.85rem;
  color: var(--ink-muted);
}

.dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: var(--ink-muted);
  flex-shrink: 0;
}

.service-note[data-state='online'] .dot {
  background: var(--status-active);
}

.service-note[data-state='offline'] .dot {
  background: var(--status-error);
}

.staff-link-row {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  text-align: right;
}

.staff-link {
  color: var(--accent);
  font-size: 0.9rem;
  font-weight: 600;
  text-decoration: none;
}

.staff-link:hover {
  text-decoration: underline;
}
</style>
