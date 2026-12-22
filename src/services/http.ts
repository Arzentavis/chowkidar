import { logLine } from "../log-text.ts";

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export type Fetch = typeof fetch;
export type Sleep = (ms: number) => Promise<void>;

export const sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

interface JsonClientOptions {
  baseUrl: string;
  headers: Record<string, string>;
  fetch?: Fetch;
  sleep?: Sleep;
}

const READ_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 30_000;

function isTemporary(error: unknown): boolean {
  return !(error instanceof HttpError) || error.status === 429 || error.status >= 500;
}

/** A small JSON client. Reads are retried after temporary failures; writes are sent once. */
export class JsonClient {
  private readonly options: JsonClientOptions;

  constructor(options: JsonClientOptions) {
    this.options = options;
  }

  async get<T>(path: string, query: Record<string, string> = {}): Promise<T> {
    const search = new URLSearchParams(query).toString();
    const target = search === "" ? path : `${path}?${search}`;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.send<T>("GET", target);
      } catch (error) {
        if (attempt >= READ_ATTEMPTS || !isTemporary(error)) throw error;
        await (this.options.sleep ?? sleep)(1000 * 2 ** attempt);
      }
    }
  }

  async send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const request = this.options.fetch ?? fetch;
    const response = await request(`${this.options.baseUrl}${path}`, {
      method,
      headers: { accept: "application/json", ...this.options.headers },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    if (!response.ok) {
      // Request headers are never included, so a token cannot reach a log or a report.
      throw new HttpError(response.status, `${method} ${path.split("?")[0]} returned ${response.status}: ${logLine(text).slice(0, 300)}`);
    }
    return (text === "" ? undefined : JSON.parse(text)) as T;
  }
}
