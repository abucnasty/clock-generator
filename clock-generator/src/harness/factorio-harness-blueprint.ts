import { itemLabel } from '../data/item-ref';
import { ItemSet, compareItems } from '../data/item-ref';
import type { ClockGeneratorTags } from '../blueprints/components';
import { encodeBlueprintFile } from '../blueprints/serde';
import type { Config } from '../config';
import type { ClockSchedule } from '../crafting/installation';
import { sharedLaneRunsOf } from '../crafting/shared-lanes/shared-lane-verdict';
import { EntityId } from '../entities/entity-id';
import { matchCopies } from '../verification/entity-copies';
import { matchRecordingToConfig } from '../verification/entity-matching';
import { blueprintWithNamedClock } from './built-clock';
import { parseRecording, Recording } from '../verification/recording';
import { recipesMaking } from './recording-output';
import { DRILLS_TAG, INSERTERS_TAG, decodeBlueprintString } from './factorio-harness-checks';
import type { GeneratedClock } from './factorio-harness-checks';
import type { BuildOptions } from './factorio-harness-server';

/**
 * A generated clock given only as a blueprint string, as `npm run record -- --clock=` takes it, with its schedule read
 * back from its combinators: the inserters each enables from its tags (ClockGeneratorTags), or, in a string from before
 * the tags, from its description ("Inserters 1, 2 for ..."); the clock is the decider described as "Clock for ..." (see
 * clockWindowCycleTicks). A clock from the generator itself comes with its schedule (BlueprintGenerationResult.schedule) and
 * needs none of this.
 */
export function clockOfBlueprintString(blueprint: string): GeneratedClock {
    const counted_ticks = clockWindowCycleTicks(blueprint);
    if (counted_ticks === null) {
        throw new Error("The clock blueprint has no clock the generator made: no decider described as \"Clock for ...\" that counts a window cycle");
    }
    const entities: { entity_number: number; player_description?: string; tags?: { clock_generator?: ClockGeneratorTags } }[] =
        decodeBlueprintString(blueprint).blueprint?.entities ?? [];
    const tagged = entities.some(entity => entity.tags?.clock_generator !== undefined);
    const inserter_combinators = entities.flatMap(entity => {
        if (tagged) {
            const inserter_ids = entity.tags?.clock_generator?.inserters ?? [];
            return inserter_ids.length > 0 ? [{ entity_number: entity.entity_number, inserter_ids }] : [];
        }
        const named = /^Inserters? ([\d, ]+) for/.exec(entity.player_description ?? "");
        return named ? [{ entity_number: entity.entity_number, inserter_ids: named[1].split(",").map(id => Number(id.trim())) }] : [];
    });
    return { blueprint, schedule: { counted_ticks, inserter_combinators } };
}



/** Config inserter ids the schedule combinators of a clock enable */
export function scheduledInserterIds(schedule: ClockSchedule): number[] {
    const ids = schedule.inserter_combinators.flatMap(it => it.inserter_ids);
    return Array.from(new Set(ids)).sort((a, b) => a - b);
}



/** Ticks a clock counts before it starts over: the game keeps the whole part of the constant, so 90.947 counts 1 to 90 */
export function clockWindowCycleOf(schedule: ClockSchedule): number {
    return Math.trunc(schedule.counted_ticks);
}



/**
 * The clock blueprint with each schedule combinator tagged with the config ids of the inserters it enables, and each
 * window combinator of drills with the config ids of those (its `clock_generator.drills` tag: the schedule lists
 * inserters only). The mod reads the tags off the ghosts it builds the clock from, to wire each combinator to its
 * inserters and drills.
 */
export function withInserterTags(clock: GeneratedClock): string {
    const file = decodeBlueprintString(clock.blueprint);
    const inserter_ids = new Map(clock.schedule.inserter_combinators.map(it => [it.entity_number, it.inserter_ids]));
    for (const entity of file.blueprint?.entities ?? []) {
        const ids = inserter_ids.get(entity.entity_number);
        if (ids !== undefined) {
            entity.tags = { ...entity.tags, [INSERTERS_TAG]: ids };
        }
        const drill_ids = scheduledDrillIdsOf(entity);
        if (drill_ids.length > 0) {
            entity.tags = { ...entity.tags, [DRILLS_TAG]: drill_ids };
        }
    }
    return encodeBlueprintFile(file);
}



