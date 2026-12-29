import { sameItem } from '../data/item-ref';
import { Belt } from '../entities/belt';
import { beltDropSize, Entity, EntityId, handSizeFor, inserterKindOf } from '../entities';
import { createEntityRegistryFromConfig } from '../crafting/sequence/config-registry';
import { sharedLaneRunsOf } from '../crafting/shared-lanes/shared-lane-layout';
import { copySpacingOf, outputBeltGeometry, STRAIGHT_TILE } from './output-belt';
import { dropSpotOn } from '../entities/belt/join/join-rules';
import type { Config } from './schema';
import { beltNameInText, inserterNameInText, insertersInSentence, NO_BUILD, theName, type BuildToName } from '../crafting/names/entity-name';
import { plannedOutputLinesOf } from './output-lines-plan';

// ============================================================================
// Where the drops of output inserters land on a shared belt
// ============================================================================
//
// The output inserters of a build, with the copies of it, can drop onto one stretch of belt. A hand of a stack
// inserter takes a stretch of the lane (a quarter tile for each stack of it) and lands where the belt has room:
// where items already lie it waits until they have moved on. The simulator's lane model (LaneTraffic) says how a hand
// lands; this module asks it of the hands of all the copies together, which a config of one unit does not do.
//
// Seen from the moving belt a hand that starts at tick t at place p (tiles downstream along the row of its inserters)
// lies at (p - v t) mod L, with v the tiles the belt moves in a tick and L = v P the tiles it moves in a window cycle. Two
// hands can only wait for each other when their stretches overlap there. Not every overlap makes a hand wait: the game takes
// a stack that leaves less than its room to the one behind it. So for hands that overlap the replay of the lane model says
// whether they fit and how long a hand waits. In drop-spacing.test.ts an independent replay moves the stacks
// one tick at a time using the rule recorded in the game. It times the last stack of each hand with and without the other hands.
//
// Taken from the config: the places and facings of the inserters, the way the belt runs at the drop
// and `setpoint.copy_offset`. Taken from the clock: the ticks at which each inserter starts a hand.
// Nothing here changes a clock or its ranking.
//
// Where the config states its output belt (`output_belt`), the drops of its output inserters are those the section states:
// a copy whose output inserter side-loads is left to the merge (the run of the copies moves it on the output belt), and each
// stated drop is a hand of its copy on the line of its stretch and lane, at its tile, once: those lines are not repeated
// by `copy_offset`. A part copy (copies with a fraction) holds the inserters the shared-lane model gives it
// (`sharedLaneRunsOf`); where that model gives several part copies, a line fits only when it fits with each.

/** The text added to the insight: the check follows no bend of the belt */
export const DROP_SPACING_STRAIGHT_BELT = "The belt is taken to run straight past these inserters.";


/** The text said where drops are left out of the check: the ones marked as side-loaded */
export const DROP_SPACING_UNCHECKED = "Drops that are side-loaded or go through a splitter are not checked here.";


/**
 * The text added to the insight for lines of the drops `output_belt` states, in place of the one about a straight belt: what was judged,
 * which is the hands of each stretch and lane on their own
 */
export const DROP_SPACING_STATED_LANES = "Each stretch and lane of the output belt is judged on its own, with the place of each hand measured along its lane from the output belt: "
    + "items that come from stretches upstream are not counted.";


/** The text said wherever copies share a belt: the config describes one copy and the check repeats it */
export const DROP_SPACING_COPIES_ALIKE = "This assumes every copy drops onto the belt the way this one does.";


export const EPSILON = 1e-9;

export const QUARTER_TILE = 0.25;

/** The most window cycles a replay runs, and the window cycles it runs after the lane is full of the line's hands */
export const MAX_REPLAY_WINDOW_CYCLES = 60;

export const SETTLE_WINDOW_CYCLES = 4;


/** A cardinal direction of the game: 0 north, 4 east, 8 south, 12 west */
export type Cardinal = 0 | 4 | 8 | 12;

const cardinal = (direction: number | undefined): Cardinal | null =>
    direction === 0 || direction === 4 || direction === 8 || direction === 12 ? direction : null;


