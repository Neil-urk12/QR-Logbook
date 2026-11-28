<script setup lang="ts">
import { ref } from 'vue'

const status = ref('checking…')
fetch('/api/health')
  .then((r) => r.json())
  .then((body) => (status.value = body.status))
  .catch(() => (status.value = 'unreachable'))
</script>

<template>
  <main>
    <h1>Visitor Logbook</h1>
    <p>API: {{ status }}</p>
  </main>
</template>