/**
 * The config ids of the drills a combinator of a clock enables: its `clock_generator.drills` tag, or, in a string from
 * before the tags, its description ("Drills 1, 2 for ...")
 */
function scheduledDrillIdsOf(entity: { player_description?: string; tags?: { clock_generator?: ClockGeneratorTags } }): number[] {
    if (entity.tags?.clock_generator !== undefined) {
        return entity.tags.clock_generator.drills ?? [];
    }
    const named = /^Drills? ([\d, ]+) for/.exec(entity.player_description ?? "");
    return named ? named[1].split(",").map(id => Number(id.trim())) : [];
}



/** The clock's drills are wired by the unit numbers of the built drills (see matchBuiltDrills) */
export function assertDrillsWireable(clock: GeneratedClock, config: Config): void {
    const drill_ids = scheduledDrillIds(clock.blueprint);
    const config_ids = (config.drills?.configs ?? []).map(drill => drill.id);
    const unknown = drill_ids.filter(id => !config_ids.includes(id));
    if (unknown.length > 0) {
        throw new Error(`The clock enables drills ${drill_ids.join(", ")} and the config has drills ${config_ids.join(", ") || "none"}`);
    }
}



/** Config drill ids the window combinators of a clock blueprint enable */
export function scheduledDrillIds(blueprint: string): number[] {
    const entities: { player_description?: string; tags?: { clock_generator?: ClockGeneratorTags } }[] = decodeBlueprintString(blueprint).blueprint?.entities ?? [];
    return Array.from(new Set(entities.flatMap(scheduledDrillIdsOf))).sort((a, b) => a - b);
}



/** A part copy of the config: the entities it holds (as `EntityId` names them) and the share of a whole copy's output it is held to */
export interface PartCopy {
    ids: ReadonlySet<string>;
    share: number;
}



/**
 * The part copies of the config, as the generator lays them out on the lanes its copies share (`sharedLaneRunsOf`, one for
 * each way it lays them out that gives another part): where `copies` has a fraction, the upstream share of the takers of
 * each shared lane, rounded up for each taker, with the machines they feed, the inserters that feed those and the
 * inserters that take their results. None for a whole number of copies or a config whose copies share no lane.
 *
 * Its share is the generator's rule for a part copy's machine (shared-lane-verdict.ts, `machineShareOf`): a machine is held to
 * its whole target times the share of its takers (the inserters that take from it) that the part copy holds; the part copy's
 * output is that of its final machines (those making the target item), against all the final machines of a whole copy. Here a
 * taker counts as one, where the generator weighs each by what it moves in the output cycle: the same where a final machine's
 * takers move alike (one output inserter a machine, as in every build of copies recorded so far).
 */
export function partCopiesOf(config: Config): PartCopy[] {
    const fraction = config.setpoint.copies - Math.floor(config.setpoint.copies);
    if (fraction < FRACTION_EPSILON) return [];
    const parts = new Map<string, ReadonlySet<string>>();
    for (const reading of sharedLaneRunsOf(config).readings) {
        for (const layout of reading.layouts) {
            const part = layout.copies.later.find((later): later is ReadonlySet<string> => later !== "whole");
            if (part) parts.set(JSON.stringify([...part].sort()), part);
        }
    }
    const finals = config.machines.filter(machine => recipesMaking(config, config.setpoint.item).has(machine.recipe.name));
    const inserter_ids = config.inserters.map((inserter, index) => ({ inserter, id: EntityId.forInserter(inserter.id ?? index + 1).id }));
    return Array.from(parts.values()).map(ids => {
        const held = finals.filter(machine => ids.has(EntityId.forMachine(machine.id).id)).map(machine => {
            const takers = inserter_ids.filter(({ inserter }) => inserter.source.type === "machine" && inserter.source.id === machine.id);
            return takers.length === 0 ? 1 : takers.filter(({ id }) => ids.has(id)).length / takers.length;
        });
        return { ids, share: held.reduce((sum, share) => sum + share, 0) / finals.length };
    });
}



/** A fraction of copies smaller than this is none: `copies` is read as a float */
const FRACTION_EPSILON = 1e-9;



/**
 * The build as a recording without samples, matched to the config by structure, as a recording is: as one copy of the
 * config, whatever else the build holds, unless the test names the copies the build holds (see HarnessOptions.copies),
 * which are then found and counted. A count with a fraction is that many whole copies and one part copy of the config
 * (`partCopiesOf`), which comes last in `copies`.
 */
