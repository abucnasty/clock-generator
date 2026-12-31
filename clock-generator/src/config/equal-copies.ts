import { convertPlacedUnits, convertRepeatedUnits } from './repeated-unit-conversion';
import type { Config } from './schema';

/** One of the equal copies of a build, for a clock that is planned on it and then judged on the whole build (`equalCopiesOf`) */
export interface EqualCopies {
    count: number;
    one_copy: Config;
    /** Each entity of the one copy ("inserter:3", "belt:1") with its partner in every copy by its key in the build, the kept copy's first */
    partners: Record<string, string[]>;
}

/**
 * The equal copies of a build that is written out one by one, paired loosely: units that differ in what the check of the whole
 * build judges are copies here too (`LOOSE_DIFFERENCES` in repeated-unit-conversion.ts, machine and drill speeds, which output belt
 * they share). The one copy has the slowest machine and drill of each set of partners, and leaves out the output lines and the
 * flow of the belts. It keeps the spacing that the conversion measures from the places of the copies, never a stated one: that
 * shapes only the proposal, and the check of the whole build judges it. The one copy proposes a clock and proves nothing: what
 * can be planned as copies is `planRepeatedUnitConversion`'s to say.
 */
export function equalCopiesOf(given: Config): EqualCopies | null {
    if (given.setpoint.copies !== 1) return null;
    const { output_lines: _lines, ...rest } = given;
    const whole: Config = { ...rest, belts: given.belts.map(belt => {
        const { flow_direction: _flow, ...still } = belt;
        return still as typeof belt;
    }) };
    const plan = copiesPlanOf(whole);
    if (plan === null) return null;
    const { candidate, partners } = plan;
    const slowest = <T extends object>(kind: 'machine' | 'drill', rows: readonly (T & { id: number })[], speedOf: (row: T) => number, id: number): number =>
        Math.min(...rows.filter(row => partners[`${kind}:${id}`].includes(`${kind}:${row.id}`)).map(speedOf));
    const drills = given.drills?.configs ?? [];
    return { count: plan.split, partners, one_copy: { ...candidate,
        machines: candidate.machines.map(row => ({ ...row, crafting_speed: slowest('machine', given.machines, it => it.crafting_speed, row.id) })),
        ...(candidate.drills && { drills: { ...candidate.drills,
            configs: candidate.drills.configs.map(row => ({ ...row, speed_bonus: slowest('drill', drills, it => it.speed_bonus, row.id) })) } }) } };
}

/** The copies that the order of the rows shows. The places and joins only add: copies where the rows show none, or a gap where they show none */
function copiesPlanOf(whole: Config) {
    const listed = convertRepeatedUnits(whole, {}, 'loose');
    if (listed.kind === 'available' && listed.candidate.setpoint.copy_offset !== undefined) return listed;
    const placed = convertPlacedUnits(whole);
    if (listed.kind === 'unavailable') return placed;
    return placed?.candidate.setpoint.copy_offset !== undefined && placed.split >= listed.split ? placed : listed;
}
