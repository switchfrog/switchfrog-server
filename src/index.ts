// ABOUTME: Provides the framework-neutral Switchfrog Server SDK.
// ABOUTME: Maps Server API responses into typed outcomes without changing their evidence.

import { isNativeSessionId } from "./session-id.js";
import type {
  Assessment,
  AssessmentResult,
  AssessmentResultIdentity,
  IdentifyRequest,
  IdentifyResponse,
  SessionLookupResult,
} from "./contracts.js";

export type {
  Assessment,
  AssessmentResult,
  AssessmentResultIdentity,
  AssessmentScore,
  IdentifyRequest,
  IdentifyResponse,
  SessionLookupResult,
} from "./contracts.js";

const defaultApiUrl = "https://api.switchfrog.com";
const defaultTimeoutMs = 5_000;
const secretKeyPrefix = "sf_sk_";
const cacheOptions: Pick<RequestInit, "cache"> = supportsNoStore() ? { cache: "no-store" } : {};

type IdentityValue = string | number;

/** A Web Request, a request with a Headers-compatible getter, or the token itself. */
export type RequestOrToken = string | null | undefined | { headers: Pick<Headers, "get"> };

export type SwitchfrogOptions = Readonly<{
  secretKey: string;
  apiUrl?: string;
  timeoutMs?: number;
}>;

export type RequestOptions = Readonly<{ signal?: AbortSignal }>;

export type GetAssessmentOptions = RequestOptions &
  Readonly<{
    /** Optional server-chosen audit label, such as "checkout". */
    action?: string;
  }>;

export type VerifyIdentityOptions = RequestOptions & IdentifyRequest;

export type UnavailableError =
  | "aborted"
  | "bad_request"
  | "config_unavailable"
  | "forbidden"
  | "invalid_response"
  | "network_error"
  | "rate_limited"
  | "service_unavailable"
  | "site_inactive"
  | "timeout"
  | "unauthorized";

export type Unavailable = Readonly<{
  status: "unavailable";
  error: UnavailableError;
  retryAfterMs?: number;
}>;

/** No usable live Session evidence is available for the submitted token. */
type Missing = Readonly<{
  status: "missing";
  /**
   * Before the protected action takes effect, call the browser's
   * `getSessionToken({ forceRefresh: true })` once and repeat the check with any confirmed token.
   */
  retryWithNewToken?: true;
}>;
type Invalid = Readonly<{ status: "invalid" }>;
type NotFound = Readonly<{ status: "not_found" }>;

type Reading<State extends Assessment["state"]> = AssessmentResult &
  Readonly<{
    status: State;
    assessment: Extract<Assessment, { state: State }>;
  }>;

export type GetAssessmentResult =
  | Reading<"ready">
  | Reading<"pending">
  | Reading<"denied">
  | Missing
  | Invalid
  | Unavailable;

export type VerifyIdentityResult = IdentifyResponse | Missing | Invalid | Unavailable;

export type GetSessionResult =
  | (SessionLookupResult & Readonly<{ status: "found" }>)
  | NotFound
  | Unavailable;

type ApiResponse = Readonly<{ httpStatus: number; body: unknown }>;
type ApiRequest = RequestOptions &
  Readonly<{
    token?: string;
    action?: string;
    identity?: IdentifyRequest;
  }>;

function supportsNoStore(): boolean {
  try {
    return new Request("http://127.0.0.1/", { cache: "no-store" }).cache === "no-store";
  } catch {
    return false;
  }
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isOptionalTimestamp(value: unknown): value is number | null {
  return value === null || isTimestamp(value);
}

function isScoreReading(value: unknown): value is Assessment["scores"]["human"]["latest"] {
  return (
    isObject(value) &&
    typeof value.value === "number" &&
    value.value >= 0 &&
    value.value <= 1 &&
    isOptionalTimestamp(value.at)
  );
}

function isAssessment(value: unknown): value is Assessment {
  if (!isObject(value) || !isObject(value.scores)) return false;
  const { state, scores } = value;
  if (state !== "ready" && state !== "pending" && state !== "denied") return false;
  return [scores.human, scores.automation, scores.agent].every((score) => {
    if (!isObject(score) || !isScoreReading(score.latest) || !isScoreReading(score.peak))
      return false;
    const { latest, peak } = score;
    if (state === "ready") return latest.at !== null;
    if (latest.at !== null || latest.value !== 0) return false;
    return state === "pending" || (peak.at === null && peak.value === 0);
  });
}

function isIdentityId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value === value.trim();
}

function isResultIdentity(value: unknown): value is AssessmentResultIdentity | null {
  return (
    value === null ||
    (isObject(value) &&
      isIdentityId(value.userId) &&
      (value.accountId === null || isIdentityId(value.accountId)) &&
      typeof value.verified === "boolean" &&
      typeof value.signedIn === "boolean" &&
      typeof value.mismatch === "boolean")
  );
}

