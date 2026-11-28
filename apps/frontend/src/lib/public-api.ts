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

export class ApiError extends Error {
  status: number
  code?: string
  fieldErrors: Record<string, string>

  constructor(
    message: string,
    status: number,
    code?: string,
    fieldErrors: Record<string, string> = {},
  ) {
    super(message)
    this.status = status
    this.code = code
    this.fieldErrors = fieldErrors
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  let body: Record<string, unknown> = {}
  try {
    body = (await response.json()) as Record<string, unknown>
  } catch {
    body = {}
  }

  if (!response.ok) {
    const message =
      typeof body.error === 'string'
        ? body.error
        : 'Unable to complete this request. Please try again or see the guard.'
    const code = typeof body.code === 'string' ? body.code : undefined
    const rawFieldErrors =
      body.fieldErrors && typeof body.fieldErrors === 'object'
        ? (body.fieldErrors as Record<string, string>)
        : {}
    throw new ApiError(message, response.status, code, rawFieldErrors)
  }

  return body as T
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
