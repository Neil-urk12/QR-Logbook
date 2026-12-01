import { requestJson } from './api-client'
import type {
  CreatedVisit,
  DestinationOption,
  PurposeOption,
  VisitDestinationSummary,
} from './public-api'

export interface VisitOptions {
  purposes: PurposeOption[]
  destinations: DestinationOption[]
}

export interface ActiveVisit {
  id: number
  fullName: string
  contactNumber: string
  purpose: string
  purposeLabel: string
  purposeOther: string | null
  destinations: VisitDestinationSummary[]
  personVisited: string | null
  entryMethod: 'qr' | 'manual'
  registeredByName: string | null
  checkedInAt: string
  accompaniedByVisitId: number | null
  guardianName: string | null
  childCount: number
}

export interface ManualCheckInPayload {
  isChild: boolean
  accompaniedByVisitId?: number
  fullName: string
  contactNumber?: string
  purpose: string
  purposeOther?: string
  destinations: Array<{ destinationId: number; otherText?: string }>
  personVisited?: string
}

export function fetchVisitOptions(): Promise<VisitOptions> {
  return requestJson<VisitOptions>('/api/staff/visit-options')
}

export async function fetchActiveVisits(isPoll = false): Promise<ActiveVisit[]> {
  const data = await requestJson<{ visits: ActiveVisit[] }>('/api/staff/visits/active', {
    headers: isPoll ? { 'X-Poll': '1' } : undefined,
  })
  return data.visits
}

export async function createManualVisit(payload: ManualCheckInPayload): Promise<CreatedVisit> {
  const data = await requestJson<{ visit: CreatedVisit }>('/api/staff/visits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return data.visit
}

export function checkOutVisitAsStaff(
  visitId: number,
): Promise<{ visitId: number; checkedOutAt: string; checkedOutChildIds: number[] }> {
  return requestJson<{ visitId: number; checkedOutAt: string; checkedOutChildIds: number[] }>(
    `/api/staff/visits/${visitId}/checkout`,
    { method: 'POST' },
  )
}

export interface DashboardVisitItem {
  id: number
  fullName: string
  isAnonymized: boolean
  purpose: string
  purposeLabel: string
  purposeOther: string | null
  destinations: VisitDestinationSummary[]
  entryMethod: 'qr' | 'manual'
  checkedInAt: string
  checkedOutAt: string | null
  autoClosed: boolean
  accompaniedByVisitId: number | null
  guardianName: string | null
}

export interface DashboardSummary {
  todayCount: number
  activeCount: number
  byDestination: Array<{ destinationId: number; name: string; count: number }>
  byPurpose: Array<{ purpose: string; label: string; count: number }>
  recentVisits: DashboardVisitItem[]
}

export interface VisitFilterParams {
  q?: string
  dateFrom?: string
  dateTo?: string
  purpose?: string
  destinationId?: number | ''
  personVisited?: string
  autoClosed?: '' | 'true' | 'false'
}

export interface LogbookFilters extends VisitFilterParams {
  page?: number
  pageSize?: number
}

export interface LogbookVisit {
  id: number
  fullName: string
  isAnonymized: boolean
  contactNumber: string | null
  purpose: string
  purposeLabel: string
  purposeOther: string | null
  destinations: VisitDestinationSummary[]
  personVisited: string | null
  entryMethod: 'qr' | 'manual'
  checkedInAt: string
  checkedOutAt: string | null
  autoClosed: boolean
  accompaniedByVisitId: number | null
  guardianName: string | null
}

export interface LogbookResponse {
  total: number
  page: number
  pageSize: number
  visits: LogbookVisit[]
}

export interface VisitDetail {
  id: number
  fullName: string
  isAnonymized: boolean
  contactNumber: string | null
  purpose: string
  purposeLabel: string
  purposeOther: string | null
  destinations: VisitDestinationSummary[]
  personVisited: string | null
  entryMethod: 'qr' | 'manual'
  registeredBy: { id: number; fullName: string; username: string } | null
  checkedInAt: string
  checkedOutAt: string | null
  checkedOutBy: { id: number; fullName: string; username: string } | null
  autoClosed: boolean
  anonymizedAt: string | null
  guardian: {
    id: number
    fullName: string
    checkedInAt: string
    checkedOutAt: string | null
  } | null
  children: Array<{
    id: number
    fullName: string
    isAnonymized: boolean
    purpose: string
    purposeLabel: string
    purposeOther: string | null
    destinations: VisitDestinationSummary[]
    checkedInAt: string
    checkedOutAt: string | null
    autoClosed: boolean
  }>
}

export function fetchDashboardSummary(): Promise<DashboardSummary> {
  const params = new URLSearchParams({
    tzOffsetMinutes: String(new Date().getTimezoneOffset()),
  })
  return requestJson<DashboardSummary>(`/api/staff/dashboard?${params.toString()}`)
}

export function buildVisitFilterSearchParams(filters: VisitFilterParams = {}): URLSearchParams {
  const params = new URLSearchParams({
    tzOffsetMinutes: String(new Date().getTimezoneOffset()),
  })
  if (filters.q?.trim()) params.set('q', filters.q.trim())
  if (filters.dateFrom) params.set('dateFrom', filters.dateFrom)
  if (filters.dateTo) params.set('dateTo', filters.dateTo)
  if (filters.purpose) params.set('purpose', filters.purpose)
  if (filters.destinationId) params.set('destinationId', String(filters.destinationId))
  if (filters.personVisited?.trim()) params.set('personVisited', filters.personVisited.trim())
  if (filters.autoClosed) params.set('autoClosed', filters.autoClosed)
  return params
}

export function fetchLogbookVisits(filters: LogbookFilters = {}): Promise<LogbookResponse> {
  const params = buildVisitFilterSearchParams(filters)
  if (filters.page) params.set('page', String(filters.page))
  if (filters.pageSize) params.set('pageSize', String(filters.pageSize))
  return requestJson<LogbookResponse>(`/api/staff/visits?${params.toString()}`)
}

export async function fetchVisitDetail(visitId: number): Promise<VisitDetail> {
  const data = await requestJson<{ visit: VisitDetail }>(`/api/staff/visits/${visitId}`)
  return data.visit
}
