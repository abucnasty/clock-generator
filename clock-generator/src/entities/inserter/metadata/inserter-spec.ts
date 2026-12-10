import { Duration } from "../../../data-types";
import { FactorioDataService } from "../../../data";
import { BeltSpeed } from "../../belt/belt";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "./inserter-type";

export interface InserterSpec {
    belt: {
        pickup: Duration;
        drop: Duration;
    },
    machine: {
        pickup: Duration;
        drop: Duration;
    },
    rotation: Duration;
}

/**
 * The legendary stack inserter, which the timings were first calibrated on. `inserterSpecFor` reproduces it from the game
 * data (inserter-spec.test.ts checks that it does), so this constant is a reference, not a table to add to.
 */
export const LEGENDARY_STACK_INSERTER_SPEC: InserterSpec = {
    belt: {
        pickup: Duration.ofTicks(4),
        drop: Duration.ofTicks(4),
    },
    machine: {
        pickup: Duration.ofTicks(1),
        drop: Duration.ofTicks(1),
    },
    rotation: Duration.ofTicks(3),
};

export const INSERTER_SPECS = {
    [InserterType.STACK_INSERTER]: {
        legendary: LEGENDARY_STACK_INSERTER_SPEC,
    }
} as const;

/** The quality levels of the game data count in steps of 30% of the rotation speed (0 for normal, 5 for legendary) */
const ROTATION_SPEED_BONUS_PER_QUALITY_LEVEL = 0.3;

/** Half a revolution takes 0.5 / ω ticks; this keeps float noise (a speed of 0.1 giving 5.000000000000001) from adding one */
const FLOAT_NOISE = 1e-9;

/** The ticks the arm spends picking up from, or dropping into, a machine or a chest */
const MACHINE_PICKUP_OR_DROP_TICKS = 1;

/**
 * Belt pickup and belt drop were calibrated on the legendary stack inserter only and are kept for every prototype and
 * quality; they have not been checked for any other. The drop onto a belt is the dynamic Belt.dropDuration anyway when
 * the inserter is given the belt it drops on (animation.ts), and these 4 ticks are what remains when it is not.
 */
const BELT_PICKUP_TICKS = 4;
const BELT_DROP_TICKS = 4;

/**
 * Refuses the inserters the model does not run, with the reason: one that burns fuel (its `energy_source` is a burner in
 * the game data, the burner inserter's), whose fuel the model does not carry; and one the data does not hold
 */
function assertSupportedInserter(prototype: string): void {
    if (FactorioDataService.findInserterOrThrow(prototype).energy_source.type === "burner") {
        throw new Error("The burner inserter is not supported: the burner inserter needs fuel");
    }
}

/**
 * The inserter prototype and quality the config names, checked against the game data: an unknown prototype or quality
 * and a burner inserter are refused with the reason.
 */
export function assertSupportedInserterKind(prototype: string, quality: string): void {
    assertSupportedInserter(prototype);
    FactorioDataService.findQualityOrThrow(quality);
}

/**
 * Ticks the arm turns each way between the pickup and the drop. Measured in the game on all 25 pairs of the five
 * prototypes and five qualities, chest to chest (2026-10-15, clock-generator/.scratch/geppetto/inserter-timing/chest.txt):
 * with the rotation speed ω of the prototype times 1 + 0.3 × the quality's level, a turn takes ceil(0.5 / ω) − 2 ticks.
 */
export function rotationTicks(prototype: string, quality: string): number {
    assertSupportedInserterKind(prototype, quality);
    const base = FactorioDataService.findInserterOrThrow(prototype).rotation_speed;
    const level = FactorioDataService.findQualityOrThrow(quality).level;
    const rotation_speed = base * (1 + ROTATION_SPEED_BONUS_PER_QUALITY_LEVEL * level);
    return Math.ceil(0.5 / rotation_speed - FLOAT_NOISE) - 2;
}

/** The timings of an inserter of that prototype and quality; see rotationTicks and the constants above for where they stand */
export function inserterSpecFor(prototype: string, quality: string): InserterSpec {
    return {
        belt: {
            pickup: Duration.ofTicks(BELT_PICKUP_TICKS),
            drop: Duration.ofTicks(BELT_DROP_TICKS),
        },
        machine: {
            pickup: Duration.ofTicks(MACHINE_PICKUP_OR_DROP_TICKS),
            drop: Duration.ofTicks(MACHINE_PICKUP_OR_DROP_TICKS),
        },
        rotation: Duration.ofTicks(rotationTicks(prototype, quality)),
    };
}

/**
 * Items in the hand of an inserter of that prototype with all the research done: 1, plus what the prototype adds, plus
 * the research total of its kind. The bulk inserters (prototype `bulk`: the bulk and the stack inserter) take the sum of
 * the bulk inserter capacity bonuses, the others the sum of the inserter stack size bonuses. 16 for the stack inserter,
 * 12 for the bulk inserter and 4 for the rest, as measured in the game. The quality does not change the hand.
 */