function matchBuild(described: any, config: Config, named_copies?: number) {
    const as_recording = parseRecording({
        format: "clock-generator-recording",
        version: 1,
        start_game_tick: 0,
        sample_count: 0,
        config: described.config,
        inserters: Object.values<any>(described.inserters).map(inserter => ({
            ...inserter,
            samples: { held_count: [], held_item: [], status: [] },
        })),
        machines: Object.values<any>(described.machines).map(machine => ({
            ...machine,
            samples: { status: [], crafting_progress: [], bonus_progress: [], products_finished: [], inputs: {}, outputs: {} },
        })),
    });
    if (named_copies === undefined) {
        const match = matchRecordingToConfig(as_recording, config);
        return { as_recording, match, copies: [match], part: null };
    }
    const whole = Math.floor(named_copies + FRACTION_EPSILON);
    if (named_copies - whole < FRACTION_EPSILON) {
        const { copies, merged } = matchCopies(as_recording, config);
        if (copies.length !== named_copies) {
            throw new Error(`The test says the build holds the config ${named_copies} time${named_copies === 1 ? "" : "s"}, and the build holds it ${copies.length}: `
                + "a copy is a group of machines that inserters move items between, with a machine for every machine of the config");
        }
        return { as_recording, match: merged, copies, part: null };
    }
    const configured = config.setpoint.copies;
    if (Math.abs((named_copies - whole) - (configured - Math.floor(configured))) > FRACTION_EPSILON) {
        throw new Error(`The test says the build holds the config ${named_copies} times, and the config's copies are ${configured}: `
            + "a part copy is the fraction of a copy the config's copies have");
    }
    const parts = partCopiesOf(config);
    if (parts.length === 0) {
        throw new Error(`The test says the build holds the config ${named_copies} times, and the config has no part copy: its copies share no lane`);
    }
    const found = matchCopies(as_recording, config, parts.map(part => part.ids));
    const recipes = new Set(config.machines.map(machine => machine.recipe.name));
    const others = (found.others ?? []).filter(group => group.machines.some(machine => recipes.has(machine.recipe)));
    const part_count = found.parts!.length;
    if (found.copies.length !== whole || part_count !== 1) {
        const numbers = (ids: ReadonlySet<string>, of: (id: number) => EntityId, count: number) =>
            Array.from({ length: count }, (_, index) => index + 1).filter(id => ids.has(of(id).id)).join(", ");
        const ofPart = (ids: ReadonlySet<string>) => `machines ${numbers(ids, id => EntityId.forMachine(id), Math.max(0, ...config.machines.map(machine => machine.id)))}; `
            + `inserters ${numbers(ids, id => EntityId.forInserter(id), config.inserters.length)}`;
        throw new Error(`The test says the build holds the config ${named_copies} times: ${whole} whole copies and one part copy (${parts.map(part => ofPart(part.ids)).join(" or ")}). `
            + `It found ${found.copies.length} whole copies and ${part_count === 0 ? "no part copy" : `${part_count} part copies`}`
            + (others.length > 0 ? `, and ${others.length} group${others.length === 1 ? "" : "s"} of the config's recipes that ${others.length === 1 ? "is" : "are"} neither: `
                + others.map(group => `${group.machines.length} machines: ${group.machines.map(machine => machine.recipe).sort().join(", ")}`).join("; ") : ""));
    }
    const part = parts.find(it => it.ids === found.parts![0].ids)!;
    return { as_recording, match: found.merged, copies: [...found.copies, found.parts![0].match], part: { index: whole, ...part } };
}



/**
 * Ticks the clock of a blueprint counts before it starts over (its window cycle), which is what the recorder cuts a recording into; null
 * when the blueprint has no clock the generator made or its counter is not one this reads. The clock is the decider
 * described as "Clock for...", which counts while its signal is under a constant: from 1 when something adds the 1
 * for it (a constant combinator next to it, or an else output), from 0 as clocks made did.
 */
