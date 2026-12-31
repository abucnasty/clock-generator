import type { Config } from "../../config";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { default_logger } from "../../common/logger";
import { EntityRouteError } from "../clock/enable-control-router";
import { endCompositions, type EndComposition } from "../candidates/sources-end";
import { withOutputSwingPass, withOutputWaitEvidence } from "../generate/output-swing-pass";
import { buildRegionsOf, withBuildRegions } from "../graph/build-regions";
import { primaryExportBlueprint } from "../installation";
import { withRunMemo } from "../plan/run-memo";
import type { GenerateClockOptions } from "../plan/unclocked-run-types";
import { emitMakerLog, reasonOf, reasonOfError, timedMaker, type MakerReason } from "../run-log/maker-log";
import { NEIGHBOUR_CLOCKS_MAKER, openOrdinaryModel, type NeighbourClocksInput, type PreferenceModel } from "../search";
import { withBuildFeeders } from "../shared-lanes/copies-verdict";
import { withLaneCheckObserver } from "../shared-lanes/lane-check-observer";
import { runAlternativeOfWithModel } from "./alternatives-run-one";
import { coordinatedSourcesDefinition, tightenSelectedInputOf, tightenSelectedOnBuild } from "./alternatives-tasks";
import { proofRequested } from "../assessment";
import { COORDINATED_SOURCES_DESCRIPTION, quietOptions, windowMergeCostOf, type ClockAlternativeRun } from "./alternatives-types";

/**
 * The clocks next to the settings that the search of Coordinated Sources ended on, each listed and with its enable windows shortened
 * as the selected clock's are: the neighbours with the fewest wakeups, then the end itself where another strategy has the selected
 * clock. The search ranks its settings by the wakeups before the shortening, which say little about those after it.
 *
 * A composition the search would not take is left out before its windows are shortened. A clock that cannot be shortened, or that
 * would not get fewer wakeups than the selected clock (`fewer_wake_ups_than`), is given as it is. The planner decides which of them is selected (search/ordinary/neighbour-clocks.ts). Runs inside a generation of the build,
 * as `runCoordinatedSourcesOnBuild` does.
 */
export function neighbourClocksOnBuild(model: PreferenceModel, config: Config, input: NeighbourClocksInput, options: GenerateClockOptions): ClockAlternativeRun[] {
    return timedMaker(NEIGHBOUR_CLOCKS_MAKER, () => {
        const logger = options.logger ?? default_logger;
        const { neighbours, itself } = endCompositions(config, input.end, { ...quietOptions(options, logger, undefined), logger });
        const { beside } = input;
        const found = neighbours();
        const end = beside === undefined ? undefined : itself();
        const shortened = beside?.shortened;
        if (end !== undefined && !(shortened && end.is({ window_cycle_ticks: shortened.period, clock_windows: shortened.clock_windows }))) found.push(end);
        return found.flatMap(it => shortenedClockOf(model, config, input, it, options) ?? []);
    });
}

const OTHER_SETTING_NOTE = " After that search, the generator gave one source another setting, because the clock then has fewer wakeups when its enable windows are shortened.";

function shortenedClockOf(model: PreferenceModel, config: Config, { end, selected_wake_ups, output }: NeighbourClocksInput, composition: EndComposition,
    options: GenerateClockOptions): ClockAlternativeRun | null {
    const logger = options.logger ?? default_logger;
    const count = composition.count();
    const tell = (wake_ups: number | null, reason: MakerReason | null) => {
        emitMakerLog(() => ({ event: "neighbour", source: composition.source, part: composition.part, count, wake_ups, outcome: reason === null ? "made" : "dropped", reason }));
        logger.log(`Coordinated Sources, ${composition.source === null ? "the end of the search" : `${composition.source} from ${composition.part}`}: `
            + `${count} wakeups a minute, ${reason === null ? `${wake_ups} after the shortening` : `not taken (${reason.code})`}`);
    };
    const refusal = composition.refusal();
    if (refusal !== null) {
        tell(null, refusal);
        return null;
    }
    try {
        const described_as = COORDINATED_SOURCES_DESCRIPTION + (composition.source === null ? "" : OTHER_SETTING_NOTE);
        const run = runAlternativeOfWithModel(model, coordinatedSourcesDefinition(end.recommended.strategy, () => composition.make(), described_as),
            config, logger, undefined, undefined, undefined, undefined, false);
        const clock = run?.alternatives[0];
        if (!run || clock?.verdict !== "stable") {
            tell(null, reasonOf("not_stable", { verdict: clock?.verdict }));
            return null;
        }
        const selected = tightenSelectedInputOf(clock, output?.wait);
        const merged = run.merged_windows?.[0];
        const shortened = selected && tightenSelectedOnBuild(config, { ...selected, described_as, fewer_wake_ups_than: selected_wake_ups, ...(merged && { merged_baseline: windowMergeCostOf(merged) }) },
            { ...options, onProgressDetail: undefined }, primaryExportBlueprint(clock.result).entities.length, model);
        const made = shortened ?? run;
        tell((made.merged_windows?.[0] ?? made.alternatives[0]).ranking.wake_ups_per_minute, null);
        return made;
    } catch (error) {
        // a composition whose windows no strategy can name is no clock, as in the tightening
        if (!(error instanceof EntityRouteError)) throw error;
        logger.log(error.message);
        tell(null, reasonOfError(error));
        return null;
    }
}

/** `neighbourClocksOnBuild` in a stateless worker */
export function runNeighbourClocksTask(configuration: Config, input: NeighbourClocksInput, options: GenerateClockOptions = {}): ClockAlternativeRun[] {
    return withLaneCheckObserver(options.onLaneCheck, options.logger, () => withRunMemo(() => withBuildFeeders(configuration, () => {
        const config = withoutOutsideSupply(configuration);
        const make = () => neighbourClocksOnBuild(openOrdinaryModel(), config, input, options);
        return withBuildRegions(buildRegionsOf(config), () => input.output === undefined ? make()
            : withOutputWaitEvidence(config, () => withOutputSwingPass(config, input.output, make)));
    }), undefined, undefined, proofRequested(configuration, options)));
}
