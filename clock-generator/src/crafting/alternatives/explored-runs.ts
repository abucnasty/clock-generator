import { signaturesOf, type PreferenceModel } from "../search";
import type { Config } from '../../config';
import { Logger } from '../../common/logger';
import { coordinatedSourcesInputOfWithModel, type CheckedGroupedPart } from '../candidates/coordinated-sources-parts';
import { GenerateClockOptions } from '../plan/unclocked-run-types';
import { isExplored, type ExploredNotMade } from './explore';
import { withEntityNames } from '../names/entity-keys-in-text';
import { inStagedSlot } from './staged-capture';
import { COORDINATED_SOURCES_LABEL, COORDINATED_SOURCES_MAKER } from './alternatives-types';
import type { AlternativeDefinition, ClockAlternativeRun } from './alternatives-types';
import type { VerificationAssessment } from './alternatives-definitions';
import { runAlternative } from './alternatives-plan';
import { noteSlot, runCoordinatedSourcesOnBuild } from './alternatives-tasks';

/**
 * Makes the clocks of the explored strategies (`STRATEGY_STATUS`), each one whether or not a shipped run would have waited for it: an
 * explore generation is asked for to see them. They are made after every shipped run and read what those made, so that nothing they make
 * reaches a shipped run; a clock a shipped run made too is not assessed again.
 */
export function exploredRuns(model: PreferenceModel, input: {
    config: Config;
    logger: Logger;
    report: (detail?: string) => void;
    definitions: AlternativeDefinition[];
    shipped: (ClockAlternativeRun | null)[];
    refused_parts: (CheckedGroupedPart[] | undefined)[];
    /** The ids of the shipped runs' clocks in the selection's order, the one they recommend first, which Coordinated Sources composes from when it is explored */
    ranked_ids: readonly string[];
    verification_cache: Map<string, VerificationAssessment>;
    settle_unstable: boolean;
    options: GenerateClockOptions;
}): { runs: (ClockAlternativeRun | null)[]; same_as_shipped: string[]; not_made: ExploredNotMade[] } {
    const { config, logger, report, options } = input;
    // a copy: what an explored run learns about a clock is not looked up by a shipped run
    const verification_cache = new Map(input.verification_cache);
    const shipped_signatures = signaturesOf(input.shipped);
    const same_as_shipped: string[] = [];
    const not_made: ExploredNotMade[] = [];
    const runs: (ClockAlternativeRun | null)[] = [];
    const made = (id: string, run: ClockAlternativeRun | null) => {
        if (run !== null && run.alternatives.length === 0) same_as_shipped.push(id);
        runs.push(run);
    };
    for (const definition of input.definitions) {
        report(definition.label);
        // the shipped runs' list of clocks not made says why the selected clock is not stable, so these have a list of their own
        const run = inStagedSlot(definition.id, () =>
            runAlternative(definition, config, logger, report, new Set(shipped_signatures), verification_cache,
                ({ id, reason: sentence }, { code }) => { not_made.push({ id, code, sentence: withEntityNames(sentence, config.chests) }); }, input.settle_unstable, model).run);
        noteSlot(definition.id, "attempted", null, run !== null);
        made(definition.id, run);
    }
    if (isExplored("coordinated_sources") && input.ranked_ids.length > 0) {
        report(COORDINATED_SOURCES_LABEL);
        const run = inStagedSlot(COORDINATED_SOURCES_MAKER, () => runCoordinatedSourcesOnBuild(model, config,
            coordinatedSourcesInputOfWithModel(model, input.shipped, input.ranked_ids, input.refused_parts), { ...options, onProgressDetail: report, onNotMade: undefined }, shipped_signatures));
        noteSlot(COORDINATED_SOURCES_MAKER, "attempted", null, run !== null);
        made(COORDINATED_SOURCES_MAKER, run);
    }
    return { runs, same_as_shipped, not_made };
}
