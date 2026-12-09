import type { z } from "zod";
import { ApiError, errorFromResponse } from "./errors";

export const DEFAULT_TIMEOUT_MS = 10_000;

export type RequestOptions<Schema extends z.ZodType> = {
  /** `undefined` values are left out. */
  readonly query?: Readonly<Record<string, string | number | undefined>>;
  /** The response shape. It must not transform values: the body is returned as received. */
  readonly schema: Schema;
  /** Cancels the request. The abort is rethrown as it is, because it is not a failure. */
  readonly signal?: AbortSignal | undefined;
};

/** A GET. Writes arrive with the first mutation. */
export type Fetcher = <Schema extends z.ZodType>(
  path: string,
  options: RequestOptions<Schema>,
) => Promise<z.output<Schema>>;

export type FetcherConfig = {
  /** Everything before the path, such as `/api/v1`. */
  readonly baseUrl: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly credentials?: RequestCredentials;
  /** Defaults to true outside production. */
  readonly validate?: boolean;
  readonly timeoutMs?: number;
};

function queryString(query: RequestOptions<z.ZodType>["query"]): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value !== undefined) params.set(name, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function makeFetcher(config: FetcherConfig): Fetcher {
  const validate = config.validate ?? process.env.NODE_ENV !== "production";
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return async <Schema extends z.ZodType>(path: string, options: RequestOptions<Schema>) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    // The id this request was sent with, for failures where the API never answered.
    const sentId = config.headers?.["x-correlation-id"] ?? null;

    let response: Response | undefined;
    let body: string;
    try {
      response = await fetch(`${config.baseUrl}${path}${queryString(options.query)}`, {
        method: "GET",
        headers: { accept: "application/json, application/problem+json", ...config.headers },
        // Stale reconciliation data is worse than a slower page (FRONTEND_ARCHITECTURE.md 4.3).
        cache: "no-store",
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
        ...(config.credentials && { credentials: config.credentials }),
      });
      // Inside the try: the connection can drop or time out while the body is still arriving.
      body = await response.text();
    } catch (cause) {
      if (options.signal?.aborted) throw cause;
      throw new ApiError({
        kind: timeout.aborted ? "timeout" : "network",
        message: timeout.aborted
          ? "The API took too long to answer."
          : "The API could not be reached.",
        status: response?.status ?? null,
        correlationId: response?.headers.get("x-correlation-id") ?? sentId,
        cause,
      });
    }

    const correlationId = response.headers.get("x-correlation-id") ?? sentId;
    if (!response.ok) throw errorFromResponse(response.status, body, correlationId);

    const invalid = (message: string, cause: unknown) =>
      new ApiError({
        kind: "invalid_response",
        message,
        status: response.status,
        correlationId,
        cause,
      });

    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch (cause) {
      throw invalid(`The response to ${path} is not JSON.`, cause);
    }

    if (validate) {
      const result = options.schema.safeParse(json);
      if (!result.success) {
        const where = result.error.issues[0]?.path.join(".") || "the body";
        throw invalid(`The response to ${path} breaks the contract at ${where}.`, result.error);
      }
    }

    // `json`, not the parsed copy, so development and production hand the UI the same data.
    return json as z.output<Schema>;
  };
}
