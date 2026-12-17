import type { ApiError } from "@dcd/contracts";
import type { z } from "zod";

/** An answer that is not what was asked for. Its message is shown to people. */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly extra: Omit<ApiError, "error">;

  constructor(statusCode: number, message: string, extra: Omit<ApiError, "error"> = {}) {
    super(message);
    this.statusCode = statusCode;
    this.extra = extra;
  }
}

/** Reads what a client sent, or answers 400 with every part that is wrong. */
export function readInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const { data, error } = schema.safeParse(input);
  if (!error) return data;
  const problems = error.issues.map(({ path, message }) => (path.length > 0 ? `${path.join(".")}: ${message}` : message));
  throw new HttpError(400, problems.join(". "));
}
