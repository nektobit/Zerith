export class FrameworkError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = "FrameworkError";
    this.code = code;
    this.details = details;
  }
}

export class PermissionDeniedError extends FrameworkError {
  constructor(message = "Permission denied", details?: unknown) {
    super("permission_denied", message, details);
    this.name = "PermissionDeniedError";
  }
}

export class ValidationFailedError extends FrameworkError {
  constructor(message = "Validation failed", details?: unknown) {
    super("validation_failed", message, details);
    this.name = "ValidationFailedError";
  }
}

export class ConflictError extends FrameworkError {
  constructor(message = "Conflict", details?: unknown) {
    super("conflict", message, details);
    this.name = "ConflictError";
  }
}

export class NotFoundError extends FrameworkError {
  constructor(message = "Not found", details?: unknown) {
    super("not_found", message, details);
    this.name = "NotFoundError";
  }
}

export function toErrorShape(error: unknown): {
  code: string;
  message: string;
  details?: unknown;
} {
  if (error instanceof FrameworkError) {
    return {
      code: error.code,
      message: error.message,
      details: error.details,
    };
  }

  if (error instanceof Error) {
    return {
      code: "internal_error",
      message: error.message,
    };
  }

  return {
    code: "internal_error",
    message: "Unknown error",
  };
}