/** One output inserter of a line, before any clock */
interface LineInserter {
    id: number;
    /** Where it stands along the line, in tiles of the exported coordinates; on a line of stated drops, tiles downstream along the stretch */
    along: number;
    /** Items a hand of it holds, and the stacks of the lane they make */
    stacks: number;
    /** On a line of stated drops: the copy whose drop this is, from 0 (the config's own) */
    copy?: number;
    /** Whether its drop is at a spot of the config (`sink.drop`): the run puts the hands of one copy's such inserters on one lane */
    at_spot: boolean;
}


/** The output inserters that drop onto one stretch of one lane of a belt: the same side, the same row */
export interface DropLine {
    belt_id: number;
    /** The side the inserters drop on, as the direction they face (the side they take from) */
    facing: Cardinal;
    axis: "x" | "y";
    /** +1 when the belt runs toward larger coordinates along the axis, -1 toward smaller, null when it is not known */
    flow: 1 | -1 | null;
    inserters: LineInserter[];
    /** Tiles the belt moves in a tick */
    tiles_per_tick: number;
    /** Items in a hand, and in a stack that its inserter puts down on the lane (beltDropSize: one item for every inserter but the stack inserter) */
    hand: number;
    lane_stack: number;
    /**
     * Whether the line is of the drops `output_belt` states: each copy's drop once, at the tile the section gives it, with
     * the belt's flow (`flow` 1, `along` downstream). Otherwise the line is the config's own copy, repeated by `copy_offset`.
     */
    stated: boolean;
}


/** Where the next copy stands relative to a line: along it (shared), or across it (the copies have rows of their own) */
export interface CopyStep {
    along: number;
    shared: boolean;
}


export const pair = (a: number, b: number) => a - b;


export const listed = (values: readonly (string | number)[], word = "and"): string =>
    values.length <= 1 ? values.join("") : `${values.slice(0, -1).join(", ")} ${word} ${values[values.length - 1]}`;

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const tiles = (value: number) => String(Number(value.toFixed(2)));

/**
 * How the drop texts name the inserters and the belts: by their items (entity-name.ts), with their numbers always where
 * `numbered` (a note of the form); by their numbers with `NO_NAMES`
 */
export interface DropNames {
    build: BuildToName;
    numbered: boolean;
}


/** No names: the inserters and belts by their numbers */
export const NO_NAMES: DropNames = { build: NO_BUILD, numbered: false };


/** "the inserters (1 and 2) that drop grenade", "inserters 1 and 2" without names */
export const inserterWords = (ids: readonly number[], names: DropNames = NO_NAMES) =>
    insertersInSentence(ids, names.build, { numbered: names.numbered }).text;

/** "the inserter that drops grenade", "inserter 2" without names */
export const inserterWord = (id: number, names: DropNames = NO_NAMES) => theName(inserterNameInText(id, names.build, { numbered: names.numbered }));

/** "the grenade belt", "belts 1 and 2" */
export const beltWords = (ids: readonly number[], names: DropNames = NO_NAMES) => names.build === NO_BUILD
    ? (ids.length === 1 ? `belt ${ids[0]}` : `belts ${listed(ids)}`)
    : listed(ids.map(id => theName(beltNameInText(id, names.build, { numbered: names.numbered }))));


/**
 * The step from one copy to the next along a line. The copies do not share it where the next copy stands across it, or where
 * every lane of its belt states that each copy has a lane of its own (`sharing` "per_copy").
 */
export function copyStepOf(config: Config, line: Pick<DropLine, "axis" | "belt_id" | "stated">): CopyStep | null {
    const offset = config.setpoint.copy_offset;
    if (line.stated || config.setpoint.copies <= 1 || offset === undefined) return null;
    const across = line.axis === "x" ? offset.y : offset.x;
    const along = line.axis === "x" ? offset.x : offset.y;
    const per_copy = config.belts.find(belt => belt.id === line.belt_id)?.lanes.every(lane => lane.sharing === "per_copy") === true;
    return { along, shared: Math.abs(across) < EPSILON && !per_copy };
}


/**
 * The belts on which the check reads the sharing of both lanes, whatever they state: a line of straight drops that the next
 * copy stands along. None where the lines cannot be made.
 */
