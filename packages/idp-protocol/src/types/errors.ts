/**
 * Base error class for the IDP protocol
 */
export interface HttpError {
  getStatus(): number;
}

export class IdpError extends Error implements HttpError {
  constructor(
    message: string,
    public code: string,
    public statusCode: number = 400
  ) {
    super(message);
    this.name = 'IdpError';
  }

  getStatus(): number {
    return this.statusCode;
  }
}

/**
 * Authentication error
 */
export class AuthenticationError extends IdpError {
  constructor(message: string = 'Authentication failed') {
    super(message, 'AUTHENTICATION_ERROR', 401);
  }
}

/**
 * Authorization error
 */
export class AuthorizationError extends IdpError {
  constructor(message: string = 'Insufficient permissions', code: string = 'AUTHORIZATION_ERROR') {
    super(message, code, 403);
  }
}

/**
 * Error code returned when a view-only session attempts a state-changing
 * HTTP method.
 */
export const ACTION_NOT_ALLOWED_IN_VIEW_ONLY_MODE = 'ACTION_NOT_ALLOWED_IN_VIEW_ONLY_MODE';

/**
 * View-only session attempted a mutating request.
 */
export class ViewOnlyModeError extends AuthorizationError {
  constructor(message: string = 'Action not allowed in view-only mode') {
    super(message, ACTION_NOT_ALLOWED_IN_VIEW_ONLY_MODE);
    this.name = 'ViewOnlyModeError';
  }
}

/**
 * Token expired error
 */
export class TokenExpiredError extends IdpError {
  constructor(message: string = 'Token has expired') {
    super(message, 'TOKEN_EXPIRED', 401);
  }
}

/**
 * Invalid token error
 */
export class InvalidTokenError extends IdpError {
  constructor(message: string = 'Invalid token') {
    super(message, 'INVALID_TOKEN', 401);
  }
}

/**
 * The identity service could not answer, so the token was not judged either way
 */
export class IdpUnavailableError extends IdpError {
  constructor(message: string = 'Identity service is unavailable') {
    super(message, 'IDP_UNAVAILABLE', 503);
    this.name = 'IdpUnavailableError';
  }
}

/**
 * Raised when an IDP provider does not implement an optional operation
 * (e.g. the Null provider is asked to invite a user). Maps to HTTP 501.
 */
export class IdpOperationNotSupportedError extends IdpError {
  constructor(operation: string) {
    super(`IDP operation not supported: ${operation}`, 'OPERATION_NOT_SUPPORTED', 501);
    this.name = 'IdpOperationNotSupportedError';
  }
}
