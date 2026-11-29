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
