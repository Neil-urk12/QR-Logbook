import { fileURLToPath, URL } from 'node:url'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    vue(),
    vueDevTools(),
  ],
  // Forward API calls to `wrangler dev` while running the Vite dev server.
  // Object form on purpose: the string shorthand turns on changeOrigin, which rewrites Host to
  // :8787 so the backend's same-origin check rejects the browser's Origin (any dev port).
  server: { proxy: { '/api': { target: 'http://localhost:8787', changeOrigin: false } } },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
