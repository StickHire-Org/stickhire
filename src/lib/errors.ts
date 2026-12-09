/** Errors with messages that are safe to show to the signed-in user. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly kind: "forbidden" | "not_found" | "invalid",
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const forbidden = (message = "You do not have permission to do that.") => new AppError(message, "forbidden");
export const notFound = (message = "Not found.") => new AppError(message, "not_found");
export const invalid = (message: string) => new AppError(message, "invalid");
