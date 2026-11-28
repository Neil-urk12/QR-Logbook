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

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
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
        : 'Unable to complete this request. Please try again.'
    const code = typeof body.code === 'string' ? body.code : undefined
    const rawFieldErrors =
      body.fieldErrors && typeof body.fieldErrors === 'object'
        ? (body.fieldErrors as Record<string, string>)
        : {}
    throw new ApiError(message, response.status, code, rawFieldErrors)
  }

  return body as T
}