export function beltsReadForSharing(config: Config): ReadonlySet<number> {
    try {
        // without the belts no lane states its sharing
        return new Set(dropLines(config).filter(line => copyStepOf({ ...config, belts: [] }, line)?.shared === true).map(line => line.belt_id));
    } catch {
        return new Set();
    }
}


/** What `output_belt` states of one output inserter's drops: its copy-1 drop side-loads, and the drops of its copies onto stretches */
interface StatedDrops {
    side_loaded: boolean;
    /** Each stated drop: its copy (from 0), the key of its stretch and lane, and its place in tiles downstream along the stretch */
    drops: { copy: number; key: string; along: number }[];
}


/**
 * The drops `output_belt` states, by output inserter (by its number in the config); null where the config states no output
 * belt. A number of the section names a copy's output inserter: with k output inserters a copy (those that drop the target
 * item onto a belt that carries it, in the config's order), number n is the ((n - 1) mod k + 1)-th of copy
 * floor((n - 1) / k) + 1 (output-belt.ts). An output inserter none of whose numbers the section states has no drops.
 */
function statedDropsOf(config: Config): Map<number, StatedDrops> | null {
    if (config.output_belt === undefined) return null;
    const outputs = config.inserters.flatMap((inserter, index) => inserter.sink.type === "belt" && config.belts.some(belt =>
        belt.id === inserter.sink.id && belt.lanes.some(lane => sameItem(lane.ingredient, config.setpoint.item))) ? [inserter.id ?? index + 1] : []);
    const stated = new Map<number, StatedDrops>(outputs.map(id => [id, { side_loaded: false, drops: [] }]));
    if (outputs.length === 0) return stated;
    const geometry = outputBeltGeometry(config.output_belt, copySpacingOf(config.setpoint.copy_offset) ?? 0);
    const named = (number: number) => ({ copy: Math.floor((number - 1) / outputs.length), of: stated.get(outputs[(number - 1) % outputs.length])! });
    for (const load of geometry.side_loads) {
        if (!("side_belt_of_copy" in load.sender)) continue;
        const { copy, of } = named(load.sender.side_belt_of_copy);
        if (copy === 0) of.side_loaded = true;
    }
    for (const drop of geometry.drops) {
        const { copy, of } = named(drop.copy);
        // the place of the drop along its lane, in tiles, as if every drop tile were a straight tile with the drop in its middle. A curve and
        // a straight belt in line put it at their spot from the downstream end of the lane. An underground end keeps the start of its tile,
        // the place from before these two: saved configs state underground ends, and their checks must not change
        const tile = drop.drop_tile, end = drop.end_at[drop.lane];
        const along = tile === undefined || "underground" in tile ? end / STRAIGHT_TILE - 1 : (end - dropSpotOn(tile, drop.lane)) / STRAIGHT_TILE - 0.5;
        of.drops.push({ copy, key: `stretch ${drop.stretch} ${drop.lane}`, along });
    }
    return stated;
}


/**
 * The lines of a config: output inserters that drop straight onto a belt, with a position and a cardinal facing, grouped by
 * belt, side and row. An inserter whose drop is marked as side-loading onto another belt is left to the merge, and a
 * line with an inserter that has no position is not a line. Where the config states its output belt, an output inserter's
 * drops are those the section states: each stated drop is on the line of its stretch and lane, and a side-loaded one on none.
 */
