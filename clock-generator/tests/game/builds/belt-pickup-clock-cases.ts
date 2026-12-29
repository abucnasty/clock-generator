/**
 * The belt pickup fixtures (`pickup-clock-speed-coverage.ts`) whose record job (`pickup-<name>`) has a
 * per-job check beside the in-game recording of its clock. For the other turbo fixtures, belt-pickup-clock-mechanics.test.ts
 * compares recorded figures with the simulator's without generating a clock.
 * For the different-items family, tests/core/replays/pickup-clock-cold-start-mechanics.test.ts rebuilds clocks from
 * stored windows. The local pickup-clock-cold-start-mechanics.test.ts compares the recorded hash with the fixture's
 * pin for runs that start on the selected clock. Each case below takes a path through the generator that no sample takes.
 */
export const BELT_PICKUP_GENERATED: ReadonlyMap<string, string> = new Map([
    ["electromagnetic-turbo-straight-belt-moving", "ordinary clock for a moving belt (planned-belt-slack), the default of the fast tiers"],
    ["electromagnetic-turbo-underground-entrance-backed", "ordinary clock for a backed-up belt (planned-belt-slack)"],
    ["same-item-turbo-straight-belt-moving", "the same-item fixture on its straight-belt config (both lanes carry the item)"],
]);