export function clockWindowCycleTicks(blueprint: string): number | null {
    let entities: any[];
    try {
        entities = decodeBlueprintString(blueprint).blueprint?.entities ?? [];
    } catch {
        return null;
    }
    const clock = entities.find(entity => entity.name === "decider-combinator" && /^Clock for/.test(entity.player_description ?? ""));
    const conditions = clock?.control_behavior?.decider_conditions;
    const counted = conditions?.conditions?.[0];
    if (!counted || (counted.comparator ?? "<") !== "<" || typeof counted.constant !== "number") {
        return null;
    }
    // the game keeps whole numbers: a constant of 90.947 is read as 90
    const limit = Math.trunc(counted.constant);
    const counts_from_one = entities.some(entity => entity.name === "constant-combinator") || (conditions.else_outputs ?? []).length > 0;
    const window_cycle_ticks = counts_from_one ? limit : limit + 1;
    return window_cycle_ticks > 0 ? window_cycle_ticks : null;
}



/**
 * The same for a build the test says holds the config more than once (see matchCopies; refused when the count differs):
 * per copy, the unit number of the built inserter behind each config inserter id, the copies in the order of their lowest
 * machine ids. Without the count the build is one copy and anything beyond the config is left for buildPartsMissingFromConfig.
 */
export function matchBuiltCopies(described: any, config: Config, named_copies?: number): Map<number, number>[] {
    return builtCopies(described, config, named_copies).inserters;
}



/**
 * The copies of the build as matchBuiltCopies finds them, and the part copy among them where the count has a fraction: its
 * place (the last), the config entities it holds and the share of a whole copy's output it is held to (`partCopiesOf`)
 */
export function builtCopies(described: any, config: Config, named_copies?: number): { inserters: Map<number, number>[]; part: (PartCopy & { index: number }) | null } {
    const { as_recording, copies, part } = matchBuild(described, config, named_copies);
    return { part, inserters: copies.map(match => {
        const unit_numbers = new Map<number, number>();
        for (const inserter of as_recording.inserters) {
            const config_id = match.inserters.get(inserter.id);
            if (config_id !== undefined && inserter.unit_number !== undefined) {
                unit_numbers.set(config_id, inserter.unit_number);
            }
        }
        return unit_numbers;
    }) };
}



/**
 * Per copy, the unit number of the built drill behind each config drill id: a config drill is the one whose target is
 * what the built drill drops into, a machine matched to the config's or a chest (a car, a cargo wagon, a rocket silo)
 * that a matched inserter of the copy moves items of.
 */
export function matchBuiltDrills(described: any, config: Config, named_copies?: number): Map<number, number>[] {
    const { as_recording, copies } = matchBuild(described, config, named_copies);
    return copies.map(match => {
        const chests = matchedChests(as_recording, config, match);
        const unit_numbers = new Map<number, number>();
        for (const drill of Object.values<any>(described.drills ?? {})) {
            const target = drill.target as { type: string; id: number } | undefined;
            const target_id = target?.type === "machine" ? match.machines.get(target.id)
                : target?.type === "chest" ? chests.get(target.id) : undefined;
            const configured = (config.drills?.configs ?? []).find(it => it.target.type === target?.type && it.target.id === target_id);
            if (configured !== undefined && drill.unit_number !== undefined) {
                unit_numbers.set(configured.id, drill.unit_number);
            }
        }
        return unit_numbers;
    });
}



/**
 * Where the drills of a trial build stand, by the config drill id each is matched to (the drills of every copy in a list), from the
 * middle of the blueprint. A staged start builds the blueprint again after the trial build, so the trial's unit numbers are no
 * longer the drills of the build: the drills stand where they stood, and the mod finds them there. A build with more than one mining
 * drill is refused when a drill the clock enables is matched to none; a build with one needs no match, the mod wires its one drill.
 */
export function stagedDrillPositions(described: any, config: Config, scheduled: number[], origin: { x: number; y: number }, named_copies?: number): Record<string, { x: number; y: number }[]> {
    const stands_at = new Map<number, { x: number; y: number }>(Object.values<any>(described.movers?.drills ?? {}).map(it => [it.unit_number, it.position]));
    const copies = matchBuiltDrills(described, config, named_copies);
    const missing = copies.flatMap(unit_numbers => scheduled.filter(id => !unit_numbers.has(id)));
    if (missing.length > 0 && stands_at.size > 1) {
        throw new Error(`The clock names drills ${Array.from(new Set(missing)).sort((a, b) => a - b).join(", ")} of the config, which match no drill of the build (${stands_at.size} mining drills)`);
    }
    const positions: Record<string, { x: number; y: number }[]> = {};
    for (const unit_numbers of copies) {
        for (const [config_id, unit_number] of unit_numbers) {
            const at = stands_at.get(unit_number);
            if (at !== undefined) {
                (positions[config_id] ??= []).push({ x: at.x - origin.x, y: at.y - origin.y });
            }
        }
    }
    return positions;
}



