import { defineStore } from 'pinia'
import { ref } from 'vue'
import {
  fetchCurrentStaff,
  loginStaff,
  logoutStaff,
  type StaffUser,
} from '@/lib/auth-api'

export const useAuthStore = defineStore('auth', () => {
  const user = ref<StaffUser | null>(null)
  const initialized = ref(false)
  let inFlightLoad: Promise<StaffUser | null> | null = null

  async function loadSession(force = false): Promise<StaffUser | null> {
    if (initialized.value && !force) return user.value
    if (inFlightLoad) return inFlightLoad

    inFlightLoad = fetchCurrentStaff()
      .then((loaded) => {
        user.value = loaded
        initialized.value = true
        return loaded
      })
      .catch(() => {
        user.value = null
        initialized.value = true
        return null
      })
      .finally(() => {
        inFlightLoad = null
      })

    return inFlightLoad
  }

  async function login(username: string, password: string): Promise<StaffUser> {
    const signedIn = await loginStaff(username, password)
    user.value = signedIn
    initialized.value = true
    return signedIn
  }

  async function logout(): Promise<void> {
    await logoutStaff()
    user.value = null
    initialized.value = true
  }

  function clearSession() {
    user.value = null
    initialized.value = true
  }

  return {
    user,
    initialized,
    loadSession,
    login,
    logout,
    clearSession,
  }
})