export function dropLines(config: Config): DropLine[] {
    const registry = createEntityRegistryFromConfig(config);
    const groups = new Map<string, { line: Omit<DropLine, "inserters">; inserters: LineInserter[]; complete: boolean; flows: Set<1 | -1 | null> }>();
    // a belt with a straight drop whose place, facing or hand is not known is not checked at all: the drops of its other
    // inserters are not all there
    const unknown = new Set<number>();
    const stated = statedDropsOf(config);
    const on_lines = plannedOutputLinesOf(config)?.inserters;
    config.inserters.forEach((inserter, index) => {
        const sink = inserter.sink;
        if (sink.type !== "belt" || sink.drop_capture !== undefined) return;
        // a drop on the output lines is judged by the run of the lines, where the hands meet on them
        if (on_lines?.has(inserter.id ?? index + 1) === true) return;
        const belt = config.belts.find(it => it.id === sink.id);
        if (belt === undefined) return;
        const id = inserter.id ?? index + 1;
        const facing = cardinal(inserter.direction);
        const lane_stacks = [...new Set(belt.lanes.map(lane => lane.stack_size))];
        const entity = registry.getAll().find(it => Entity.isInserter(it) && it.entity_id.number === id);
        if (facing === null || inserter.position === undefined || entity === undefined || !Entity.isInserter(entity) || lane_stacks.length !== 1) {
            unknown.add(sink.id);
            return;
        }
        const at_spot = sink.drop !== undefined;
        const drop_stack = beltDropSize(inserterKindOf(inserter).prototype, lane_stacks[0]);
        const tiles_per_tick = 1 / Belt.ticksPerTile(Belt.fromConfig(belt).belt_speed).toDecimal();
        const axis = facing === 0 || facing === 8 ? "x" : "y";
        const of_section = stated?.get(id);
        if (of_section !== undefined) {
            const item = belt.lanes.map(lane => lane.ingredient).find(name => name !== null && entity.hand_sizes?.has(name));
            const hand = item != null ? handSizeFor(entity, item) : entity.metadata.stack_size;
            const stacks = Math.max(1, Math.ceil(hand / drop_stack));
            for (const drop of of_section.drops) {
                const key = `${sink.id}|${drop.key}`;
                const group = groups.get(key) ?? {
                    line: { belt_id: sink.id, facing, axis, flow: 1, tiles_per_tick, hand, lane_stack: drop_stack, stated: true },
                    inserters: [], complete: true, flows: new Set<1 | -1 | null>([1]),
                };
                group.inserters.push({ id, along: drop.along, stacks, copy: drop.copy, at_spot });
                groups.set(key, group);
            }
            return;
        }
        // the row of the drop tile: one tile to the side opposite the one the inserter takes from
        const step = facing === 0 || facing === 12 ? 1 : -1;
        const row = (axis === "x" ? inserter.position.y : inserter.position.x) + step;
        const key = `${sink.id}|${facing}|${row}`;
        const item = belt.lanes.map(lane => lane.ingredient).find(name => name !== null && entity.hand_sizes?.has(name));
        const hand = item != null ? handSizeFor(entity, item) : entity.metadata.stack_size;
        const direction = cardinal(sink.belt_direction);
        const along_axis = direction === null || (axis === "x" ? direction === 4 || direction === 12 : direction === 0 || direction === 8);
        const flow = direction === null ? null : axis === "x" ? (direction === 4 ? 1 : -1) : (direction === 8 ? 1 : -1);
        const group = groups.get(key) ?? {
            line: { belt_id: sink.id, facing, axis, flow: null, tiles_per_tick, hand, lane_stack: drop_stack, stated: false },
            inserters: [], complete: true, flows: new Set<1 | -1 | null>(),
        };
        if (!along_axis) group.complete = false;
        group.flows.add(flow);
        group.inserters.push({ id, along: axis === "x" ? inserter.position.x : inserter.position.y, stacks: Math.max(1, Math.ceil(hand / drop_stack)), at_spot });
        groups.set(key, group);
    });
    const lines: DropLine[] = [];
    for (const group of groups.values()) {
        if (!group.complete || unknown.has(group.line.belt_id) || group.flows.size !== 1) continue;
        lines.push({ ...group.line, flow: [...group.flows][0], inserters: group.inserters.sort((a, b) => a.id - b.id || (a.copy ?? 0) - (b.copy ?? 0)) });
    }
    return lines.sort((a, b) => a.inserters[0].id - b.inserters[0].id);
}


/**
 * The output inserters whose drop onto a belt is marked as side-loaded, or whose copy-1 drop `output_belt` states as a side
 * load: the merge decides where those land, and the check does not cover them
 */
export function uncheckedDrops(config: Config): number[] {
    const stated = statedDropsOf(config);
    // the output lines judge their drops in the run: those are not left out of a check
    const on_lines = plannedOutputLinesOf(config)?.inserters;
    return config.inserters.flatMap((inserter, index) => {
        const id = inserter.id ?? index + 1;
        if (on_lines?.has(id) === true) return [];
        return inserter.sink.type === "belt" && (inserter.sink.drop_capture !== undefined || stated?.get(id)?.side_loaded === true) ? [id] : [];
    });
}


