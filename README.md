# Switchfrog Server SDK

Read Switchfrog v2 browser-session assessments (human activity, automation, and AI agent evidence), confirm Session identity, or look up a stored Session from your backend.

## Install

The ESM package supports Node.js 22+, Cloudflare Workers, Bun, and Deno. Node.js 22.12+ can also load it with `require()`.

```sh
npm install @switchfrog/server
```

## Check a protected action

Have the browser send the value of `await Switchfrog.getSessionToken()` to your backend in the `Switchfrog-Session-Token` header. Validate the checkout input, authentication, workspace access and CSRF before checking the Session.

Use the incoming Web `Request` as `request`. Read `secretKey` from the server environment and reuse the client for requests to the same Site.

```ts
import { Switchfrog } from "@switchfrog/server";

const switchfrog = new Switchfrog({ secretKey });
const result = await switchfrog.getAssessment(request);
const needsExtraCheck =
  result.status !== "ready" || result.assessment.scores.automation.peak.value >= 0.5;
```

To record an audit, pass a label from your backend, for example `switchfrog.getAssessment(request, { action: "checkout" })`. No setup is required.

We recommend extra verification whenever the Automation estimate reaches **50% or higher** during the Session, including Mixed Sessions. This example also requests verification if the assessment isn’t ready.

- `automation.peak.value` is the highest estimate recorded so far in the Session.
- `automation.latest.value` is the most recent estimate. It can fall as new evidence arrives.

If Automation reached 0.80 earlier and later fell to 0.20, checkout still asks for verification. A high Human score does not cancel the earlier signal. A lower peak lets the request continue through your normal authorization checks. You can also [use the latest estimate or vary verification for Mixed Sessions](https://docs.switchfrog.com/use-cases/check-server-action#choose-a-score-policy).

`getAssessment()` and `verifyIdentity()` accept a Web `Request` or a Session token string. The SDK reads only the Session header from a request. It leaves the body untouched and never forwards cookies or app credentials. Each call has a five-second default timeout and makes at most one HTTP request.

### What the status means

| `getAssessment()` status | Meaning |
| --- | --- |
| `ready` | Scores are available. Your app decides what to allow. |
| `pending` | No current evaluation is available yet. |
| `denied` | Live assessment is disabled for this Site. This says nothing about the visitor. |
| `missing` | The token is absent or the Session is no longer available for a live check. |
| `invalid` | The supplied Session token is malformed or was rejected as invalid. |
| `unavailable` | Check `result.error` for the cause, including configuration and network failures. |

A missing token returns `missing` without a network call. If `retryWithNewToken` is true, your app can [request a new token](https://docs.switchfrog.com/guides/errors-and-retries#session-replacement) and repeat the check once before taking the action.

## Identity and Session lookup

- Call `switchfrog.verifyIdentity(request, { userId, accountId })` with IDs from [server-side app auth](https://docs.switchfrog.com/use-cases/confirm-signed-in-user). Use strings for large IDs. This can bind an anonymous Session. Require `verified` and match the Session IDs when combining both checks.
- Call `switchfrog.getSession(sessionId)` to [look up a live or retained Session](https://docs.switchfrog.com/server-sdk/methods#getsession). Check `result.status === "found"` for the record and `result.assessment.state === "ready"` before using its scores.
- Import [result types](https://docs.switchfrog.com/server-sdk/types) with `import type { GetAssessmentResult } from "@switchfrog/server"`.

See the [Server SDK reference](https://docs.switchfrog.com/server-sdk/overview) for options, methods, and results.

## Direct HTTP

Use the [HTTP API](https://docs.switchfrog.com/use-cases/check-server-action) from your backend. Send `Authorization: Bearer <secret_key>` with every call. Keep the Site secret on your server.

Include the `Switchfrog-Session-Token` header only for the first two operations.

| Backend request | What to check |
| --- | --- |
| `GET /v2/assessment` | For a ready assessment, ask for extra verification if `assessment.scores.automation.peak.value >= 0.5`. Set `Switchfrog-Action-Name` on your backend to audit an action. |
| `POST /v2/identify` | Send JSON with `userId` and optional `accountId` from authenticated app state. Require `status: "verified"` for a match. |
| `GET /v2/sessions/{sessionId}` | Look up a Session ID your backend saved earlier. The Site secret alone authenticates this call. |

Use `https://api.switchfrog.com` for production.

## Related

- [Browser SDK (`@switchfrog/browser`)](https://docs.switchfrog.com/sdk/overview): Load Switchfrog SDK v2 collection in your web app.
- [Server API v2 OpenAPI 3.1](https://docs.switchfrog.com/openapi.v2.json): Assessment, identity verification and Session lookup.
