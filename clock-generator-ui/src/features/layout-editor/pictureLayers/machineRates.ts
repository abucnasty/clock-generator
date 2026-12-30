import type { Config } from 'clock-generator/browser';
import { askEngine } from '@/worker/engineClient';

/** Items per second of the main product of each machine in one copy of the build, by the number of the machine */
export type RatesByMachine = ReadonlyMap<number, number>;

const PART = 1000;

/** The build with every rate that it states divided by `PART`: the setpoint, and what is taken off a lane outside the build */
function atPartOfRates(config: Config): Config {
    const { setpoint, belts } = config;
    const { items_per_second: rate } = setpoint;
    return {
        ...config,
        setpoint: { ...setpoint, items_per_second: typeof rate === 'number' ? rate / PART : { ...rate, denominator: rate.denominator * PART } },
        belts: belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => 'consumption_per_second' in lane && lane.consumption_per_second !== undefined
            ? { ...lane, consumption_per_second: lane.consumption_per_second / PART } : lane) })) as Config['belts'],
    };
}

/**
 * What each machine has to make at the setpoint, also where that is more than it can. The engine gives no rates for a
 * setpoint above what all machines of a recipe can make together, as no clock can hold it, and there the user looks for
 * what is missing. The share of each machine grows in step with the rates of the build, so the engine is then asked for a
 * small part of all of them, and its answer is multiplied. Empty where it gives no rates for another reason.
 */
export async function askTargetRates(config: Config): Promise<RatesByMachine> {
    const ask = async (asked: Config, times: number): Promise<RatesByMachine> =>
        new Map((await askEngine({ kind: 'machine-target-rates', config: asked })).map(({ machine_id, output_rate_per_second }) => [machine_id, output_rate_per_second * times]));
    try {
        return await ask(config, 1);
    } catch {
        return ask(atPartOfRates(config), PART).catch(() => new Map());
    }
}
