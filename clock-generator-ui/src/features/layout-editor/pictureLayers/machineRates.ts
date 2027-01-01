import type { ItemRef } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import { askEngine } from '@/worker/engineClient';

/** Items per second of the main product of each machine in one copy of the build, by the number of the machine */
export type RatesByMachine = ReadonlyMap<number, number>;
/** Every output item's target rate per machine in one copy of the build, as returned by `computeMachineTargetRates`. */
export type OutputsByMachine = ReadonlyMap<number, readonly { item_name: ItemRef; rate_per_second: number }[]>;

export interface TargetRatesAnswer {
    readonly rates: RatesByMachine;
    readonly outputs: OutputsByMachine;
    /** Engine reason when rates at the setpoint cannot be calculated; null on success */
    readonly error: string | null;
}

/** One item in so many seconds, which any machine can make */
const LEAST_SECONDS = 1_000_000;
const EMPTY: RatesByMachine = new Map();
const EMPTY_OUTPUTS: OutputsByMachine = new Map();

/** The build at that small setpoint, with what is taken off a lane outside the build in step with it, and how many times less it makes */
function atLeastRate(config: Config): { asked: Config; times: number } {
    const { setpoint, belts } = config;
    const { items_per_second: rate } = setpoint;
    const times = (typeof rate === 'number' ? rate : rate.numerator / rate.denominator) * LEAST_SECONDS;
    return { times, asked: {
        ...config,
        setpoint: { ...setpoint, items_per_second: { numerator: 1, denominator: LEAST_SECONDS } },
        belts: belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => 'consumption_per_second' in lane && lane.consumption_per_second !== undefined
            ? { ...lane, consumption_per_second: lane.consumption_per_second / times } : lane) })) as Config['belts'],
    } };
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : 'Could not calculate rates at the setpoint.';

/**
 * What each machine has to make at the setpoint, also where that is more than it can. The engine gives no rates for a
 * setpoint above what all machines of a recipe can make together, as no clock can hold it, and there the user looks for
 * what is missing. The share of each machine grows in step with the rates of the build, so the engine is then asked at a
 * setpoint so small that any machine can make it, and its answer is multiplied. Where it gives no rates for another
 * reason, returns empty rates with the engine's reason.
 */
export async function askTargetRates(config: Config): Promise<TargetRatesAnswer> {
    const ask = async (asked: Config, times: number): Promise<{ rates: RatesByMachine; outputs: OutputsByMachine }> => {
        const list = await askEngine({ kind: 'machine-target-rates', config: asked });
        return {
            rates: new Map(list.map(({ machine_id, output_rate_per_second }) => [machine_id, output_rate_per_second * times])),
            outputs: new Map(list.map(({ machine_id, outputs }) => [
                machine_id,
                outputs.map(({ item_name, rate_per_second }) => ({ item_name, rate_per_second: rate_per_second * times })),
            ])),
        };
    };
    try {
        return { ...await ask(config, 1), error: null };
    } catch (first_error) {
        const { asked, times } = atLeastRate(config);
        if (!(times > 0) || !Number.isFinite(times)) return { rates: EMPTY, outputs: EMPTY_OUTPUTS, error: errorText(first_error) };
        try {
            return { ...await ask(asked, times), error: null };
        } catch {
            return { rates: EMPTY, outputs: EMPTY_OUTPUTS, error: errorText(first_error) };
        }
    }
}
