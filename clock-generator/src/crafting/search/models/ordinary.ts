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

export type SemanticVersion =
    | `${number}.${number}.${number}`
    | `${number}.${number}.${number}-${string}`;

export interface RankingModelIdentity<ShortName extends string = string> {
    readonly name: string;
    readonly short_name: ShortName;
    readonly version: SemanticVersion;
}

const RANKING_MODEL_NAME = "Axiom 1.0";
const RANKING_MODEL_SHORT_NAME = "axiom-1-0";
const RANKING_MODEL_VERSION: SemanticVersion = "1.0.0";

const PRISM_MODEL_NAME = "Prism 1.0";
const PRISM_MODEL_SHORT_NAME = "prism-1-0";
const PRISM_MODEL_VERSION: SemanticVersion = "1.0.0";

/** Source of truth for the published default clock ranking model identity, independent of the generator's app version. */
export const RANKING_MODEL: RankingModelIdentity<typeof RANKING_MODEL_SHORT_NAME> = Object.freeze({
    name: RANKING_MODEL_NAME,
    short_name: RANKING_MODEL_SHORT_NAME,
    version: RANKING_MODEL_VERSION,
});

/** Published Prism 1.0 finished-list ranking model identity. */
export const PRISM_RANKING_MODEL: RankingModelIdentity<typeof PRISM_MODEL_SHORT_NAME> = Object.freeze({
    name: PRISM_MODEL_NAME,
    short_name: PRISM_MODEL_SHORT_NAME,
    version: PRISM_MODEL_VERSION,
});

export type OrdinaryRankingModelId = typeof RANKING_MODEL.short_name;
export type PrismRankingModelId = typeof PRISM_RANKING_MODEL.short_name;
export type RankingModelId = OrdinaryRankingModelId | PrismRankingModelId;

/** Registry of every published ranking model identity. Axiom stays first as the default. */
export const RANKING_MODELS: readonly RankingModelIdentity<RankingModelId>[] = Object.freeze([
    RANKING_MODEL,
    PRISM_RANKING_MODEL,
]);

export function isKnownRankingModel(value: unknown): value is RankingModelId {
    return value === RANKING_MODEL.short_name || value === PRISM_RANKING_MODEL.short_name;
}

export function rankingModelOf(id: RankingModelId): RankingModelIdentity<RankingModelId> {
    return id === PRISM_RANKING_MODEL.short_name ? PRISM_RANKING_MODEL : RANKING_MODEL;
}

export type Preference = "wakes" | "signals" | "recovery" | "legacyRecovery" | "period" | "windows";
export type Decision<R extends string> = Readonly<{ order: number; reason: R }>;
export type RankReason<R extends string = Preference> = "tier" | "windowsFirst" | "distance" | "holds" | R | "tie";

export interface PreferenceModel<R extends string = string, V extends string = string> {
    readonly version: V;
    /** Called only after the caller has established a comparable group. */
    readonly compare: (a: Ranking, b: Ranking) => Decision<R | "tie">;
}

// Compare rather than subtract so that two uncounted values (Infinity) tie.
const compareKey = compareBy<number>(value => value);

/** Capture the existing readers once per search. No retained evidence or search state. */
export function ordinaryModel(keys: OrdinaryKeys): PreferenceModel<Preference, OrdinaryRankingModelId> {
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
    return Object.freeze({ version: RANKING_MODEL.short_name, compare });
}

type GroupReason = "preferredWait" | "tier" | "windowsFirst" | "distance" | "holds";

/** Compare the production-goal group keys ahead of cost (shared by Axiom and Prism). */
function compareGroup(
    groups: GroupKeys, a: Ranking, b: Ranking, windows_first = true,
): Decision<Exclude<GroupReason, "preferredWait"> | "same"> {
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
    return { order: 0, reason: "same" };
}

/** Only the nearer-without-windows diagnostic omits the windows-first rule. */
export function compareRank<R extends string>(
    groups: GroupKeys, model: PreferenceModel<R>, a: Ranking, b: Ranking, windows_first = true,
): Decision<RankReason<R>> {
    const group = compareGroup(groups, a, b, windows_first);
    if (group.order !== 0) return group as Decision<RankReason<R>>;
    return model.compare(a, b);
}

export interface Listed {
    readonly ranking: Ranking;
    readonly preference: number;
    readonly index: number;
}

/** Compare listed-clock group keys (preferredWait followed by production-goal group keys). */
export function compareListedGroup(
    groups: GroupKeys, a: Pick<Listed, "ranking" | "preference">, b: Pick<Listed, "ranking" | "preference">,
): Decision<GroupReason | "same"> {
    const wait = compareKey(a.preference, b.preference);
    if (wait !== 0) return { order: wait, reason: "preferredWait" };
    return compareGroup(groups, a.ranking, b.ranking);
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
