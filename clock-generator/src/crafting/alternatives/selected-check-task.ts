import type { Config } from '../../config';
import { withoutOutsideSupply } from '../../config/outside-supply';
import { default_logger } from '../../common/logger';
import { currentRegionScope } from '../candidates/region-lift';
import { withBuildFeeders } from '../shared-lanes/copies-verdict';
import { buildRegionsOf, withBuildRegions } from '../graph/build-regions';
import { withRunMemo } from '../plan/run-memo';
import type { GenerateClockOptions } from '../plan/unclocked-run-types';
import { withoutFindPreview } from '../run-log/find-production-preview';
import { timedMaker } from '../run-log/maker-log';
import { CHECK_SELECTED_MAKER, TRY_SELECTED_MAKER } from '../search';
import { tryLossesOfClock, type LossesTried, type UntriedLosses } from '../trial/losses-of-one-clock';
import { checkFinishedClock, type FinishedClock, type RatedClockLoss, type SelectedClockCheck } from '../trial/selected-clock-check';

/** The check of the selected clock as a step of a generation: on the build that is clocked, without its outside supply */
export function checkSelectedOnBuild(config: Config, clock: FinishedClock, options: GenerateClockOptions): SelectedClockCheck<RatedClockLoss> {
    return timedMaker(CHECK_SELECTED_MAKER, () => withoutFindPreview(() => checkFinishedClock(config, clock, options.logger ?? default_logger)));
}

/** The losses of the clock about to be selected as a step of a generation, on the build that is clocked */
export function tryLossesOnBuild(config: Config, clock: UntriedLosses, options: GenerateClockOptions): LossesTried {
    return timedMaker(TRY_SELECTED_MAKER, () => withoutFindPreview(() => tryLossesOfClock(config, clock, options.logger ?? default_logger, options.onProgressDetail)));
}

/** A stateless worker checks just the clock it is sent */
export function runCheckSelectedTask(configuration: Config, clock: FinishedClock, options: GenerateClockOptions = {}): SelectedClockCheck<RatedClockLoss> {
    return onBuildOf(configuration, config => checkSelectedOnBuild(config, clock, options));
}

/** Tries the losses of one finished clock, outside any search too: of a listed clock whose losses were not tried (`ClockAlternative.untried_losses`) */
export function runTryLossesTask(configuration: Config, clock: UntriedLosses, options: GenerateClockOptions = {}): LossesTried {
    return onBuildOf(configuration, config => tryLossesOnBuild(config, clock, options));
}

function onBuildOf<T>(configuration: Config, run: (config: Config) => T): T {
    if (currentRegionScope() !== undefined) throw Error("The clock of one group is checked on the whole build");
    return withRunMemo(() => withBuildFeeders(configuration, () => {
        const config = withoutOutsideSupply(configuration);
        return withBuildRegions(buildRegionsOf(config), () => run(config));
    }));
}
