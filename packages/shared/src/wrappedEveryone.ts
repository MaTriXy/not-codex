/** The year Wrapped covers, in UTC. The end is the day the numbers below were taken. */
export const WRAPPED_YEAR = 2026;
export const WRAPPED_FROM = "2026-01-01T00:00:00.000Z";
export const WRAPPED_UNTIL = "2026-12-22T00:00:00.000Z";
/** Comparisons with everyone else cover the last 30 days, because the numbers below do. */
export const COMPARED_FROM = "2026-11-22T00:00:00.000Z";

export type EveryoneStat =
  | "agentMinutesPerPrompt"
  | "agentsAtOnce"
  | "handoffs"
  | "busiestDay"
  | "phone"
  | "night"
  | "weekend"
  | "early"
  | "spend";

interface Everyone {
  /** 100 cutoffs per stat, from the top 50% to the top 0.1% in even steps on a log scale. */
  readonly stats: Readonly<Record<EveryoneStat, ReadonlyArray<number>>>;
  /** The same steps for the day people started, as days since January 1. Earlier is rarer. */
  readonly started: ReadonlyArray<number>;
  /** The UTC hour each model came out, by manifest slug. */
  readonly launched: Readonly<Record<string, string>>;
}

/**
 * Not Codex collects no usage data, so there is nobody to compare with. The upstream
 * project ships cutoffs from its own analytics here. Without them Wrapped shows a person's own numbers and leaves out every
 * place, "Top n%" and comparison. The model release dates are public facts.
 */
export const EVERYONE: Everyone = {
  stats: {
    agentMinutesPerPrompt: [],
    agentsAtOnce: [],
    handoffs: [],
    busiestDay: [],
    phone: [],
    night: [],
    weekend: [],
    early: [],
    spend: [],
  },
  started: [],
  launched: {
    "claude-opus-5-5": "2026-09-22T16",
    "gpt-6-sol": "2026-09-22T18",
    "gpt-6-luna": "2026-09-22T18",
    "claude-sonnet-5-5": "2026-09-28T19",
    "gpt-6.1-sol": "2026-09-29T17",
    "claude-haiku-5-5": "2026-10-07T18",
    "gpt-6.1-terra": "2026-10-26T18",
    "claude-fable-5-2": "2026-11-09T19",
    "gemini-4-carbon": "2026-11-10T19",
    "gpt-6.2-sol": "2026-11-17T18",
    "gpt-6.2-astra": "2026-11-17T18",
    "gemini-4-neon": "2026-11-18T23",
    "gpt-6.3-astra": "2026-12-11T19",
    "claude-sonnet-5-6": "2026-12-21T19",
    "claude-opus-5-6": "2026-12-21T19",
  },
};
