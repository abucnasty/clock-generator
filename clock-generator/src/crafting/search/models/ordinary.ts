import { compareBy } from "../../../common/compare-by";
import type { ClockRanking } from "../verification/eligibility";

type Ranking = Readonly<ClockRanking>;
type Key = (ranking: Ranking) => number;
export type GroupKeys = Readonly<{
    tierKey: Key;
    windowsFirstKey: Key;
    distanceFromSetpointKey: Key;
    holdsOutputKey: Key;
}>;
export type OrdinaryKeys = Readonly<{
    costKey: Key;
    signalsKey: Key;
    recoveryKey: Key;
    legacyRecoveryKey: Key;
    periodKey: Key;
    windowsKey: Key;
}>;

export type Preference = "wakes" | "signals" | "recovery" | "legacyRecovery" | "period" | "windows";
export type Decision<R extends string> = Readonly<{ order: number; reason: R }>;
export type RankReason<R extends string = Preference> = "tier" | "windowsFirst" | "distance" | "holds" | R | "tie";

export interface PreferenceModel<R extends string = string> {
    readonly version: string;
    /** Called only after the caller has established a comparable group. */
    readonly compare: (a: Ranking, b: Ranking) => Decision<R | "tie">;
}

// Compare rather than subtract so that two uncounted values (Infinity) tie.
const compareKey = compareBy<number>(value => value);

/** Capture the existing readers once per search. No retained evidence or search state. */
export function ordinaryModel(keys: OrdinaryKeys): PreferenceModel<Preference> {
    const ordered: readonly (readonly [Preference, Key])[] = [
        ["wakes", keys.costKey],
        ["signals", keys.signalsKey],
        ["recovery", keys.recoveryKey],
        ["legacyRecovery", keys.legacyRecoveryKey],
        ["period", keys.periodKey],
        ["windows", keys.windowsKey],
    ];
    const compare: PreferenceModel<Preference>["compare"] = (a, b) => {
        for (const [reason, read] of ordered) {
            const order = compareKey(read(a), read(b));
            if (order !== 0) return { order, reason };
        }
        return { order: 0, reason: "tie" };
    };
    return Object.freeze({ version: "ordinary-v1", compare });
}

/** Only the nearer-without-windows diagnostic omits the windows-first rule. */
export function compareRank<R extends string>(
    groups: GroupKeys, model: PreferenceModel<R>, a: Ranking, b: Ranking, windows_first = true,
): Decision<RankReason<R>> {
    const tier = compareKey(groups.tierKey(a), groups.tierKey(b));
    if (tier !== 0) return { order: tier, reason: "tier" };
    if (windows_first) {
        const windows = compareKey(groups.windowsFirstKey(a), groups.windowsFirstKey(b));
        if (windows !== 0) return { order: windows, reason: "windowsFirst" };
    }
    // A model cannot trade meeting production goals for a cheaper clock.
    const distance = compareKey(groups.distanceFromSetpointKey(a), groups.distanceFromSetpointKey(b));
    if (distance !== 0) return { order: distance, reason: "distance" };
    const holds = compareKey(groups.holdsOutputKey(a), groups.holdsOutputKey(b));
    if (holds !== 0) return { order: holds, reason: "holds" };
    return model.compare(a, b);
}

export interface Listed {
    readonly ranking: Ranking;
    readonly preference: number;
    readonly index: number;
}

/** Apply to both sorts and to the guard against displacing the tightened winner. */
export function compareListed<R extends string>(
    groups: GroupKeys, model: PreferenceModel<R>, a: Listed, b: Listed,
): Decision<RankReason<R> | "preferredWait" | "listing"> {
    const wait = compareKey(a.preference, b.preference);
    if (wait !== 0) return { order: wait, reason: "preferredWait" };
    const decision = compareRank(groups, model, a.ranking, b.ranking);
    if (decision.order !== 0 || a.index === b.index) return decision;
    return { order: compareKey(a.index, b.index), reason: "listing" };
}
