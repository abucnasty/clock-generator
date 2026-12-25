import type { Config } from "../../config/schema";

export const TAKT_WITNESS_MAKER = "takt-witness";
export const TAKT_WITNESS_LABEL = "Takt Batches with timed outputs";

export function taktWitnessEligible(
    config: Pick<Config, "setpoint" | "overrides">,
    request: { shared_windows?: boolean; is_fluid_setpoint?: true } = {},
): boolean {
    return config.setpoint.counts !== "destroyed" && request.is_fluid_setpoint !== true
        && request.shared_windows !== true && config.overrides?.derive_clock_windows !== true
        && config.overrides?.terminal_swing_count === undefined;
}

/** Decide at the end of whole-build generation, using only the combined shipped listings. */
export function taktWitnessTaskOf(
    config: Parameters<typeof taktWitnessEligible>[0],
    alternatives: readonly { assessment: { holds: boolean } }[],
    request?: Parameters<typeof taktWitnessEligible>[1],
) {
    return alternatives.some(clock => clock.assessment.holds) || !taktWitnessEligible(config, request)
        ? null : { id: TAKT_WITNESS_MAKER, label: TAKT_WITNESS_LABEL, only_when_needed: false as const };
}
