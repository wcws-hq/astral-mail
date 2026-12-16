/** Failures of a request to the Astral Mail server, as typed errors the screens can tell apart. */

/** The server answered with an error status. `code` is the server's own error code (see web/js/login.js MESSAGES). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | undefined;
  /** Parsed JSON error body, or null. SOGo can answer with structured details. */
  readonly body: unknown;

  constructor(status: number, code: string, message: string, requestId?: string, body: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.body = body;
  }
}

/** Nothing answered: no connection, the server is down or the address is wrong. */
export class NetworkError extends Error {
  constructor(message = 'The server could not be reached. Check your connection.') {
    super(message);
    this.name = 'NetworkError';
  }
}

/** The request took too long and was cancelled. */
export class TimeoutError extends Error {
  constructor(message = 'The server took too long to answer. Try again.') {
    super(message);
    this.name = 'TimeoutError';
  }
}

/** The server no longer accepts the session. The app returns to sign-in. */
export class SessionEndedError extends Error {
  constructor(message = 'Your session has ended. Sign in again.') {
    super(message);
    this.name = 'SessionEndedError';
  }
}

export function isOfflineError(error: unknown): boolean {
  return error instanceof NetworkError || error instanceof TimeoutError;
}

/** A message that is fit to show to a person, for any error. */
export function describeError(error: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (
    error instanceof ApiError ||
    error instanceof NetworkError ||
    error instanceof TimeoutError ||
    error instanceof SessionEndedError
  ) {
    return error.message;
  }
  return fallback;
}
