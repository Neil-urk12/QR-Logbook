import { requestJson } from './api-client'
import type { VisitDestinationSummary } from './public-api'

export interface AdminStaffUser {
  id: number
  fullName: string
  username: string
  role: 'guard' | 'admin'
  isActive: boolean
  isLocked: boolean
  createdAt: string
}

export interface CreateAdminUserPayload {
  fullName: string
  username: string
  role: 'guard' | 'admin'
  password: string
}

export interface UpdateAdminUserPayload {
  role?: 'guard' | 'admin'
  isActive?: boolean
}

export interface AdminDestination {
  id: number
  name: string
  isActive: boolean
  isOther: boolean
}

export interface ClosingTimeSettings {
  closingTime: string
  updatedAt: string | null
  updatedBy: { id: number; fullName: string; username: string } | null
}

export interface GateCodeRecord {
  id: number
  kind: 'entrance' | 'exit'
  token: string
  isActive: boolean
  createdAt: string
  createdBy: { id: number; fullName: string; username: string } | null
}

export interface GateCodesResponse {
  entrance: GateCodeRecord | null
  exit: GateCodeRecord | null
  history: GateCodeRecord[]
}

export interface AuditLogEntry {
  id: number
  action: string
  visitId: number | null
  details: Record<string, unknown> | string | null
  createdAt: string
  user: { id: number; fullName: string; username: string } | null
}

export interface AuditLogsResponse {
  total: number
  page: number
  pageSize: number
  logs: AuditLogEntry[]
}

export interface AdminVisitUpdatePayload {
  fullName: string
  contactNumber: string
  purpose: string
  purposeOther?: string | null
  destinations: Array<{ destinationId: number; otherText?: string }>
  personVisited?: string | null
  checkedInAt: string
  checkedOutAt: string | null
}

export async function fetchAdminUsers(): Promise<AdminStaffUser[]> {
  const data = await requestJson<{ users: AdminStaffUser[] }>('/api/admin/users')
  return data.users
}

export async function createAdminUser(payload: CreateAdminUserPayload): Promise<AdminStaffUser> {
  const data = await requestJson<{ user: AdminStaffUser }>('/api/admin/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return data.user
}

export async function updateAdminUser(
  userId: number,
  payload: UpdateAdminUserPayload,
): Promise<AdminStaffUser> {
  const data = await requestJson<{ user: AdminStaffUser }>(`/api/admin/users/${userId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return data.user
}

export async function fetchAdminDestinations(): Promise<AdminDestination[]> {
  const data = await requestJson<{ destinations: AdminDestination[] }>('/api/admin/destinations')
  return data.destinations
}

export async function createAdminDestination(name: string): Promise<AdminDestination> {
  const data = await requestJson<{ destination: AdminDestination }>('/api/admin/destinations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  })
  return data.destination
}

export async function updateAdminDestination(
  destinationId: number,
  payload: { name?: string; isActive?: boolean },
): Promise<AdminDestination> {
  const data = await requestJson<{ destination: AdminDestination }>(
    `/api/admin/destinations/${destinationId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  )
  return data.destination
}

export function fetchClosingTime(): Promise<ClosingTimeSettings> {
  return requestJson<ClosingTimeSettings>('/api/admin/settings/closing-time')
}

export function updateClosingTime(closingTime: string): Promise<ClosingTimeSettings> {
  return requestJson<ClosingTimeSettings>('/api/admin/settings/closing-time', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ closingTime }),
  })
}

export function fetchGateCodes(): Promise<GateCodesResponse> {
  return requestJson<GateCodesResponse>('/api/admin/gate-codes')
}

export async function regenerateGateCode(kind: 'entrance' | 'exit'): Promise<GateCodeRecord> {
  const data = await requestJson<{ gateCode: GateCodeRecord }>(
    '/api/admin/gate-codes/regenerate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind }),
    },
  )
  return data.gateCode
}

export function fetchAuditLogs(page = 1, pageSize = 25): Promise<AuditLogsResponse> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  })
  return requestJson<AuditLogsResponse>(`/api/admin/audit-logs?${params.toString()}`)
}

export async function updateVisitAsAdmin(
  visitId: number,
  payload: AdminVisitUpdatePayload,
): Promise<{
  id: number
  fullName: string
  destinations: VisitDestinationSummary[]
}> {
  const data = await requestJson<{
    visit: { id: number; fullName: string; destinations: VisitDestinationSummary[] }
  }>(`/api/admin/visits/${visitId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return data.visit
}

export function deleteVisitAsAdmin(
  visitId: number,
): Promise<{ ok: boolean; deletedVisitId: number }> {
  return requestJson<{ ok: boolean; deletedVisitId: number }>(`/api/admin/visits/${visitId}`, {
    method: 'DELETE',
  })
}
