export class SpeedtestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 | 429 | 500 | 503 = 400,
  ) {
    super(message)
    this.name = 'SpeedtestError'
  }
}
