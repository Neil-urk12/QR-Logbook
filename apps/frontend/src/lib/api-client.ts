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

export async function parseApiError(response: Response): Promise<ApiError> {
  let body: Record<string, unknown> = {}
  try {
    body = (await response.json()) as Record<string, unknown>
  } catch {
    body = {}
  }
  const message =
    typeof body.error === 'string'
      ? body.error
      : 'Unable to complete this request. Please try again.'
  const code = typeof body.code === 'string' ? body.code : undefined
  const rawFieldErrors =
    body.fieldErrors && typeof body.fieldErrors === 'object'
      ? (body.fieldErrors as Record<string, string>)
      : {}
  return new ApiError(message, response.status, code, rawFieldErrors)
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (!response.ok) {
    throw await parseApiError(response)
  }

  let body: Record<string, unknown> = {}
  try {
    body = (await response.json()) as Record<string, unknown>
  } catch {
    body = {}
  }
  return body as T
}