export function fullResearchHandSize(prototype: string): number {
    assertSupportedInserter(prototype);
    const inserter = FactorioDataService.findInserterOrThrow(prototype);
    const research = FactorioDataService.inserterResearch();
    const bonus = inserter.bulk ? research.bulk_inserter_capacity_bonus : research.inserter_stack_size_bonus;
    return 1 + (inserter.stack_size_bonus ?? 0) + bonus;
}

/** An inserter kind whose belt pickup timing was measured in the game, and the hand and belt stack it was measured with */
export interface BeltPickupCalibration {
    readonly prototype: string;
    readonly quality: string;
    /** The hand every belt pickup was measured with (docs/belt-pickup/experiments.md) */
    readonly hand_size: number;
    /** The belt stack every belt pickup was measured on */
    readonly belt_stack_size: number;
}

/**
 * The inserter kinds whose belt pickup timing (the arm model) is calibrated: one evidence row, the legendary stack
 * inserter with 16-item hands on 4-item belt stacks (decision D9). A kind is added here only once it is
 * measured on belts. Everything that asks reads this row: the traits (timing.belt_pickup_calibrated), the arm gate
 * (simulation/components/belt-hand-pickup.ts), the scope check (config/inserter-scope.ts) and the warning for pickups
 * outside the calibration (config/pickup-calibration.ts).
 */
const BELT_PICKUP_CALIBRATED: readonly BeltPickupCalibration[] = [
    { prototype: InserterType.STACK_INSERTER, quality: "legendary", hand_size: 16, belt_stack_size: 4 },
];

/**
 * The calibration of an inserter's belt pickup (BELT_PICKUP_CALIBRATED), null for a kind not measured on belts; a kind
 * the config does not name is the default one (the legendary stack inserter)
 */
export function beltPickupCalibrationOf(kind: { prototype?: string; quality?: string }): BeltPickupCalibration | null {
    const prototype = kind.prototype ?? InserterType.STACK_INSERTER;
    const quality = kind.quality ?? DEFAULT_INSERTER_QUALITY;
    return BELT_PICKUP_CALIBRATED.find(row => row.prototype === prototype && row.quality === quality) ?? null;
}

/** Whether the belt pickup arm model is calibrated for an inserter of this prototype and quality (BELT_PICKUP_CALIBRATED) */
export function beltPickupCalibrated(prototype: string, quality: string): boolean {
    return beltPickupCalibrationOf({ prototype, quality }) !== null;
}

/** How a belt lane is supplied where an inserter takes from it: a full stream that moves, or stacks that stand at a dead end */
export type BeltPickupSupply = "moving" | "backed";

/**
 * One belt pickup as the game recordings name it: the inserter, the hand it takes an item with, the belt and its belt
 * stack size, how the lane is supplied, the pickup layout, and whether the item is on both lanes or on the lane near to
 * or far from the inserter only.
 */
export interface BeltPickupKey {
    readonly kind: string;
    readonly quality: string;
    readonly hand: number;
    readonly belt: string;
    readonly stack: number;
    readonly supply: BeltPickupSupply;
    readonly layout: string;
    readonly lanes: "both" | "near" | "far";
}

/**
 * The belt pickups recorded in the game (Factorio 2.1.24) for every inserter, and which of them the simulator runs.
 * The recordings and their replay: tests/core/replays/belt-pickup-kinds.test.ts.
 *
 * Recorded beside a straight belt with the item on both lanes: each of these kinds, in each quality, with each of its
 * hands below (the last is the hand that all the research gives), on each of the four belts, in belt stacks of 1 to 4,
 * on a moving and on a backed-up lane. Recorded beside an underground belt's entrance and exit, and beside a straight
 * belt with the item on one lane (near or far): normal and legendary quality, the research hand, a turbo belt, belt
 * stacks of 4, both supplies.
 *
 * A recorded pickup is admitted (the simulator runs it) unless BELT_PICKUP_NOT_ADMITTED lists it. The core holds the
 * same table (clock-generator-core, build/belt_pickup_keys.rs); a test sends every key through both.
 */
export const BELT_PICKUP_RECORDED_HANDS: Readonly<Record<string, readonly number[]>> = {
    "inserter": [1, 4],
    "long-handed-inserter": [1, 4],
    "fast-inserter": [1, 4],
    "bulk-inserter": [10, 12],
    "stack-inserter": [4, 15, 16],
};
export const BELT_PICKUP_RECORDED_QUALITIES: readonly string[] = ["normal", "uncommon", "rare", "epic", "legendary"];
export const BELT_PICKUP_RECORDED_BELTS: readonly string[] = ["transport-belt", "fast-transport-belt", "express-transport-belt", "turbo-transport-belt"];
export const BELT_PICKUP_RECORDED_STACKS: readonly number[] = [1, 2, 3, 4];
/** The pickup layouts recorded for another inserter than the legendary stack inserter */
export const BELT_PICKUP_RECORDED_LAYOUTS: readonly string[] = ["side-straight", "side-entrance", "side-exit"];

