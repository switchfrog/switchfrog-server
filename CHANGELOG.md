# Changelog

## 2.0.0

- Read a browser Session with `getAssessment()`, confirm its signed-in user and workspace with `verifyIdentity()`, or retrieve a saved Session with `getSession()`.
- Pass an incoming Web Request or its Session token directly to either live check.
- Use typed results to distinguish ready assessments, missing evidence, identity mismatches and service errors.
- Run the dependency-free client on Node.js 22+, Cloudflare Workers, Bun or Deno.