function isAssessmentResult(value: unknown): value is AssessmentResult {
  return (
    isObject(value) &&
    isNativeSessionId(value.sessionId) &&
    isAssessment(value.assessment) &&
    isTimestamp(value.startedAt) &&
    isOptionalTimestamp(value.lastActivityAt) &&
    isResultIdentity(value.identity)
  );
}

function isVerifyIdentityResult(
  value: unknown,
): value is Extract<VerifyIdentityResult, { sessionId: string }> {
  return (
    isObject(value) &&
    isNativeSessionId(value.sessionId) &&
    (value.status === "verified" || value.status === "mismatch")
  );
}

function isIdentityValue(value: unknown): value is IdentityValue {
  return (
    (typeof value === "string" && value.length > 0) ||
    (typeof value === "number" && Number.isSafeInteger(value))
  );
}

function unavailable(error: UnavailableError): Unavailable {
  return { status: "unavailable", error };
}

// A request supplies only the token. Identity, action and cancellation are server choices.
function readSessionToken(input: RequestOrToken): string | Missing | Invalid | Unavailable {
  let token: string | null | undefined;
  try {
    token =
      typeof input === "object" && input !== null
        ? input.headers.get("Switchfrog-Session-Token")
        : input;
  } catch {
    return unavailable("bad_request");
  }
  if (token === undefined || token === null || token === "") return { status: "missing" };
  // Reject ambiguous headers before fetch can normalize them.
  if (
    typeof token !== "string" ||
    token !== token.trim() ||
    /[^\x09\x20-\x2B\x2D-\x7E\x80-\xFF]/.test(token)
  )
    return { status: "invalid" };
  return token;
}

function apiError(response: ApiResponse, operation: "token"): Missing | Invalid | Unavailable;
function apiError(response: ApiResponse, operation: "lookup"): NotFound | Unavailable;
function apiError(
  { httpStatus, body }: ApiResponse,
  operation: "token" | "lookup",
): Missing | Invalid | NotFound | Unavailable {
  const error = isObject(body) ? body.error : undefined;
  if (httpStatus >= 500 && httpStatus < 600)
    return unavailable(error === "config_unavailable" ? error : "service_unavailable");
  if (httpStatus === 404 && error === "session_not_found")
    return operation === "lookup" ? { status: "not_found" } : { status: "missing" };
  if (httpStatus === 409 && error === "session_reinit_required" && operation === "token")
    return { status: "missing", retryWithNewToken: true };
  if (
    httpStatus === 410 &&
    operation === "token" &&
    error === "session_ended" &&
    isObject(body) &&
    Object.hasOwn(body, "error") &&
    Object.keys(body).length === 1
  )
    return { status: "missing" };
  if (httpStatus === 401 && error === "unauthorized") {
    if (operation === "token" && isObject(body) && body.code === "invalid_session_token")
      return { status: "invalid" };
    return unavailable(error);
  }
  if (httpStatus === 403 && (error === "forbidden" || error === "site_inactive"))
    return unavailable(error);
  if (httpStatus === 400 && error === "bad_request") return unavailable(error);
  return unavailable("invalid_response");
}

export class Switchfrog {
  readonly #authorization: string;
  readonly #apiUrl: string;
  readonly #timeoutMs: number;

  constructor({
    secretKey,
    apiUrl = defaultApiUrl,
    timeoutMs = defaultTimeoutMs,
  }: SwitchfrogOptions) {
    if (
      typeof secretKey !== "string" ||
      !secretKey.startsWith(secretKeyPrefix) ||
      secretKey.length === secretKeyPrefix.length ||
      /[^\x21-\x2B\x2D-\x7E]/.test(secretKey)
    )
      throw new TypeError("Switchfrog secretKey must be a valid Site secret key.");
    const base = typeof apiUrl === "string" ? apiUrl.trim() : "";
    let url: URL | undefined;
    if (/^https?:\/\/[^/@]+(?:\/|$)/i.test(base) && !/[?#\\\s\u0000-\u001f\u007f]/u.test(base)) {
      try {
        url = new URL(base);
      } catch {
        // Report the option name without exposing the supplied URL.
      }
    }
    if (
      !url ||
      (url.protocol === "http:" &&
        url.hostname !== "localhost" &&
        url.hostname !== "[::1]" &&
        !/^127(?:\.\d+){3}$/.test(url.hostname))
    )
      throw new TypeError(
        "Switchfrog apiUrl must be an HTTPS base URL or HTTP on loopback, without credentials, query or fragment.",
      );
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647)
      throw new TypeError("Switchfrog timeoutMs must be a positive number at most 2147483647.");
    this.#authorization = `Bearer ${secretKey}`;
    this.#apiUrl = url.href.replace(/\/+$/, "");
    this.#timeoutMs = timeoutMs;
  }

