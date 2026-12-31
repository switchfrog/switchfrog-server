// ABOUTME: Verifies the Server SDK's request boundary and typed outcomes.
// ABOUTME: Exercises HTTP and transport conditions with the web platform's request primitives.
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import cases from "./fixtures/http.json" with { type: "json" };
import { Switchfrog, type GetAssessmentResult, type VerifyIdentityResult } from "../src/index";

const secretKey = "sf_sk_example";
const apiUrl = "http://127.0.0.1:8787";
const token = "opaque-session-token";
const sessionId = "s_01h455vb4pex5vsknk084sn02q";
const score = { latest: { value: 0.55, at: 1_200 }, peak: { value: 0.88, at: 1_300 } };
const assessment = {
  sessionId,
  assessment: {
    state: "ready",
    scores: { human: { ...score, sampleCount: 5 }, automation: score, agent: score },
  },
  startedAt: 1_000,
  lastActivityAt: 1_100,
  identity: {
    userId: "U",
    accountId: "A",
    verified: true,
    signedIn: true,
    mismatch: false,
    displayName: "Example",
  },
  extra: { retained: true },
};

const fetchMock = vi.fn<typeof fetch>();
const sf = new Switchfrog({ secretKey, apiUrl });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function reply(status: number, body: unknown): void {
  fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
}

function sentRequest(): Request {
  const [url, init] = fetchMock.mock.calls[0]!;
  const request = new Request(url, init);
  expect(request.redirect).toBe("manual");
  expect(request.cache).toBe("no-store");
  return request;
}

