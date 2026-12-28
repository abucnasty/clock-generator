// Parts of a build asked of the Rust core (the core's part.rs): a request of the kind "part" builds the world of a config
// as a run builds it and applies its steps to one part at a time, or holds lone parts (a config of null): lane traffics,
// pickup stocks, belt lines, an update list. Steps may also tick one machine, one drill or the whole world, with the
// writes a recording's probe made between ticks. The replays of the game recordings read a game rule from these answers
// where the recording is of one part (a machine's insertion limit, an inserter's drop onto a belt, a lane's room for a
// stack), not of a whole run.
// Uses the native job installed for generation or the job opened by the core replay project.
import { ConfigSchema, type Config } from '../../src/config';
import { itemLabel, sameItem, type ItemRef } from '../../src/data/item-ref';
import { encodeCorpus } from '../../src/crafting/plan/run-corpus';
import { callCorePartParsed } from './core-backend';

/** A step of a part request, with its answer: see part.rs */
export type PartStep =
    | { prepare: Record<string, never> }
    | { fill: { held: string[]; orbit?: boolean } }
    | { belt_phase: Record<string, never> }
    | { machine_outputs: { machine: string } }
    | { insert: { machine: string; item: ItemRef; quantity: number } }
    | { blocked: { machine: string; item: ItemRef } }
    | { input: { machine: string; item: ItemRef } }
    | { hold: { inserter: string; item: ItemRef; quantity: number } }
    | { drop: { inserter: string; tick: number } }
    | { drop_room: { inserter: string } }
    | { drop_lanes: { inserter: string } }
    | { traffic: { speed: number; tick: number; positions: number[] } }
    | { try_place: { traffic: number; tick: number; spot_ticks: number } }
    // lone parts
    | { stock: { speed: number; length: number; stack_size: number; head_offset: number } }
    | { take: { stock: number; tick: number; capacity: number } }
    | { snapshot: { stock: number; tick: number } }
    | { motion: { speed: number } }
    | { taken: { motion: number; tick: number; stacks: number } }
    | { moving: { motion: number; tick: number } }
    | { scheduler: { members: string[]; active: string[] } }
    | { begin: Record<string, never> }
    | { end: Record<string, never> }
    | { next_update: Record<string, never> }
    | { activate: { member: string } }
    | { deactivate: { member: string } }
    | { active: { member: string } }
    // an inserter's pickup in the build
    | { pickup: { inserter: string; tick: number } }
    | { hand: { inserter: string; phase?: true; swing?: true } }
    | { pickup_stock: { inserter: string; lane: number; tick: number; taken_at?: true } }
    | { take_moving_stock: { inserter: string; lane: number; tick: number; capacity: number } }
    | { seed_stock: { inserter: string; lane: number; head_offset: number } }
    | { seed_phase: { inserter: string; lane: number; phase: number } }
    | { seed_moving: { inserter: string; lane: number; phase: number; stack_size: number } }
    // a fed lane: it holds only the stacks it is given (`seed_fed`, [position, count] at the world's tick) and fed
    // (`feed`: one stack, the answer false where it has no room); `line` answers every stack on it at the world's tick
    | { seed_fed: { inserter: string; lane: number; dead_end: boolean; stacks: number[][] } }
    | { feed: { inserter: string; lane: number; position: number; count: number } }
    | { line: { inserter: string; lane: number } }
    // a machine and a drill a tick at a time, and the writes between ticks
    | { machine_tick: { machine: string } }
    | { machine: { machine: string; stock?: ItemRef[] } }
    | { set: { machine: string; item: ItemRef; quantity: number } }
    | { remove: { machine: string; item: ItemRef; quantity: number } }
    | { add: { machine: string; item: ItemRef; quantity: number } }
    | { energy: { machine: string; remaining: number } }
    | { progress: { machine: string; progress: number; bonus: number } }
    | { output_insert: { machine: string; item: ItemRef; quantity: number } }
    | { output_take: { machine: string; item: ItemRef; quantity: number } }
    | { drill_tick: { drill: string; tick: number; enabled: boolean; bonus_progress?: true } }
    | { drill_hold: { drill: string; quantity: number } }
    | { drill: { drill: string } }
    | { drill_states: { drill: string } }
    | { container_add: { container: string; item: ItemRef; quantity: number } }
    | { container_take: { container: string; item: ItemRef; quantity: number } }
    | { container_set: { container: string; item: ItemRef; quantity: number } }
    | { container: { container: string; item: ItemRef } }
    | { slots: { container: string; filters?: true; clone?: true } }
    | { own_slots: { container: string; slot?: number; item?: ItemRef; count?: number } }
    // whole ticks of the build
    | { timeline_start: {window_cycle_ticks: number} }
    | { timeline_read: {requested_ticks: number; ticks_before_recording: number} }
    | { probe_tick: { tick: number; machines?: boolean; drills?: boolean; inserters?: boolean } }
    | { tick: Record<string, never> }
    | { inserter_state: { inserter: string } }
    | { container_room: { container: string; item: ItemRef } }
    | { refuse_container: { container: string; item: ItemRef; refused: boolean } }
    | { container_total: {container: string} }
    | { container_capacity: { container: string } }
    | { swap_to_always: Record<string, never> }
    | { control: { inserter: string; enabled: boolean; looks_ahead: boolean; game_clock: boolean } }
    | { update: { inserter: string } }
    | { drop_traffic: { inserter: string; tick: number } }
    | { seed_drop: { inserter: string; tick: number; positions: number[]; spot_ticks: number } }
    // recorders, asked by name: a request that asks none keeps none
    | { watch_arm: Record<string, never> }
    | { arm_waits: { inserter: string } }
    | { watch_drops: Record<string, never> }
    | { drops: { inserter: string } }
    | { observe: Record<string, never> }
    | { events: Record<string, never> };

