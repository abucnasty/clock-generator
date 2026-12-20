import type { Logger } from '../../../common/logger';
import { reasonOf, type MakerReason } from '../../maker-log';
import { costKey } from '../../rank';
import type { CoordinatedSourcesInput, CoordinatedSourcesPart } from '../../candidates/coordinated-sources-parts';
import { COORDINATED_SOURCES_MAX_PASSES, CoordinatedSourcesNotApplicable, partGroups, partName, refuse,
    type GroupedInserter, type PartGroup } from '../../candidates/coordinated-sources-groups';

/**
 * The per-branch clock on the window cycle of each clock of `input.window_cycle_ids` in turn (the recommended clock's alone where
 * there are none), each composed around its own clock: `make` is given the input with that clock as the recommended one and gives
 * what is listed of it, or null. The clock listed is the one `first` puts first of those made (by its index in them), of equals
 * the earlier window cycle's; `index` is its window cycle's place. Null where none is made.
 */
export function onWindowCycles<T>(
    input: CoordinatedSourcesInput,
    make: (around: CoordinatedSourcesInput, index: number) => T | null,
    first: (made: readonly T[]) => number,
): { made: T; index: number } | null {
    const made: { made: T; index: number }[] = [];
    (input.window_cycle_ids ?? [input.recommended_id]).forEach((id, index) => {
        const it = make({ recommended_id: id, parts: input.parts }, index);
        if (it !== null) made.push({ made: it, index });
    });
    return made.length === 0 ? null : made[first(made.map(it => it.made))];
}


/** A start of the local choice: the clock it starts from, and the choice of each group that has that clock's windows */
export interface LocalChoiceStart {
    part: CoordinatedSourcesPart;
    choice: ReadonlyMap<string, number>;
}


/** What the local choice reads of a composed clock, by the choice of each group */
export interface LocalChoiceJudge {
    /** Its wakeups a minute where it holds up to the long run (the check that counts them), else null */
    wakeUpsOf(choice: ReadonlyMap<string, number>): number | null;
    /**
     * Where its turn comes in the ranking, whether a group's choice is taken: "untried" where it would be taken but its losses could
     * not be tried (taken where no other is), "passed" where it is not taken
     */
    takes(choice: ReadonlyMap<string, number>, current: boolean): "taken" | "untried" | "passed";
    /** Why the clock a start ends on is not the per-branch clock (it is the recommended clock, or fails the margin), else null */
    refusal(choice: ReadonlyMap<string, number>): string | null;
    /** The same reason as a code, for the maker log; read only where `refusal` gave one */
    refusalReason?(choice: ReadonlyMap<string, number>): MakerReason | null;
}


/**
 * The environment variable that starts the local choice from every stable part, not only from those that tie the recommended clock
 * ("1" turns it on; off where it is not set). It changes what the generator makes, so `scripts/blast/key.py` keys it.
 */
export const SEARCH_FROM_EVERY_START_VARIABLE = "CLOCK_SEARCH_FROM_EVERY_START";


/** Whether the switch is on; read where the starts are made, so a test sets it for one generation */
function searchesFromEveryStart(): boolean {
    return typeof process !== "undefined" && process.env?.[SEARCH_FROM_EVERY_START_VARIABLE] === "1";
}


/**
 * The starts of the local choice: the recommended clock (every group at its first choice), then each stable part whose wakeups a
 * minute tie the recommended clock's as the selection compares them (`costKey`), in the order of the parts, where every group has
 * its windows and it is another start than those before it. With the switch on (`searchesFromEveryStart`), every stable part is a
 * start, tied or not
 */
export function localChoiceStarts(
    inserters: readonly GroupedInserter[],
    groups: readonly PartGroup[],
    recommended: CoordinatedSourcesPart,
    parts: readonly CoordinatedSourcesPart[],
    shared_ticks: number,
): LocalChoiceStart[] {
    const starts: LocalChoiceStart[] = [{ part: recommended, choice: new Map(groups.map(group => [group.source, 0])) }];
    const wake_ups = recommended.wake_ups_per_minute;
    if (wake_ups === undefined || wake_ups === null) return starts;
    const keys = new Set([JSON.stringify([...starts[0].choice])]);
    const from_every_start = searchesFromEveryStart();
    for (const part of parts) {
        const own_wake_ups = part.wake_ups_per_minute;
        if (part === recommended || part.alternative_id === undefined || part.verdict !== "stable" || own_wake_ups === undefined
            || own_wake_ups === null
            || (!from_every_start && costKey({ wake_ups_per_minute: own_wake_ups }) !== costKey({ wake_ups_per_minute: wake_ups }))) continue;
        const own = partGroups(inserters, [part], shared_ticks);
        const choice = new Map(groups.map((group, index) => [group.source,
            group.choices.findIndex(it => JSON.stringify(it.windows) === JSON.stringify(own[index].choices[0].windows))]));
        const key = JSON.stringify([...choice]);
        if ([...choice.values()].includes(-1) || keys.has(key)) continue;
        keys.add(key);
        starts.push({ part, choice });
    }
    return starts;
}


/**
 * The local choice from one start: the groups in turn, each with every choice it has and the other groups as they are, ranked by
 * the wakeups of the whole clock (to a thousandth), the current choice first on a tie; passes until nothing changes
 */