export function beltPickupKeyText(key: BeltPickupKey): string {
    return `${key.quality} ${key.kind} hand ${key.hand}, ${key.belt} stack ${key.stack}, ${key.supply}, ${key.layout}, ${key.lanes}`;
}

/**
 * The recorded pickups in which the simulator's hand differs from the game's, by their key text: not admitted. The
 * first sample that differs in each is in the replay's report.
 */
export const BELT_PICKUP_NOT_ADMITTED: readonly string[] = [
    "rare long-handed-inserter hand 4, turbo-transport-belt stack 1, moving, side-straight, both",
    "rare long-handed-inserter hand 4, turbo-transport-belt stack 2, moving, side-straight, both",
    "rare long-handed-inserter hand 4, turbo-transport-belt stack 3, moving, side-straight, both",
    "legendary long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, side-straight, far",
];

/** The hands recorded for a kind in a layout and lane use: every recorded hand beside a straight belt with both lanes, else the research hand */
export function beltPickupRecordedHands(kind: string, layout: string, lanes: BeltPickupKey["lanes"]): readonly number[] {
    const hands = BELT_PICKUP_RECORDED_HANDS[kind] ?? [];
    return layout === "side-straight" && lanes === "both" ? hands : hands.slice(-1);
}

/** Whether the game recordings hold this pickup */
export function beltPickupKeyRecorded(key: BeltPickupKey): boolean {
    if (!BELT_PICKUP_RECORDED_LAYOUTS.includes(key.layout) || (key.layout !== "side-straight" && key.lanes !== "both")) return false;
    if (!beltPickupRecordedHands(key.kind, key.layout, key.lanes).includes(key.hand)) return false;
    if (key.layout === "side-straight" && key.lanes === "both") {
        return BELT_PICKUP_RECORDED_QUALITIES.includes(key.quality) && BELT_PICKUP_RECORDED_BELTS.includes(key.belt)
            && BELT_PICKUP_RECORDED_STACKS.includes(key.stack);
    }
    return (key.quality === "normal" || key.quality === "legendary") && key.belt === "turbo-transport-belt" && key.stack === 4;
}

/** Whether the simulator runs this pickup: recorded, and not in the list of the pickups that differ from the game */
export function beltPickupKeyAdmitted(key: BeltPickupKey, not_admitted: readonly string[] = BELT_PICKUP_NOT_ADMITTED): boolean {
    return beltPickupKeyRecorded(key) && !not_admitted.includes(beltPickupKeyText(key));
}

/** Every recorded pickup, each once */
export function beltPickupRecordedKeys(): BeltPickupKey[] {
    const keys: BeltPickupKey[] = [];
    const places: [string, BeltPickupKey["lanes"]][] = [["side-straight", "both"], ["side-entrance", "both"], ["side-exit", "both"], ["side-straight", "near"], ["side-straight", "far"]];
    for (const [layout, lanes] of places) for (const kind of Object.keys(BELT_PICKUP_RECORDED_HANDS)) for (const quality of BELT_PICKUP_RECORDED_QUALITIES) {
        for (const hand of beltPickupRecordedHands(kind, layout, lanes)) for (const belt of BELT_PICKUP_RECORDED_BELTS) for (const stack of BELT_PICKUP_RECORDED_STACKS) {
            for (const supply of ["moving", "backed"] as const) {
                const key = { kind, quality, hand, belt, stack, supply, layout, lanes };
                if (beltPickupKeyRecorded(key)) keys.push(key);
            }
        }
    }
    return keys;
}

/**
 * The belt speeds the right-bend upstream pickup (pickup_layout "bend-right-upstream") is calibrated on: one evidence
 * row beside BELT_PICKUP_CALIBRATED, turbo belts, the only belt its curved lane lengths were measured on
 * (docs/belt-pickup/capture.md). A calibration gate, not a branch on the belt's kind: a speed is added here only once the
 * bend is measured on it.
 */
const BEND_RIGHT_UPSTREAM_CALIBRATED_BELT_SPEEDS: readonly number[] = [BeltSpeed.TURBO_TRANSPORT_BELT];

/** Whether the right-bend upstream pickup is calibrated on a belt of this speed (BEND_RIGHT_UPSTREAM_CALIBRATED_BELT_SPEEDS) */
export function bendRightUpstreamCalibrated(belt_speed: number): boolean {
    return BEND_RIGHT_UPSTREAM_CALIBRATED_BELT_SPEEDS.some(speed => speed === belt_speed);
}

/** The hand a config gives an inserter: its `stack_size` when it sets one, else the full research hand of its prototype */
export function configuredHandSize(inserter: { prototype?: string, stack_size?: number }): number {
    return inserter.stack_size ?? fullResearchHandSize(inserter.prototype ?? InserterType.STACK_INSERTER);
}