/**
 * The output inserters of lines the check cannot judge because the copies have a fraction and the shared-lane model gives no part
 * copy: it cannot tell which inserters the part copy holds. Rounding the copies up is barred, so these lines are not checked.
 */
export function partUncheckedOf(config: Config, lines: readonly DropLine[]): number[] {
    const copies = config.setpoint.copies;
    if (Number.isInteger(copies)) return [];
    const ids = lines.flatMap(line => {
        const step = copyStepOf(config, line);
        if (copies > 1 && step === null && !line.stated) return [];
        return partsFor(config, line, step).length === 0 ? line.inserters.map(inserter => inserter.id) : [];
    });
    return [...new Set(ids)].sort(pair);
}


/** The text said of those lines: "The drops of inserters 1 and 3 are not checked here: ..." */
export function partUncheckedText(ids: readonly number[], names: DropNames = NO_NAMES): string {
    return `The drops of ${inserterWords(ids, names)} are not checked here: the copies have a fraction, and the model of the lanes they share gives no partial copy for this build, `
        + "so the check cannot tell which inserters the partial copy holds.";
}


/** The same, for a config: the numbers of the output inserters of those lines */
export function uncheckedPartDrops(config: Config): number[] {
    if (Number.isInteger(config.setpoint.copies)) return [];
    try {
        return partUncheckedOf(config, dropLines(config));
    } catch {
        return [];
    }
}


/**
 * The part copies of a config: for each, the output inserters it holds, by their numbers in the config. A part copy holds
 * the entities the shared-lane model gives it (`sharedLaneRunsOf`, each later copy that is not whole), one for each
 * different part; null where the copies have no fraction. An empty list where the model gives no part copy: then the
 * check cannot tell which inserters the part copy holds.
 */
const part_copies = new WeakMap<Config, readonly ReadonlySet<number>[]>();

export function partCopiesOfConfig(config: Config): readonly ReadonlySet<number>[] | null {
    const copies = config.setpoint.copies;
    if (Number.isInteger(copies)) return null;
    const known = part_copies.get(config);
    if (known !== undefined) return known;
    const parts = new Map<string, ReadonlySet<number>>();
    try {
        for (const reading of sharedLaneRunsOf(config).readings) {
            for (const layout of reading.layouts) {
                const part = layout.copies.later.find((later): later is ReadonlySet<string> => later !== "whole");
                if (part === undefined) continue;
                const ids = config.inserters.flatMap((inserter, index) => part.has(EntityId.forInserter(inserter.id ?? index + 1).id) ? [inserter.id ?? index + 1] : []);
                parts.set(ids.join(), new Set(ids));
            }
        }
    } catch {
        parts.clear();
    }
    const found = [...parts.values()];
    part_copies.set(config, found);
    return found;
}


/**
 * Whether copy `copy` (from 0) holds the inserter: every copy below the whole ones does, the part copy (with `part`, the
 * inserters it holds) only those of it, and no copy beyond
 */
export function holds(copies: number, copy: number, inserter_id: number, part: ReadonlySet<number> | null): boolean {
    const whole = Math.floor(copies);
    if (copy < whole) return true;
    return copy === whole && copies > whole && part !== null && part.has(inserter_id);
}


/** Whether the hands of a line are of the part copy: then it is judged with each part copy the model gives */
function reachesPart(config: Config, line: DropLine, step: CopyStep | null): boolean {
    const copies = config.setpoint.copies;
    if (Number.isInteger(copies)) return false;
    if (line.stated) return line.inserters.some(inserter => inserter.copy === Math.floor(copies));
    return copies > 1 && step !== null && step.shared;
}


/** The part copies a line is judged with: [null] where it has no hand of a part copy, none where the model gives no part copy */
export function partsFor(config: Config, line: DropLine, step: CopyStep | null): readonly (ReadonlySet<number> | null)[] {
    return reachesPart(config, line, step) ? partCopiesOfConfig(config) ?? [] : [null];
}