function localChoice(choosing: readonly PartGroup[], start: LocalChoiceStart, judge: LocalChoiceJudge, logger: Logger, from: string): Map<string, number> {
    const current = new Map(start.choice);
    for (let pass = 0; pass < COORDINATED_SOURCES_MAX_PASSES; pass++) {
        let changed = false;
        for (const group of choosing) {
            const at = current.get(group.source)!;
            const choiceOf = (index: number) => new Map(current).set(group.source, index);
            const tried = group.choices.map((_, index) => ({ index, wake_ups: judge.wakeUpsOf(choiceOf(index)) }));
            // ranked by the check up to the long run; one that does not hold its whole check is passed over where its turn comes,
            // so the clocks read are those that hold, in the same order, and no clock ranked after the one taken is checked further
            const ranked = tried.filter(it => it.wake_ups !== null)
                .sort((a, b) => Math.round(a.wake_ups! * 1000) - Math.round(b.wake_ups! * 1000)
                    || (a.index === at ? -1 : b.index === at ? 1 : 0) || a.index - b.index);
            // the current choice stays where it ranks first
            let taken: number | undefined;
            let untried: number | undefined;
            for (const it of ranked) {
                const verdict = judge.takes(choiceOf(it.index), it.index === at);
                if (verdict === "taken") { taken = it.index; break; }
                if (verdict === "untried") untried ??= it.index;
            }
            taken ??= untried;
            if (taken !== undefined && taken !== at) {
                current.set(group.source, taken);
                changed = true;
                logger.log(`Coordinated Sources${from}, pass ${pass + 1}: ${group.source} takes ${partName(group.choices[taken].parts[0])} `
                    + `(${tried[taken].wake_ups} wakeups a minute)`);
            }
        }
        if (!changed) break;
    }
    return current;
}


/**
 * The local choice from every start (`localChoiceStarts`): the clock is the result with the fewest wakeups a minute (`costKey`),
 * of equals the one of the start listed first (the recommended clock's). A start other than the recommended clock's gives no result
 * where it takes no move; a result the judge refuses gives none. Throws CoordinatedSourcesNotApplicable where no start gives one,
 * with the recommended clock's start's reason.
 */
export function localChoiceFromStarts(
    groups: readonly PartGroup[],
    starts: readonly LocalChoiceStart[],
    judge: LocalChoiceJudge,
    logger: Logger,
): { start: LocalChoiceStart; choice: Map<string, number> } {
    const choosing = groups.filter(group => group.choices.length > 1);
    let best: { start: LocalChoiceStart; choice: Map<string, number>; cost: number } | undefined;
    let reason: string | undefined;
    let reason_code: MakerReason | undefined;
    for (const start of starts) {
        if (start !== starts[0]) {
            logger.log(`Coordinated Sources: also from ${partName(start.part)}, whose wakeups a minute tie the recommended clock's (${start.part.wake_ups_per_minute})`);
        }
        const choice = localChoice(choosing, start, judge, logger, starts.length > 1 ? `, from ${partName(start.part)}` : "");
        if (start !== starts[0] && [...choice].every(([source, index]) => start.choice.get(source) === index)) continue;
        const refusal = judge.refusal(choice);
        if (refusal !== null) {
            if (reason === undefined) { reason = refusal; reason_code = judge.refusalReason?.(choice) ?? reasonOf("other"); }
            continue;
        }
        const cost = costKey({ wake_ups_per_minute: judge.wakeUpsOf(choice) });
        if (best === undefined || cost < best.cost) best = { start, choice, cost };
    }
    if (best === undefined) refuse(reason ?? "the local choice keeps the recommended clock", reason_code ?? reasonOf("keeps_recommended_clock"));
    return { start: best.start, choice: best.choice };
}


/**
 * The local choice with the copies, end first: the local choice from every start on one copy (`localChoiceFromStarts` with
 * `judges.one_copy`), then its end judged with the copies (`endHolds`). The end is the clock it makes; where every start is refused,
 * the end the recommended clock's start was refused on (the recommended clock itself, or a composition that fails its margin). Where
 * the end holds with the copies, the outcome of the first local choice stands, the clock or the refusal. Where it does not, the local
 * choice runs again from the same starts with `judges.with_copies`, which takes, or keeps as the current choice, only a composition that
 * holds with the copies, and its outcome is the result.
 */
export function localChoiceWithCopies(
    groups: readonly PartGroup[],
    starts: readonly LocalChoiceStart[],
    judges: { one_copy: LocalChoiceJudge; with_copies: LocalChoiceJudge },
    endHolds: (choice: ReadonlyMap<string, number>) => boolean,
    logger: Logger,
): { start: LocalChoiceStart; choice: Map<string, number> } {
    let first_refused: Map<string, number> | undefined;
    const one_copy: LocalChoiceJudge = { ...judges.one_copy, refusal: choice => {
        const refusal = judges.one_copy.refusal(choice);
        if (refusal !== null) first_refused ??= new Map(choice);
        return refusal;
    } };
    let made: { start: LocalChoiceStart; choice: Map<string, number> } | undefined;
    let refused: unknown;
    try {
        made = localChoiceFromStarts(groups, starts, one_copy, logger);
    } catch (error) {
        if (!(error instanceof CoordinatedSourcesNotApplicable)) throw error;
        refused = error;
    }
    const end = made?.choice ?? first_refused;
    if (end === undefined || endHolds(end)) {
        if (made === undefined) throw refused;
        return made;
    }
    logger.log("Coordinated Sources: the clock does not hold with the copies; the local choice runs again with them");
    return localChoiceFromStarts(groups, starts, judges.with_copies, logger);
}
