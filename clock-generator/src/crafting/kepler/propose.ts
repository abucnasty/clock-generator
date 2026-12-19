import type { Config } from "../../config/schema";
import { resolveChest, type ResolutionFailure } from "./resolve";
import { schedule } from "./timing";

type Schedule = ReturnType<typeof schedule>;
export type Proposal =
    | { kind: "abstain"; reason: ResolutionFailure | Extract<Schedule, string> }
    | Exclude<Schedule, string>;

/** On a loaded config, propose inclusive command ticks before circuit latency. No verification or dispatch. */
export function proposeChest(config: Readonly<Config>): Proposal {
    const facts = resolveChest(config);
    const result = typeof facts === "string" ? facts : schedule(facts);
    return typeof result === "string" ? { kind: "abstain", reason: result } : result;
}
