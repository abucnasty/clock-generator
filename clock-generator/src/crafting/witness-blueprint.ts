import { type ItemRef } from "../data/item-ref";
import { BlueprintBuilder, type FactorioBlueprint } from "../blueprints/blueprint";
import {
    ComparatorString, CompareType, ControlBehaviorBuilder, DeciderCombinatorConditionBuilder,
    DeciderCombinatorOutput, DeciderCombinatorOutputBuilder, Direction, EntityType, fitPlayerDescription,
    Position, SignalId, wire,
} from "../blueprints/components";
import { ArithmeticCombinatorEntity } from "../blueprints/entity/arithmetic-combinator";
import { ConstantCombinatorEntity } from "../blueprints/entity/constant-combinator";
import { DeciderCombinatorEntity } from "../blueprints/entity/decider-combinator";
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { Entity, type ReadableEntityRegistry } from "../entities";
import { GENERATOR } from "../generator";
import { witnessBlueprintMetadata, type SignalPerInserterBlueprint } from "./blueprint";
import { CircuitReplay } from "./circuit-replay";
import { combinatorKey, combinatorLetters } from "./combinator-letters";
import { itemIcons, lockFilterDescription, PART_OF_THE_CLOCK } from "./descriptions";
import {
    encodeWitnessGate, phaseOf, validWitnessBus, witnessBit, witnessConditionCount, type WitnessProgram,
} from "./plan/witness-feed-gates";
import type { OutputCyclePlan } from "./sequence/cycle/output-cycle";

// A pair of distinct letter signals from the virtual signal inventory for each branch.
const products = [..."ABCDEFGH"].map(letter => SignalId.virtual(`signal-${letter}`));
const residues = [..."IJKLMNOP"].map(letter => SignalId.virtual(`signal-${letter}`));
const LOCK_NUMBER = 2;

const constant = (signal: SignalId) => DeciderCombinatorOutput.constant(signal, 1);
const copy = (signal: SignalId) => new DeciderCombinatorOutputBuilder(signal).setCopyCountFromInput(true).build();
const condition = (signal: SignalId, comparator: ComparatorString, value: number, join?: CompareType) => {
    const builder = new DeciderCombinatorConditionBuilder(signal).setComparator(comparator).setConstant(value);
    return (join === undefined ? builder : builder.setCompareType(join)).build();
};

function decider(x: number, y: number, behavior: ControlBehaviorBuilder, description: string[]) {
    return {
        name: EntityType.DECIDER_COMBINATOR, position: Position.fromXY(x, y), direction: Direction.SOUTH,
        control_behavior: behavior.build(), player_description: fitPlayerDescription(description),
    };
}

export function validWitnessWires({ entities, wires }: Pick<FactorioBlueprint, "entities" | "wires">): boolean {
    const positions = new Map(entities.map(entity => [entity.entity_number, entity.position]));
    return wires.every(([from, from_connector, to, to_connector]) => {
        const a = positions.get(from);
        const b = positions.get(to);
        return a !== undefined && b !== undefined && [1, 2, 3, 4].includes(from_connector)
            && [1, 2, 3, 4].includes(to_connector) && from_connector % 2 === to_connector % 2
            && (a.x - b.x) ** 2 + (a.y - b.y) ** 2 <= 81;
    });
}

export function witnessCircuitParity(blueprint: FactorioBlueprint, program: WitnessProgram,
    schedule: SignalPerInserterBlueprint["schedule"]): boolean {
    const replay = new CircuitReplay(blueprint);
    const numbers = new Map(schedule.inserter_combinators.map(row => [row.inserter_ids[0], row.entity_number]));
    const gates = program.gates.map(gate => {
        const number = numbers.get(Number(gate.arm.split(":")[1]));
        const effective = Uint8Array.from({ length: program.period }, (_, tick) => Number(witnessBit(program, gate, tick)));
        return { number, effective };
    });
    if (gates.some(gate => gate.number === undefined)) return false;
    const matches = (phase: number, dark = false) => {
        const counter = replay.output(1).get(SignalId.clock.name);
        return counter === phaseOf(phase, program.period) + 1 && gates.every(({ number, effective }) =>
            [...replay.output(number!).values()].some(count => count > 0) === (!dark && effective[phaseOf(phase, program.period)] === 1));
    };
    for (let tick = 0; tick <= 2 * program.period + 8; tick++) {
        replay.step();
        if ((tick < 6 || tick >= program.period) && !matches(tick, tick < 2)) return false;
    }
    replay.setOn(LOCK_NUMBER, true);
    for (let tick = 0; tick < 9; tick++) {
        replay.step();
        if (tick >= 1 && !matches(0, true)) return false;
    }
    replay.setOn(LOCK_NUMBER, false);
    for (let tick = 0; tick < 8; tick++) {
        replay.step();
        if (!matches(tick + 1, tick === 0)) return false;
    }
    return true;
}