/**
 * The config chest behind each chest of the build that a matched inserter of the copy takes from or drops into, where
 * the config has one chest of its type. The inserters' match keys a chest end by "chest" and does not tell chests apart,
 * so two chests of one type in the config cannot be told apart and are left out (a drill into either is then refused).
 */
function matchedChests(recording: Recording, config: Config, match: { inserters: Map<number, number> }): Map<number, number> {
    const recorded_types = new Map(((recording.config.chests ?? []) as { id: number; type: string }[]).map(chest => [chest.id, chest.type]));
    const chests = new Map<number, number>();
    for (const inserter of recording.inserters) {
        if (!match.inserters.has(inserter.id)) continue;
        for (const end of [inserter.source, inserter.sink]) {
            const of_type = (config.chests ?? []).filter(chest => end.type === "chest" && chest.type === recorded_types.get(end.id));
            if (of_type.length === 1) {
                chests.set(end.id, of_type[0].id);
            }
        }
    }
    return chests;
}



/**
 * What the mod is told of the inserters a clock enables: per config id the unit number of its inserter, a list of them where
 * the build has copies; an inserter that a part copy does not hold is in the lists of the whole copies only
 */
export function clockInserters(copies: Map<number, number>[]): Record<string, number | number[]> {
    if (copies.length === 1) {
        return Object.fromEntries(copies[0]);
    }
    const ids = new Set(copies.flatMap(copy => Array.from(copy.keys())));
    return Object.fromEntries(Array.from(ids).map(id => [id, copies.flatMap(copy => copy.has(id) ? [copy.get(id)!] : [])]));
}



/** Something of the build that moves items of a machine of the config and that the config does not have */
interface BuildPartMissingFromConfig {
    kind: "inserter" | "machine" | "loader";
    /** For an error message */
    description: string;
    /** An inserter that takes from a belt: it is matched by what lay on its belt, so it may be an inserter of the config after all */
    takes_from_belt: boolean;
}



const BELT_ENTITY_TYPES = new Set(["transport-belt", "underground-belt", "splitter", "loader", "loader-1x1", "lane-splitter", "linked-belt"]);



/**
 * What the build has on the machines of the config that the config does not have. A clock made from the config knows
 * nothing of these, so the recording would not be of the clock:
 * - an inserter that takes from or drops into a machine of the config and is no inserter of the config, whatever is at
 *   its other end (a chest, a machine outside the config, a heating tower, the ground): wired to no clock it runs
 *   free, and a third output inserter that does empties the machine the clock means to hold back;
 * - a machine with a recipe of the config beyond the machines the config has of it;
 * - a loader on a machine of the config, which moves items like an inserter that is always enabled.
 * Inserters between belts and chests only, such as the ones that feed a scaffold's belt, and machines with other
 * recipes are the scaffold's own and not the config's business.
 * So is a group of machines outside the config that inserters join to each other, when it holds a machine with a recipe
 * the config does not have and no inserter joins it to a machine of the config: it makes something else beside the copies
 * (furnaces and a gear assembler that feed a foundry, say), and nothing of it moves items of the config's machines. A group
 * of the config's recipes alone, a whole copy more than the config has among them, cannot be told from a copy that no clock
 * holds, and is refused.
 */