function waitForAbort(_url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

it.each(cases)("$method — $name", async ({ method, status, body, expected }) => {
  reply(status, body);
  if (method === "getAssessment") {
    const result = await sf.getAssessment("example-token", { action: "checkout" });
    expect(result).toMatchObject(expected);
  } else if (method === "verifyIdentity") {
    const result = await sf.verifyIdentity("example-token", {
      userId: "user_123",
      accountId: "workspace_456",
    });
    expect(result).toMatchObject(expected);
  } else {
    expect(method).toBe("getSession");
    expect(await sf.getSession(sessionId)).toMatchObject(expected);
  }
  expect(fetchMock).toHaveBeenCalledOnce();
});

describe("incoming requests", () => {
  it("uses only the Session header and leaves the application request readable", async () => {
    const request = new Request("https://shop.example/checkout?private=1", {
      method: "POST",
      headers: {
        authorization: "Bearer app-auth",
        cookie: "app=cookie",
        "switchfrog-session-token": token,
        "Switchfrog-Action-Name": "untrusted",
      },
      body: "private application data",
    });
    reply(200, assessment);
    expect((await sf.getAssessment(request, { action: "checkout" })).status).toBe("ready");
    const sent = sentRequest();
    expect(sent.url).toBe(apiUrl + "/v2/assessment");
    expect(Object.fromEntries(sent.headers)).toEqual({
      authorization: "Bearer " + secretKey,
      "switchfrog-action-name": "checkout",
      "switchfrog-session-token": token,
    });
    expect(sent.body).toBeNull();

    reply(200, { status: "verified", sessionId });
    expect((await sf.verifyIdentity(request, { userId: 42 })).status).toBe("verified");
    const identity = new Request(...fetchMock.mock.calls[1]!);
    expect(identity.headers.get("Switchfrog-Session-Token")).toBe(token);
    expect(identity.headers.get("Switchfrog-Action-Name")).toBeNull();
    expect(await identity.json()).toEqual({ userId: 42 });
    expect(await request.text()).toBe("private application data");
  });

  it("rejects absent or repeated credentials locally", async () => {
    const request = new Request("https://shop.example");
    expect(await sf.getAssessment(request)).toEqual({ status: "missing" });
    expect(await sf.verifyIdentity(request, { userId: "A" })).toEqual({ status: "missing" });
    request.headers.append("Switchfrog-Session-Token", token);
    request.headers.append("Switchfrog-Session-Token", "another");
    expect(await sf.getAssessment(request)).toEqual({ status: "invalid" });
    expect(await sf.verifyIdentity(request, { userId: "A" })).toEqual({ status: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a framework request with a header getter and rejects broken adapters locally", async () => {
    const get = vi.fn(() => token);
    reply(200, assessment);
    expect((await sf.getAssessment({ headers: { get } })).status).toBe("ready");
    expect(get).toHaveBeenCalledExactlyOnceWith("Switchfrog-Session-Token");
    get.mockImplementation(() => {
      throw new Error("bad request");
    });
    expect(await sf.getAssessment({ headers: { get } })).toEqual({
      status: "unavailable",
      error: "bad_request",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("cancels only when the server opts in with a signal", async () => {
    const controller = new AbortController();
    const request = new Request("https://shop.example", {
      signal: controller.signal,
      headers: { "Switchfrog-Session-Token": token },
    });
    fetchMock.mockImplementation(waitForAbort);
    const check = sf.getAssessment(request, { signal: request.signal });
    controller.abort();
    expect(await check).toEqual({ status: "unavailable", error: "aborted" });
    expect(await sf.verifyIdentity(request, { userId: "A", signal: request.signal })).toEqual({
      status: "unavailable",
      error: "aborted",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    reply(200, { status: "verified", sessionId });
    expect((await sf.verifyIdentity(request, { userId: "A" })).status).toBe("verified");
  });
});

describe("getAssessment", () => {
  it("returns ready with unchanged required and additive fields", async () => {
    reply(200, assessment);
    const result = await sf.getAssessment(token, { action: "checkout" });
    if (result.status !== "ready") throw new Error("Missing assessment result");
    // @ts-expect-error The public type exposes only documented identity fields.
    expect(result.identity?.mismach).toBeUndefined();
    // @ts-expect-error Additive score fields require an explicit application type guard.
    expect(result.assessment.scores.human.sampleCount).toBe(5);
    expect(result).toEqual({
      ...assessment,
      status: "ready",
    });
    const request = sentRequest();
    expect(request.url).toBe(`${apiUrl}/v2/assessment`);
    expect(request.method).toBe("GET");
    expect(request.body).toBeNull();
    expect([...request.headers.entries()]).toEqual([
      ["authorization", `Bearer ${secretKey}`],
      ["switchfrog-action-name", "checkout"],
      ["switchfrog-session-token", token],
    ]);
  });

  it("reports pending and denied without treating placeholder scores as ready", async () => {
    const emptyScore = { latest: { value: 0, at: null }, peak: { value: 0, at: null } };
    const emptyScores = { human: emptyScore, automation: emptyScore, agent: emptyScore };
    for (const stored of [
      { state: "pending", scores: emptyScores },
      { state: "denied", scores: emptyScores },
    ]) {
      reply(200, { ...assessment, assessment: stored });
      expect(await sf.getAssessment(token)).toEqual({
        ...assessment,
        assessment: stored,
        status: stored.state,
      });
    }
  });

  it("rejects the browser-only assessment state on both read methods", async () => {
    const body = { ...assessment, assessment: { ...assessment.assessment, state: "unavailable" } };
    const expected = { status: "unavailable", error: "invalid_response" };
    reply(200, body);
    expect(await sf.getAssessment(token)).toEqual(expected);
    reply(200, { ...body, endedAt: null });
    expect(await sf.getSession(sessionId)).toEqual(expected);
  });

  it.each(["INVALID", "", "a".repeat(65), "checkout\n", "check out", 1])(
    "checks the action before sending it (%j)",
    async (action) => {
      expect(await sf.getAssessment(token, { action: action as string })).toEqual({
        status: "unavailable",
        error: "bad_request",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

it.each([null, 1_100])(
  "preserves lastActivityAt (%s) on a ready assessment",
  async (lastActivityAt) => {
    const body = { ...assessment, lastActivityAt };
    reply(200, body);
    const result = await sf.getAssessment(token, { action: "checkout" });
    expect(result).toEqual({ ...body, status: "ready" });
    expect(fetchMock).toHaveBeenCalledOnce();
    if (result.status !== "ready") throw new Error("Expected a ready reading");
    expectTypeOf(result.assessment.scores.human.latest.at).toEqualTypeOf<number>();
    expectTypeOf(result.lastActivityAt).toEqualTypeOf<number | null>();
  },
);

describe("mixed-version responses", () => {
  const hints = { indexVersion: 1, matches: [{ id: "fixture" }] };

  it.each(["ready", "pending", "denied"])(
    "omits private fields on both %s reads and retains unrelated additions",
    async (state) => {
      const reading = { latest: { value: 0, at: null }, peak: { value: 0, at: null } };
      const stored =
        state === "ready"
          ? assessment.assessment
          : {
              state,
              scores: { human: reading, automation: reading, agent: reading },
            };
      const body = { ...assessment, assessment: stored };
      for (const fields of [
        { _operatorSignals: hints },
        { operatorSignals: hints },
        { _operatorSignals: null, operatorSignals: hints },
        { _operatorSignals: { ...hints, indexVersion: 2 } },
      ]) {
        reply(200, { ...body, ...fields });
        const result = await sf.getAssessment(token);
        expect(result).toStrictEqual({ ...body, status: state });
        reply(200, { ...body, ...fields, endedAt: null });
        const lookup = await sf.getSession(sessionId);
        expect(lookup).toStrictEqual({ ...body, endedAt: null, status: "found" });
        if (!("sessionId" in result) || lookup.status !== "found") throw Error("Missing session");
        expectTypeOf<keyof typeof result>().toEqualTypeOf<
          "status" | "sessionId" | "assessment" | "startedAt" | "lastActivityAt" | "identity"
        >();
        expectTypeOf<keyof typeof lookup>().toEqualTypeOf<keyof typeof result | "endedAt">();
      }
    },
  );

  it("omits private fields on identity results", async () => {
    const body = { status: "verified", sessionId, extra: true };
    reply(200, { ...body, _operatorSignals: hints, operatorSignals: hints });
    expect(await sf.verifyIdentity(token, { userId: "U" })).toStrictEqual(body);
  });
});

describe("verifyIdentity", () => {
  it("requires exact numbers and accepts larger IDs as strings", async () => {
    for (const id of [Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, 1.5]) {
      const bad = { status: "unavailable", error: "bad_request" };
      expect(await sf.verifyIdentity(token, { userId: id })).toEqual(bad);
      expect(await sf.verifyIdentity(token, { userId: "user", accountId: id })).toEqual(bad);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    reply(200, { status: "verified", sessionId });
    const userId = "9007199254740993";
    await sf.verifyIdentity(token, { userId });
    expect(await sentRequest().json()).toEqual({ userId });
  });

  it("sends trimmed IDs and maps the API's identity validation error", async () => {
    reply(400, { error: "bad_request" });
    const userId = "é".repeat(4_096);
    expect(await sf.verifyIdentity(token, { userId: " " + userId, accountId: " org " })).toEqual({
      status: "unavailable",
      error: "bad_request",
    });
    expect(await sentRequest().json()).toEqual({ userId, accountId: "org" });
  });

  it.each(["", "  "])("rejects a blank user or workspace before sending", async (id) => {
    const bad = { status: "unavailable", error: "bad_request" };
    expect(await sf.verifyIdentity(token, { userId: id })).toEqual(bad);
    expect(await sf.verifyIdentity(token, { userId: "user", accountId: id })).toEqual(bad);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an account-only verification before making a request", async () => {
    // @ts-expect-error The untyped JavaScript caller can still pass a null user.
    expect(await sf.verifyIdentity(token, { userId: null, accountId: "A" })).toEqual({
      status: "unavailable",
      error: "bad_request",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(["verified", "mismatch"] as const)(
    "returns %s with checked Session ID",
    async (status) => {
      const result = { status, sessionId, extra: true };
      reply(200, result);
      expect(await sf.verifyIdentity(token, { userId: "U", accountId: null })).toEqual(result);
      const request = sentRequest();
      expect(request.url).toBe(`${apiUrl}/v2/identify`);
      expect(request.method).toBe("POST");
      expect([...request.headers.entries()]).toEqual([
        ["authorization", `Bearer ${secretKey}`],
        ["content-type", "application/json"],
        ["switchfrog-session-token", token],
      ]);
      expect(await request.json()).toEqual({ userId: "U", accountId: null });
    },
  );

  it("preserves numeric IDs and omitted account IDs", async () => {
    const custom = new Switchfrog({ secretKey, apiUrl: `${apiUrl}/api/` });
    const inputs = [{ userId: 42 }, { userId: 42, accountId: "A" }];
    for (const input of inputs) {
      reply(200, { status: "verified", sessionId });
      await custom.verifyIdentity(token, input);
    }
    const requests = fetchMock.mock.calls.map(([url, init]) => new Request(url, init));
    expect(requests.map((request) => request.url)).toEqual([
      `${apiUrl}/api/v2/identify`,
      `${apiUrl}/api/v2/identify`,
    ]);
    expect(await Promise.all(requests.map((request) => request.json()))).toEqual(inputs);
  });

  it("requires a checked Session ID on success", async () => {
    reply(200, { status: "verified" });
    expect(await sf.verifyIdentity(token, { userId: "U" })).toEqual({
      status: "unavailable",
      error: "invalid_response",
    });
  });
});

describe("token operations", () => {
  it("exposes the optional retry hint on both missing results", () => {
    type AssessmentMissing = Extract<GetAssessmentResult, { status: "missing" }>;
    type IdentityMissing = Extract<VerifyIdentityResult, { status: "missing" }>;
    expectTypeOf<AssessmentMissing["retryWithNewToken"]>().toEqualTypeOf<true | undefined>();
    expectTypeOf<IdentityMissing["retryWithNewToken"]>().toEqualTypeOf<true | undefined>();
  });

  it.each([undefined, null, ""])("returns missing for %s without fetching", async (missing) => {
    expect(await sf.getAssessment(missing)).toEqual({ status: "missing" });
    expect(await sf.verifyIdentity(missing, { userId: "U" })).toEqual({ status: "missing" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    " leading",
    "trailing ",
    "two,tokens",
    "new\nline",
    "trailing\r",
    "unicode🚀",
    "\u00a0",
  ])("rejects a token that cannot be sent unambiguously as a header (%j)", async (invalid) => {
    expect(await sf.getAssessment(invalid)).toEqual({ status: "invalid" });
    expect(await sf.verifyIdentity(invalid, { userId: "U" })).toEqual({ status: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, { error: "unauthorized", code: "invalid_session_token" }, { status: "invalid" }],
    [404, { error: "session_not_found" }, { status: "missing" }],
    [409, { error: "session_reinit_required" }, { status: "missing", retryWithNewToken: true }],
    [410, { error: "session_ended" }, { status: "missing" }],
  ] as const)("classifies the API's HTTP %s rejection", async (status, body, result) => {
    reply(status, body);
    expect(await sf.getAssessment(token)).toEqual(result);
    reply(status, body);
    expect(await sf.verifyIdentity(token, { userId: "U" })).toEqual(result);
  });

  it.each([
    [400, { error: "unauthorized", code: "invalid_session_token" }],
    [401, { error: "other", code: "invalid_session_token" }],
    [404, { error: "session_reinit_required" }],
    [409, { error: "session_ended" }],
    [410, { error: "session_not_found" }],
    [410, { error: "session_ended", end: { cause: "stopped" } }],
  ] as const)(
    "rejects an unexpected HTTP %s envelope on both token routes (%j)",
    async (status, body) => {
      const result = { status: "unavailable", error: "invalid_response" };
      reply(status, body);
      expect(await sf.getAssessment(token)).toEqual(result);
      reply(status, body);
      expect(await sf.verifyIdentity(token, { userId: "U" })).toEqual(result);
    },
  );

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [403, "site_inactive"],
  ] as const)("maps Site credential failures to unavailable (%s %s)", async (status, error) => {
    reply(status, { error });
    expect(await sf.getAssessment(token)).toEqual({ status: "unavailable", error });
    reply(status, { error });
    expect(await sf.verifyIdentity(token, { userId: "U" })).toEqual({
      status: "unavailable",
      error,
    });
    reply(status, { error });
    expect(await sf.getSession(sessionId)).toEqual({ status: "unavailable", error });
  });
});

describe("getSession", () => {
  it("returns found with the Session fields and only sends the Site secret", async () => {
    const result = { ...assessment, endedAt: 1_400 };
    reply(200, result);
    expect(await sf.getSession(sessionId)).toEqual({ ...result, status: "found" });
    const request = sentRequest();
    expect(request.url).toBe(`${apiUrl}/v2/sessions/${sessionId}`);
    expect(request.method).toBe("GET");
    expect(request.body).toBeNull();
    expect([...request.headers.entries()]).toEqual([["authorization", `Bearer ${secretKey}`]]);
  });

  it("returns not_found only from the API's Session-not-found response", async () => {
    reply(404, { error: "session_not_found" });
    expect(await sf.getSession(sessionId)).toEqual({ status: "not_found" });
    for (const [status, error] of [
      [404, "other"],
      [409, "session_reinit_required"],
      [410, "session_ended"],
    ] as const) {
      reply(status, { error });
      expect(await sf.getSession(sessionId)).toEqual({
        status: "unavailable",
        error: "invalid_response",
      });
    }
  });

  it("rejects legacy and malformed Session IDs locally", async () => {
    for (const bad of ["sess_abcdefghijklmnopqrstuvwxyz", "s_01h455vb4pax5vsknk084sn02q", "."])
      expect(await sf.getSession(bad)).toEqual({ status: "unavailable", error: "bad_request" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("rejects a successful lookup for a different Session ID", async () => {
    reply(200, { ...assessment, endedAt: null });
    expect(await sf.getSession("s_01h455vb4pex5vsknk084sn02r")).toEqual({
      status: "unavailable",
      error: "invalid_response",
    });
  });
});

describe("client configuration", () => {
  it("rejects a missing or malformed secret without exposing it", () => {
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    const error = vi.spyOn(console, "error");
    try {
      for (const key of [
        undefined,
        null,
        1,
        "",
        "sf_sk_",
        "sf_pk_not-a-secret",
        "bad,key",
        "sf_sk_bad,key",
        "sf_sk_bad\n",
      ]) {
        expect(() => new Switchfrog({ secretKey: key as string, apiUrl })).toThrow(
          new TypeError("Switchfrog secretKey must be a valid Site secret key."),
        );
      }
      expect(log).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it.each([
    "http://example.test",
    "http://localhost.example",
    "http://127.example",
    "https://@example.test",
    ["https://user:pass", "example.test"].join("@"),
    "https://example.test?",
    "https://example.test#",
    "https://example.test:bad/proxy",
    "ftp://example.test",
    "/proxy",
    "",
    null,
  ])("rejects an unusable apiUrl at construction (%s)", (apiUrl) => {
    expect(() => new Switchfrog({ secretKey, apiUrl: apiUrl as string })).toThrow(TypeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["localhost", "127.0.0.2", "[::1]"])("allows HTTP on %s", async (host) => {
    const apiUrl = `http://${host}:8787/proxy`;
    const local = new Switchfrog({ secretKey, apiUrl: `${apiUrl}/` });
    reply(200, assessment);
    expect((await local.getAssessment(token)).status).toBe("ready");
    expect(sentRequest().url).toBe(`${apiUrl}/v2/assessment`);
  });

  it.each([0, -1, NaN, Infinity, -Infinity, 2_147_483_648, "5000", null])(
    "rejects an unusable timeout at construction (%s)",
    (timeoutMs) => {
      expect(() => new Switchfrog({ secretKey, apiUrl, timeoutMs: timeoutMs as number })).toThrow(
        TypeError,
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([0.5, 2_147_483_647])("accepts a supported timeout (%s)", (timeoutMs) => {
    expect(new Switchfrog({ secretKey, apiUrl, timeoutMs })).toBeInstanceOf(Switchfrog);
  });
});

describe("unavailable requests", () => {
  it("returns unavailable for a redirect without following it", async () => {
    fetchMock.mockResolvedValueOnce(Response.redirect(`${apiUrl}/redirect`, 307));
    expect(await sf.getAssessment(token)).toEqual({
      status: "unavailable",
      error: "invalid_response",
    });
    sentRequest();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["60", { retryAfterMs: 60_000 }],
    ["0", { retryAfterMs: 0 }],
    ["9007199254741", {}],
    ["1.5", {}],
    [null, {}],
  ])(
    "converts Retry-After %j to milliseconds and cancels the response body",
    async (header, hint) => {
      const cancel = vi.fn();
      fetchMock.mockResolvedValueOnce(
        new Response(new ReadableStream({ cancel }), {
          status: 429,
          headers: header === null ? undefined : { "Retry-After": header },
        }),
      );
      expect(await sf.getSession(sessionId)).toEqual({
        status: "unavailable",
        error: "rate_limited",
        ...hint,
      });
      expect(cancel).toHaveBeenCalledOnce();
    },
  );

  it.each([
    [502, { error: "proxy_error" }, "service_unavailable"],
    [503, { error: "config_unavailable" }, "config_unavailable"],
    [200, { sessionId }, "invalid_response"],
  ] as const)("maps an unusable HTTP %s response to unavailable", async (status, body, error) => {
    reply(status, body);
    expect(await sf.getAssessment(token)).toEqual({ status: "unavailable", error });
  });

  it.each([
    [503, null],
    [502, "<html>Bad gateway</html>"],
  ] as const)("reports a non-JSON HTTP %s outage across all three calls", async (status, body) => {
    fetchMock.mockImplementation(async () => new Response(body, { status }));
    const expected = { status: "unavailable", error: "service_unavailable" };
    expect(await sf.getAssessment(token)).toEqual(expected);
    expect(await sf.verifyIdentity(token, { userId: "user" })).toEqual(expected);
    expect(await sf.getSession(sessionId)).toEqual(expected);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns unavailable for malformed JSON and network failures", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{"));
    expect(await sf.getAssessment(token)).toEqual({
      status: "unavailable",
      error: "invalid_response",
    });
    fetchMock.mockRejectedValueOnce(new TypeError("example transport failure"));
    expect(await sf.getAssessment(token)).toEqual({
      status: "unavailable",
      error: "network_error",
    });
  });

  it("reports a body interrupted after the first bytes as a network failure", async () => {
    const content = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"sessionId":'));
      },
      pull(controller) {
        controller.error(new SyntaxError("example body read failure"));
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(content));
    expect(await sf.getAssessment(token)).toEqual({
      status: "unavailable",
      error: "network_error",
    });
  });

  it("applies the default 5,000 ms timeout", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(waitForAbort);
    const pending = sf.getAssessment(token);
    const signal = fetchMock.mock.calls[0]?.[1]?.signal;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ status: "unavailable", error: "timeout" });
    expect(signal?.aborted).toBe(true);
  });

  it("honors a caller signal alongside the timeout", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const short = new Switchfrog({ secretKey, apiUrl, timeoutMs: 25 });
    fetchMock.mockImplementation(waitForAbort);

    const pending = short.getSession(sessionId, { signal: abort.signal });
    abort.abort();
    expect(await pending).toEqual({ status: "unavailable", error: "aborted" });
    expect(await short.getSession(sessionId, { signal: abort.signal })).toEqual({
      status: "unavailable",
      error: "aborted",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const stillWaiting = new AbortController();
    const second = short.verifyIdentity(token, { userId: "U", signal: stillWaiting.signal });
    await vi.advanceTimersByTimeAsync(25);
    expect(await second).toEqual({ status: "unavailable", error: "timeout" });
    expect(stillWaiting.signal.aborted).toBe(false);
  });
});
