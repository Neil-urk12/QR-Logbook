import { parseApiError, requestJson } from './api-client'
import type { VisitDestinationSummary } from './public-api'
import {
  buildVisitFilterSearchParams,
  type LogbookVisit,
  type VisitFilterParams,
} from './staff-api'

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

export interface AdminReportSummary {
  totalCount: number
  activeCount: number
  checkedOutCount: number
  autoClosedCount: number
  anonymizedCount: number
  byDestination: Array<{ destinationId: number; name: string; count: number }>
  byPurpose: Array<{ purpose: string; label: string; count: number }>
}

export interface AdminReportResponse {
  summary: AdminReportSummary
  visits: LogbookVisit[]
  truncated: boolean
  rowLimit: number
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

export function fetchAdminReport(filters: VisitFilterParams = {}): Promise<AdminReportResponse> {
  const params = buildVisitFilterSearchParams(filters)
  return requestJson<AdminReportResponse>(`/api/admin/reports?${params.toString()}`)
}

export interface CsvExportResult {
  truncated: boolean
  rowLimit: number | null
}

export async function downloadAdminReportCsv(
  filters: VisitFilterParams = {},
): Promise<CsvExportResult> {
  const params = buildVisitFilterSearchParams(filters)
  const response = await fetch(`/api/admin/reports/csv?${params.toString()}`)
  if (!response.ok) {
    throw await parseApiError(response)
  }

  const disposition = response.headers.get('content-disposition') ?? ''
  const filenameMatch = /filename="([^"]+)"/.exec(disposition)
  const filename = filenameMatch?.[1] ?? 'visitor-report.csv'
  const truncated = response.headers.get('x-report-truncated') === 'true'
  const parsedLimit = Number(response.headers.get('x-report-row-limit'))
  const rowLimit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : null

  const blob = await response.blob()
  const objectUrl = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = filename
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    // Revoking synchronously after click() can cancel the download in Firefox and Safari.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
  }

  return { truncated, rowLimit }
}
