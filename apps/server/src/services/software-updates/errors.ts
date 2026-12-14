export class SoftwareUpdateError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 | 502 = 400,
  ) {
    super(message)
    this.name = 'SoftwareUpdateError'
  }
}