/** An update list's event as `events` answers it: its kind, the inserter, the Alarm's cause */
export type PartEvent = ['Alarm' | 'Activation' | 'Deactivation' | 'Update', string, string];

/** A stack an inserter put down on a belt, as `drops` answers it: the tick, the lane from 1, where it landed (1/256 tile along the lane's own traffic; null on an output belt run), its count */
export type PartDrop = [tick: number, lane: number, landing: number | null, count: number];

/** An inserter's hand as `pickup` and `update` answer it */
export interface PartHand { item: ItemRef | null; quantity: number; phase?: number; picked?: number; dropped?: number; /** with `swing`: the tick the hand entered its swing to the sink, null in any other state */ swing_entered?: number | null }

/** A pickup stock as `pickup_stock` answers it: its stacks (BeltPickupLane.snapshot's of a moving one), and the taken counts of a moving one */
export interface PartStock { kind: 'backpressure' | 'moving'; length: number; peek: [number, number] | null; stacks: [number, number][]; taken?: [number, number][]; taken_at?: boolean }

/** A drill after `drill_tick` or as `drill` answers it: its bar, the ore it holds, its DrillStatusCode, a burner drill's buffer in MJ (null for an electric one) */
export interface PartDrill { progress: number; held: number; status: number; buffer: number | null }

/** A machine as `machine` answers it */
export interface PartMachine { status: number; progress: number; buffer: number | null; remaining: number | null; fuel: number | null; finished: number; output: number }

/** What the core reads of the build with no step: each machine's input limits and fuel slot limit, each inserter's swing and hand by item */
export interface PartBuild {
    machines: { id: string; inputs: { item: ItemRef; limit: number }[]; fuel_limit: number | null }[];
    /** `belt_pickup`: a belt pickup's lanes as built, each stock's length (1/256 tile) and the arm's target radius by whole position (empty without an arm) */
    /** `plan_drop_ticks`: the ticks the planner gives the inserter's drop, from the plan's build (null where it gives none) */
    inserters: { id: string; swing_ticks: number; swings_part_hands: boolean; plan_drop_ticks: number | null; hands: { item: ItemRef; hand: number }[]; belt_pickup: { lengths: number[]; radius: number[][] } | null }[];
    /** The inserters' ids in the World's order (`World.of`), which the request's taker order sets */
    world_order: string[];
}

export interface PartAnswer {
    build: PartBuild;
    /** One a step: null, a boolean, a number, a list or an object (a hand, a stock, a machine, a drill) */
    answers: unknown[];
}

/**
 * The options of a part request. `any_belt_pickup`: the build with no belt pickup refused for its inserter, for a replay
 * of a game recording of a pickup that the core does not run yet.
 */
export interface PartOptions { competing_takers_order?: unknown; configured_controls?: boolean; any_belt_pickup?: boolean }

/**
 * The core's answer to the steps on the world of `config` (raw, as a config file holds it; null for lone parts); throws
 * on a refusal. `options.competing_takers_order`: the build made with the takers of one machine in that order, as a run
 * makes it.
 */
export function askCorePart(config: unknown, steps: PartStep[], options: PartOptions = {}): PartAnswer {
    return askPartsOfConfig(config === null ? null : ConfigSchema.parse(config) as Config, steps, options);
}

/** A part of an already-encoded config text and pre-serialized JSON array of steps. */
export function askPartsOfEncodedSteps(config_text: string, steps_json: string, options: PartOptions = {}): PartAnswer {
    const request = `{"kind":"part","config":${JSON.stringify(config_text)},"options":${JSON.stringify(JSON.stringify(options))},"steps":${steps_json}}`;
    const answer = callCorePartParsed(request);
    if (answer?.ok !== true || answer.kind !== 'part') throw new Error(`the core refused the part request: ${String(answer?.refused ?? 'no answer')}`);
    return { build: answer.build as PartBuild, answers: answer.answers as unknown[] };
}

/** A part of an already-encoded config text. */
export function askPartsOfEncodedConfig(config_text: string, steps: PartStep[], options: PartOptions = {}): PartAnswer {
    return askPartsOfEncodedSteps(config_text, JSON.stringify(steps), options);
}

/** A part of an already-built input; callers that construct an entity directly do not run setpoint validation. */
export function askPartsOfConfig(config: Config | null, steps: PartStep[], options: PartOptions = {}): PartAnswer {
    let config_text = 'null';
    if (config !== null) {
        const made = encodeCorpus(config);
        if (made.live.length > 0) throw new Error(`a config with live members: ${made.live.join(', ')}`);
        config_text = made.text;
    }
    return askPartsOfEncodedConfig(config_text, steps, options);
}

/** A machine's limit of an input item, from the build the core made */
export function inputLimitOf(build: PartBuild, machine: string, item: ItemRef): number {
    const limit = build.machines.find(m => m.id === machine)?.inputs.find(input => sameItem(input.item, item))?.limit;
    if (limit === undefined) throw new Error(`${machine} has no input ${itemLabel(item)} in the core's build`);
    return limit;
}

/** An inserter's hand of an item, from the build the core made */
export function handOf(build: PartBuild, inserter: string, item: ItemRef): number {
    const hand = build.inserters.find(i => i.id === inserter)?.hands.find(h => sameItem(h.item, item))?.hand;
    if (hand === undefined) throw new Error(`${inserter} carries no ${itemLabel(item)} in the core's build`);
    return hand;
}