export function createWitnessBlueprint(program: WitnessProgram, item: ItemRef, cycle: OutputCyclePlan,
    registry: ReadableEntityRegistry): SignalPerInserterBlueprint | null {
    const { period, buses } = program;
    if (buses.length < 1 || buses.length > residues.length || program.gates.length === 0
        || !buses.every(bus => validWitnessBus(bus, period)) || witnessConditionCount(program.gates) > 220) return null;
    const by_arm = new Map(program.gates.map(gate => [gate.arm, gate]));
    if (by_arm.size !== program.gates.length || program.open_feeds.some(arm => by_arm.has(arm))) return null;
    const arms = registry.getAll().filter(Entity.isInserter).filter(arm => by_arm.has(arm.entity_id.id))
        .sort((a, b) => a.entity_id.number - b.entity_id.number);
    if (arms.length !== by_arm.size || arms.some(arm => arm.filtered_items.size === 0)) return null;
    for (const gate of program.gates) {
        const bus = buses[gate.bus];
        if (bus === undefined || gate.bands.some(([lo, hi], i) => !Number.isInteger(lo) || !Number.isInteger(hi)
            || lo < 1 || hi < lo || hi > bus.p || (i > 0 && gate.bands[i - 1][1] + 1 >= lo))) return null;
        const mask = Uint8Array.from({ length: period }, (_, tick) => Number(witnessBit(program, gate, tick)));
        const verified = encodeWitnessGate(mask, gate.arm, bus, gate.bus);
        if (verified === null || verified.open_at_phase_two !== gate.open_at_phase_two) return null;
    }
    const ids = arms.map(arm => arm.entity_id);
    const metadata = witnessBlueprintMetadata(item, cycle, registry, period, ids);
    const counter = DeciderCombinatorEntity.clock(period)
        .setPosition(Position.fromXY(0.5, 0))
        .setDirection(Direction.SOUTH)
        .setMultiLinePlayerDescription(metadata.counter)
        .setTags({ generator: { ...GENERATOR } })
        .build();
    const lock = ConstantCombinatorEntity.lock({ position: Position.fromXY(0.5, 2.5),
        description: ["Clock lock: switch on to stop the clock and disable its inserters"] });
    const branches = buses.map(({ q, p }, i) => {
        // Fold the two rows back toward the filter after the fourth branch.
        const x = 2.5 + 2 * (i < 4 ? i : 7 - i);
        const y = i < 4 ? 0 : 4;
        const multiply = ArithmeticCombinatorEntity.withConstant({ input: SignalId.clock, operation: "*", constant: q,
            output: products[i], position: Position.fromXY(x, y), description: [PART_OF_THE_CLOCK] });
        const remainder = ArithmeticCombinatorEntity.withConstant({ input: products[i], operation: "%", constant: p,
            output: residues[i], position: Position.fromXY(x, y + 2), description: [PART_OF_THE_CLOCK] });
        return [multiply, remainder] as const;
    });
    const filter = decider(0.5, 4, new ControlBehaviorBuilder().setDeciderConditions([
        condition(SignalId.lock, ComparatorString.EQUAL_TO, 0),
        condition(SignalId.clock, ComparatorString.GREATER_THAN, 0, CompareType.AND),
    ]).setOutputs([
        ...residues.slice(0, buses.length).flatMap(signal => [copy(signal), constant(signal)]),
        ...(program.gates.some(gate => gate.open_at_phase_two) ? [copy(SignalId.clock)] : []),
    ]), lockFilterDescription("clock"));
    const letters = combinatorLetters({ inserters: ids.map(id => [id.number]), drills: [] });
    const gates = arms.map((arm, i) => {
        const id = arm.entity_id.number;
        const gate = by_arm.get(arm.entity_id.id)!;
        const signal = residues[gate.bus];
        const conditions = gate.bands.flatMap(([lo, hi], index) => [
            condition(signal, ComparatorString.GREATER_THAN_OR_EQUAL_TO, lo, index ? CompareType.OR : undefined),
            condition(signal, ComparatorString.LESS_THAN_OR_EQUAL_TO, hi, CompareType.AND),
        ]);
        if (gate.open_at_phase_two) conditions.push(condition(SignalId.clock, ComparatorString.EQUAL_TO, 1, CompareType.OR));
        const letter = letters.get(combinatorKey("inserter", [id]))!.letter;
        const row = Math.floor(i / 6);
        const column = row % 2 === 0 ? i % 6 : 5 - i % 6;
        return {
            ...decider(-1.5 - 2 * column, 4 + 2 * row, new ControlBehaviorBuilder().setDeciderConditions(conditions)
                .setOutputs([...arm.filtered_items].map(item => constant(SignalId.item(item)))),
            [`Inserter ${id} ${itemIcons(arm.filtered_items)} (${letter})`]),
            tags: { clock_generator: { inserters: [id] } },
        };
    });

    const { input, output } = wire;
    const wires = [
        wire.red(output(counter), input(counter)),
        wire.greenChain([input(counter), wire.circuit(lock), input(filter)]),
    ].flat();
    wires.push(
        ...wire.redChain([output(counter), ...branches.map(([multiply]) => input(multiply))]),
        ...branches.map(([multiply, remainder]) => wire.red(output(multiply), input(remainder))),
        ...wire.redChain([...branches.map(([, remainder]) => output(remainder)), input(filter)]),
        wire.red(buses.length > 4 ? input(branches.at(-1)![0]) : output(counter), input(filter)),
        ...wire.greenChain([output(filter), ...gates.map(input)]),
    );
    const blueprint = new BlueprintBuilder().setLabel(metadata.label).setDescription(metadata.description)
        .setEntities([counter, lock, ...branches.flat(), filter, ...gates]).setWires(wires).build();
    const schedule = { counted_ticks: period, inserter_combinators: arms.map((arm, i) =>
        ({ entity_number: 4 + 2 * buses.length + i, inserter_ids: [arm.entity_id.number] })) };
    if (!validWitnessWires(blueprint)) return null;
    const decoded = decodeBlueprintFileBrowser(encodeBlueprintFileBrowser({ blueprint })).blueprint;
    if (decoded === undefined || JSON.stringify(decoded) !== JSON.stringify(blueprint)
        || !witnessCircuitParity(decoded, program, schedule)) return null;
    return { blueprint, schedule, modulo: true };
}