export function buildPartsMissingFromConfig(described: any, config: Config, named_copies?: number): BuildPartMissingFromConfig[] {
    if (described.movers === undefined) {
        throw new Error("The recorder mod did not list the build's inserters and loaders (movers): it is older than this harness");
    }
    const { as_recording, match, copies } = matchBuild(described, config, named_copies);
    const recipeOf = (config_id: number | undefined) => config.machines.find(machine => machine.id === config_id)?.recipe.name;
    /** unit number of a built machine -> the config machine it is */
    const config_machines = new Map<number, number>();
    /** unit number of a built machine that is no machine of the config -> its recipe */
    const other_machines = new Map<number, string>();
    for (const machine of as_recording.machines) {
        if (machine.unit_number === undefined) {
            continue;
        }
        const config_id = match.machines.get(machine.id);
        if (config_id !== undefined) {
            config_machines.set(machine.unit_number, config_id);
        } else {
            other_machines.set(machine.unit_number, machine.recipe);
        }
    }
    const unit = (unit_number: number | undefined) => unit_number !== undefined ? ` (unit ${unit_number})` : "";
    type End = { unit_number?: number; type?: string; name?: string } | undefined;
    const onConfigMachine = (end: End) => end?.unit_number !== undefined && config_machines.has(end.unit_number);
    const endText = (end: End): string => {
        if (!end) {
            return "nothing (the ground)";
        }
        if (onConfigMachine(end)) {
            const config_id = config_machines.get(end.unit_number!);
            return `machine ${config_id} (${recipeOf(config_id)})`;
        }
        const recipe = end.unit_number !== undefined ? other_machines.get(end.unit_number) : undefined;
        return recipe !== undefined ? `${end.name} making ${recipe}, which is no machine of the config` : `${end.name ?? end.type ?? "an entity"}`;
    };

    const missing: BuildPartMissingFromConfig[] = [];
    const config_recipes = new Set(config.machines.map(machine => machine.recipe.name));
    const builds_own = machinesOfBuildOwnGroups(Object.values<any>(described.movers.inserters ?? {}), config_machines, other_machines, config_recipes);
    for (const machine of as_recording.machines) {
        if (!match.machines.has(machine.id) && config_recipes.has(machine.recipe) && !(machine.unit_number !== undefined && builds_own.has(machine.unit_number))) {
            const configured = config.machines.filter(it => it.recipe.name === machine.recipe).length;
            missing.push({
                kind: "machine",
                description: `${machine.name} making ${machine.recipe}${unit(machine.unit_number)}, beyond the ${configured}${copies.length > 1 ? ` in each of its ${copies.length} copies` : ""} the config has of that recipe`,
                takes_from_belt: false,
            });
        }
    }

    const matched_inserters = new Set(as_recording.inserters
        .filter(inserter => match.inserters.has(inserter.id) && inserter.unit_number !== undefined)
        .map(inserter => inserter.unit_number));
    for (const inserter of Object.values<any>(described.movers.inserters ?? {})) {
        if ((onConfigMachine(inserter.pickup) || onConfigMachine(inserter.drop)) && !matched_inserters.has(inserter.unit_number)) {
            missing.push({
                kind: "inserter",
                description: `${inserter.name} ${endText(inserter.pickup)} -> ${endText(inserter.drop)}${unit(inserter.unit_number)}`,
                takes_from_belt: BELT_ENTITY_TYPES.has(inserter.pickup?.type),
            });
        }
    }
    for (const loader of Object.values<any>(described.movers.loaders ?? {})) {
        if (onConfigMachine(loader.container)) {
            missing.push({
                kind: "loader",
                description: `${loader.name} ${loader.loader_type === "output" ? "emptying" : "filling"} ${endText(loader.container)}${unit(loader.unit_number)}`,
                takes_from_belt: false,
            });
        }
    }
    return missing;
}



/**
 * Unit numbers of the machines outside the config that are the build's own (see buildPartsMissingFromConfig): the groups of
 * them that inserters join machine to machine, where a group holds a recipe the config does not have and no inserter joins
 * one of its machines to a machine of the config
 */
function machinesOfBuildOwnGroups(
    inserters: { pickup?: { unit_number?: number }; drop?: { unit_number?: number } }[],
    config_machines: Map<number, number>,
    other_machines: Map<number, string>,
    config_recipes: Set<string>,
): Set<number> {
    const group_of = new Map<number, number>(Array.from(other_machines.keys()).map(unit_number => [unit_number, unit_number]));
    const root = (unit_number: number): number => {
        let at = unit_number;
        while (group_of.get(at) !== at) at = group_of.get(at)!;
        return at;
    };
    const joined_to_config = new Set<number>();
    for (const { pickup, drop } of inserters) {
        const ends = [pickup?.unit_number, drop?.unit_number];
        const [a, b] = ends.map(unit_number => unit_number !== undefined && other_machines.has(unit_number) ? unit_number : undefined);
        if (a !== undefined && b !== undefined) {
            group_of.set(root(a), root(b));
        }
        const to_config = ends.some(unit_number => unit_number !== undefined && config_machines.has(unit_number));
        for (const end of [a, b]) {
            if (end !== undefined && to_config) joined_to_config.add(end);
        }
    }
    const groups = new Map<number, { machines: number[]; own_recipe: boolean; joined: boolean }>();
    for (const [unit_number, recipe] of other_machines) {
        const group = groups.get(root(unit_number)) ?? { machines: [], own_recipe: false, joined: false };
        group.machines.push(unit_number);
        group.own_recipe ||= recipe !== undefined && recipe !== "" && !config_recipes.has(recipe);
        group.joined ||= joined_to_config.has(unit_number);
        groups.set(root(unit_number), group);
    }
    return new Set(Array.from(groups.values()).filter(group => group.own_recipe && !group.joined).flatMap(group => group.machines));
}



