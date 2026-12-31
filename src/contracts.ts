// ABOUTME: Defines the decoded Server API contracts and shared assessment scores.
// ABOUTME: Pairs each HTTP status with its response body.
type ScoreReading = Readonly<{ value: number; at: number | null }>;
type EmptyScoreReading = Readonly<{ value: 0; at: null }>;

type Score<
  Latest extends ScoreReading = ScoreReading,
  Peak extends ScoreReading = ScoreReading,
> = Readonly<{
  /**
   * Most recent estimate and its evaluation time in epoch milliseconds.
   * A passive observation, recovered upload or held batch can put this time
   * after lastActivityAt or endedAt. Neither activity timestamp measures evaluation time.
   */
  latest: Latest;
  /** Highest estimate this Session and when it occurred (epoch milliseconds). */
  peak: Peak;
}>;

export type AssessmentScore = Score;

type AssessmentScores<T extends AssessmentScore> = Readonly<{
  /** How likely a person is operating the browser. */
  human: T;
  /** How likely any automation is. */
  automation: T;
  /** How likely an AI agent is (a kind of automation). */
  agent: T;
}>;

export type Assessment =
  | Readonly<{
      state: "ready";
      scores: AssessmentScores<Score<Readonly<{ value: number; at: number }>>>;
    }>
  | Readonly<{ state: "pending"; scores: AssessmentScores<Score<EmptyScoreReading>> }>
  | Readonly<{
      state: "denied";
      scores: AssessmentScores<Score<EmptyScoreReading, EmptyScoreReading>>;
    }>;

export type AssessmentResultIdentity = Readonly<{ userId: string; accountId: string | null }> &
  Readonly<{
    verified: boolean;
    signedIn: boolean;
    mismatch: boolean;
  }>;

export type AssessmentResult = Readonly<{
  sessionId: string;
  assessment: Assessment;
  /** When the Session started, in epoch milliseconds. */
  startedAt: number;
  /**
   * When the service last accepted new profiler events from a live page that reset the
   * idle timer, in epoch milliseconds, or null until then. A passive framework observation
   * on its own can update the assessment without changing lastActivityAt or resetting the
   * idle timer. Recovered uploads, duplicates and page request observations also leave
   * lastActivityAt unchanged. Do not use this timestamp as a cache key.
   */
  lastActivityAt: number | null;
  identity: AssessmentResultIdentity | null;
}>;

export type SessionLookupResult = Readonly<{
  sessionId: string;
  assessment: Assessment;
  /** When the Session started, in epoch milliseconds. */
  startedAt: number;
  /**
   * When the service last accepted new profiler events from a live page that reset the
   * idle timer, in epoch milliseconds, or null until then. A passive framework observation
   * on its own can update the assessment without changing lastActivityAt or resetting the
   * idle timer. Recovered uploads, duplicates and page request observations also leave
   * lastActivityAt unchanged. Do not use this timestamp as a cache key.
   */
  lastActivityAt: number | null;
  identity: AssessmentResultIdentity | null;
  /**
   * Null while live. After the Session ends, the last time new profiler events from a
   * live page or new page request observations reset the idle timer, in epoch milliseconds.
   * Defaults to startedAt if neither did. Both the latest assessment (latest.at)
   * and the actual Session end can be later than endedAt.
   */
  endedAt: number | null;
}>;

/** Identity assertion for POST /v2/identify. Credentials are sent in headers. */
export type IdentifyRequest = Readonly<{
  userId: string | number;
  accountId?: string | number | null | undefined;
}>;

/** The completed comparison of the supplied user and workspace pair. */
export type IdentifyResponse = Readonly<{ sessionId: string; status: "verified" | "mismatch" }>;