  /** Read live evidence. Apply your own score policy only when status is "ready". */
  async getAssessment(
    requestOrToken: RequestOrToken,
    options: GetAssessmentOptions = {},
  ): Promise<GetAssessmentResult> {
    const token = readSessionToken(requestOrToken);
    if (typeof token !== "string") return token;
    const { action, signal } = options ?? {};
    if (action !== undefined && (typeof action !== "string" || !/^[a-z0-9_-]{1,64}$/.test(action)))
      return unavailable("bad_request");
    const response = await this.#request("/v2/assessment", { token, action, signal });
    if ("status" in response) return response;
    const { body } = response;
    if (response.httpStatus !== 200 || !isAssessmentResult(body))
      return apiError(response, "token");

    const { assessment } = body;
    if (assessment.state === "pending") return { ...body, status: "pending", assessment };
    if (assessment.state === "denied") return { ...body, status: "denied", assessment };
    return { ...body, status: "ready", assessment };
  }

  /** Confirm a signed-in user and workspace. Binds an anonymous Session or records a mismatch for a conflicting identity. */
  async verifyIdentity(
    requestOrToken: RequestOrToken,
    options: VerifyIdentityOptions,
  ): Promise<VerifyIdentityResult> {
    const token = readSessionToken(requestOrToken);
    if (typeof token !== "string") return token;
    const { userId: user, accountId: account, signal } = options ?? {};
    const userId = typeof user === "string" ? user.trim() : user;
    const accountId = typeof account === "string" ? account.trim() : account;
    if (!isIdentityValue(userId) || (accountId != null && !isIdentityValue(accountId)))
      return unavailable("bad_request");
    const response = await this.#request("/v2/identify", {
      token,
      identity: { userId, accountId },
      signal,
    });
    if ("status" in response) return response;
    if (response.httpStatus === 200 && isVerifyIdentityResult(response.body)) return response.body;
    return apiError(response, "token");
  }

  /** Look up a live or retained Session by the ID previously saved on your server. */
  async getSession(sessionId: string, options: RequestOptions = {}): Promise<GetSessionResult> {
    if (!isNativeSessionId(sessionId)) return unavailable("bad_request");
    const { signal } = options ?? {};
    const response = await this.#request(`/v2/sessions/${sessionId}`, { signal });
    if ("status" in response) return response;
    const { body } = response;
    if (
      response.httpStatus === 200 &&
      isAssessmentResult(body) &&
      body.sessionId === sessionId &&
      "endedAt" in body &&
      isOptionalTimestamp(body.endedAt)
    )
      return { ...body, endedAt: body.endedAt, status: "found" };
    return apiError(response, "lookup");
  }

  async #request(path: string, options: ApiRequest): Promise<ApiResponse | Unavailable> {
    const { token, action, identity, signal: callerSignal } = options;
    const headers: Record<string, string> = { Authorization: this.#authorization };
    if (token !== undefined) headers["Switchfrog-Session-Token"] = token;
    if (action !== undefined) headers["Switchfrog-Action-Name"] = action;
    if (identity) headers["Content-Type"] = "application/json";
    const timeout = new AbortController();
    let signal: AbortSignal;
    try {
      signal = callerSignal ? AbortSignal.any([callerSignal, timeout.signal]) : timeout.signal;
    } catch {
      return unavailable("bad_request");
    }

    const timeoutReason = Symbol("timeout");
    const aborted = () => unavailable(signal.reason === timeoutReason ? "timeout" : "aborted");
    if (signal.aborted) return aborted();
    const timer = setTimeout(() => timeout.abort(timeoutReason), this.#timeoutMs);
    let response: Response | undefined;
    try {
      response = await fetch(this.#apiUrl + path, {
        method: identity ? "POST" : "GET",
        headers,
        body: identity ? JSON.stringify(identity) : undefined,
        signal,
        redirect: "manual",
        ...cacheOptions,
      });
      if (signal.aborted) return aborted();
      if (response.status >= 300 && response.status < 400) return unavailable("invalid_response");
      if (response.status === 429) {
        const header = response.headers.get("Retry-After");
        const retryAfterMs = header && /^[0-9]+$/.test(header) ? Number(header) * 1_000 : NaN;
        return {
          status: "unavailable",
          error: "rate_limited",
          ...(Number.isSafeInteger(retryAfterMs) ? { retryAfterMs } : {}),
        };
      }
      const text = await response.text();
      if (signal.aborted) return aborted();
      try {
        const body: unknown = JSON.parse(text);
        // Older services may attach private metadata. Preserve unrelated additive fields.
        if (isObject(body)) {
          Reflect.deleteProperty(body, "_operatorSignals");
          Reflect.deleteProperty(body, "operatorSignals");
        }
        return { httpStatus: response.status, body };
      } catch {
        // Gateways can send HTML or an empty body when the service is down.
        return { httpStatus: response.status, body: undefined };
      }
    } catch {
      return signal.aborted ? aborted() : unavailable("network_error");
    } finally {
      clearTimeout(timer);
      if (response && !response.bodyUsed) void response.body?.cancel().catch(() => {});
    }
  }
}
