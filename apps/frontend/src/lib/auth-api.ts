import { requestJson } from './api-client'

export type StaffRole = 'guard' | 'admin'

export interface StaffUser {
  id: number
  fullName: string
  username: string
  role: StaffRole
}

export async function fetchCurrentStaff(): Promise<StaffUser | null> {
  const data = await requestJson<{ user: StaffUser | null }>('/api/auth/me')
  return data.user
}

export async function loginStaff(username: string, password: string): Promise<StaffUser> {
  const data = await requestJson<{ user: StaffUser }>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  return data.user
}

export async function logoutStaff(): Promise<void> {
  await requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
}

export async function verifyStaffSession(): Promise<StaffUser> {
  const data = await requestJson<{ user: StaffUser }>('/api/staff/session')
  return data.user
}
