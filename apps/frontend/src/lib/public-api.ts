import { ApiError, requestJson } from './api-client'

export { ApiError }

export interface PurposeOption {
  value: string
  label: string
}

export interface DestinationOption {
  id: number
  name: string
  isOther: boolean
}

export interface EntranceMetadata {
  purposes: PurposeOption[]
  destinations: DestinationOption[]
}

export interface VisitDestinationSummary {
  id: number
  name: string
  otherText: string | null
}

export interface RememberedActiveVisit {
  checkoutToken: string
  fullName: string
  checkedInAt: string
  destinations: VisitDestinationSummary[]
}

export interface CreatedVisit {
  id: number
  checkoutToken: string
  fullName: string
  purpose: string
  purposeLabel: string
  purposeOther: string | null
  destinations: VisitDestinationSummary[]
  personVisited: string | null
  checkedInAt: string
}

export interface CheckInPayload {
  entranceCode: string
  fullName: string
  contactNumber: string
  purpose: string
  purposeOther?: string
  destinations: Array<{ destinationId: number; otherText?: string }>
  personVisited?: string
}

export function fetchEntranceMetadata(entranceCode: string): Promise<EntranceMetadata> {
  const query = new URLSearchParams({ code: entranceCode })
  return requestJson<EntranceMetadata>(`/api/public/entrance?${query.toString()}`)
}

export async function fetchRememberedVisits(
  entranceCode: string,
  checkoutTokens: string[],
): Promise<RememberedActiveVisit[]> {
  if (checkoutTokens.length === 0) return []
  const data = await requestJson<{ activeVisits: RememberedActiveVisit[] }>(
    '/api/public/remembered-visits',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entranceCode, checkoutTokens }),
    },
  )
  return data.activeVisits
}

export async function submitCheckIn(payload: CheckInPayload): Promise<CreatedVisit> {
  const data = await requestJson<{ visit: CreatedVisit }>('/api/public/visits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return data.visit
}

export function checkOutRememberedVisit(
  entranceCode: string,
  checkoutToken: string,
): Promise<{ visitId: number; checkedOutAt: string }> {
  return requestJson<{ visitId: number; checkedOutAt: string }>(
    '/api/public/remembered-visits/checkout',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entranceCode, checkoutToken }),
    },
  )
}

export interface ExitCheckoutResult {
  checkedOutAt: string
  checkedOutTokens: string[]
  checkedOutVisitors: Array<{ checkoutToken: string; fullName: string }>
  checkedOutChildCount: number
}

export async function fetchExitPreview(
  exitCode: string,
  checkoutTokens: string[],
): Promise<RememberedActiveVisit[]> {
  const data = await requestJson<{ activeVisits: RememberedActiveVisit[] }>(
    '/api/public/exit/preview',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ exitCode, checkoutTokens }),
    },
  )
  return data.activeVisits
}

export function confirmExitCheckout(
  exitCode: string,
  checkoutTokens: string[],
): Promise<ExitCheckoutResult> {
  return requestJson<ExitCheckoutResult>('/api/public/exit/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ exitCode, checkoutTokens }),
  })
}