/** The error for a build with parts the config does not have */
export function missingFromConfigMessage(missing: BuildPartMissingFromConfig[]): string {
    return `The build has ${missing.length} part(s) on machines of the config that the config does not have: `
        + `${missing.map(it => it.description).join("; ")}. No clock made from the config holds them, so the recording would not be of the clock. `
        + "Add them to the config or take them out of the build."
        + (missing.some(it => it.takes_from_belt)
            ? " An inserter that takes from a belt is matched by what lies on its belt when the build is matched: if it is an inserter of the "
            + "config, a lane was empty or held something else then, and a longer warm-up may help."
            : "");
}



/** Throws when the build cannot be recorded as asked. Nothing of the game is needed to tell */
/** The resource to put under the blueprint's drills: as asked, else the one the config's drills mine */
export function drillResourceOf(options: Pick<BuildOptions, "drill_resource" | "config">): string | undefined {
    if (options.drill_resource !== undefined) {
        return options.drill_resource;
    }
    const mined = new ItemSet((options.config?.drills?.configs ?? []).map(drill => drill.mined_item_name));
    if (mined.size > 1) {
        throw new Error(`The config's drills mine ${Array.from(mined).sort(compareItems).map(item => itemLabel(item)).join(", ")}: the harness puts one resource under its drills, so pass drill_resource`);
    }
    return mined.size === 1 ? Array.from(mined)[0].name : undefined;
}



/**
 * The blueprint a staged start builds: the build as the test gave it, with the clock it came with named when the test names it
 * (`built_clock`), so the game finds that clock as it finds a generated one and removes it with the combinators and wires that hang on it
 */
function stagedBlueprint(options: BuildOptions): string {
    return options.built_clock ? blueprintWithNamedClock(options.blueprint, options.built_clock) : options.blueprint;
}



/**
 * Whether the inserters the removed clock held run free until the clock that replaces it is wired. A clock built by hand gates its
 * inserters with a condition that holds only while its signal is on the wire: left without it they would wait for a signal that never
 * comes, so the machines they feed would have no recipe or ingredients when the build is matched. The warm-up path frees them the same way.
 */
function freesHandMadeClock(options: BuildOptions): boolean {
    return options.built_clock !== undefined && options.clock !== undefined;
}



/** What the game is asked to build for the trial build of a staged start, which tells which built inserter is which */
export function trialBuildJob(options: BuildOptions) {
    return {
        blueprint: stagedBlueprint(options),
        surface: options.surface,
        position: options.position,
        clock: "remove",
        free_warmup: freesHandMadeClock(options),
        warmup_ticks: options.staged_start?.trial_build_ticks ?? 900,
        speed: options.game_speed,
        drill_resource: drillResourceOf(options),
    };
}



/** What the game is asked to build for the first stage of a staged start: all but the inserters of the cell, in the place the trial build stood in */
export function firstStageJob(options: BuildOptions, position: BuildOptions["position"], drill_positions?: Record<string, { x: number; y: number }[]>) {
    const staged = options.staged_start!;
    const replaces_clock = options.clock !== undefined || options.unclocked;
    return {
        blueprint: stagedBlueprint(options),
        surface: options.surface,
        position,
        clock: replaces_clock ? "remove" : "keep",
        free_warmup: freesHandMadeClock(options),
        speed: options.game_speed,
        drill_resource: drillResourceOf(options),
        staged: { saturation_ticks: staged.saturation_ticks, cap_ticks: staged.saturation_cap_ticks },
        // the backpressure start: a drill the clock gives a window to depends on a clocked entity, so it stands still until the fill (the lock is on,
        // the clock wired), and the machine it drops into is empty at the opening like one that only windowed inserters fill
        ...(staged.backpressure && drill_positions && { hold_drills: drill_positions }),
    };
}
