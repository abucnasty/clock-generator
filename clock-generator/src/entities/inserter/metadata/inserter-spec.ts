import { Duration } from "../../../data-types";
import { FactorioDataService } from "../../../data";
import { BeltSpeed } from "../../belt/belt-speed";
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
 * prototypes and five qualities, chest to chest (clock-generator/.scratch/geppetto/inserter-timing/chest.txt):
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
 * inserter with 16-item hands on 4-item belt stacks. A kind is added here only once it is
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
 * stack size, how the lane is supplied, the pickup layout, and whether the item is on both lanes, on the lane near to
 * or far from the inserter only, or one of two items that the inserter takes, one off each lane.
 */
export interface BeltPickupKey {
    readonly kind: string;
    readonly quality: string;
    readonly hand: number;
    readonly belt: string;
    readonly stack: number;
    readonly supply: BeltPickupSupply;
    readonly layout: string;
    readonly lanes: "both" | "near" | "far" | "two-items";
}

/**
 * One recorded place: where the inserter takes from the belt, on which lanes the item lies, and what was recorded there.
 * The recordings of a place hold every combination of its values.
 */
export interface BeltPickupPlace {
    readonly layout: string;
    readonly lanes: BeltPickupKey["lanes"];
    /** The recorded inserters, each with the hands it was recorded with */
    readonly hands: Readonly<Record<string, readonly number[]>>;
    readonly qualities: readonly string[];
    readonly belts: readonly string[];
    readonly stacks: readonly number[];
    readonly supplies: readonly BeltPickupSupply[];
    /** What a refusal says was recorded, for a place with fewer qualities, belts or belt stacks than the straight belt with both lanes */
    readonly limits?: string;
    /**
     * Set when the "not tested" warning of the legendary stack inserter goes in this place, for the hands and belt stacks
     * recorded here that the simulator matches (config/pickup-calibration.ts)
     */
    readonly clears_not_tested_warning?: boolean;
}

/** The hands recorded for each kind. The last is the one that all the research gives. */
const EVERY_HAND: BeltPickupPlace["hands"] = {
    "inserter": [1, 4],
    "long-handed-inserter": [1, 4],
    "fast-inserter": [1, 4],
    "bulk-inserter": [10, 12],
    "stack-inserter": [4, 15, 16],
};

/** The belts from the slowest to the fastest */
export const BELT_PICKUP_BELTS: readonly string[] = ["transport-belt", "fast-transport-belt", "express-transport-belt", "turbo-transport-belt"];

const EVERY_COMBINATION = {
    hands: EVERY_HAND, qualities: ["normal", "uncommon", "rare", "epic", "legendary"], belts: BELT_PICKUP_BELTS, stacks: [1, 2, 3, 4], supplies: ["moving", "backed"],
} as const;

/** In front of an underground belt's exit the belt ends, so its lanes are backed up */
const FRONT_EXIT = { ...EVERY_COMBINATION, supplies: ["backed"] } as const;

/** At a bend each kind was recorded with the hand of all the research only, on a turbo belt with belt stacks of 4 */
const BEND = {
    ...EVERY_COMBINATION, belts: ["turbo-transport-belt"], stacks: [4], limits: "at a bend only a turbo belt with belt stacks of 4",
    hands: Object.fromEntries(Object.entries(EVERY_HAND).map(([kind, hands]) => [kind, hands.slice(-1)])),
} as const;
/** A bend where the belt ends */
const BEND_END = { ...BEND, supplies: ["backed"] } as const;

/**
 * The belt pickups recorded in the game for every inserter, one entry for each layout and lane use. The recordings and
 * their replay: tests/core/replays/belt-pickup-kinds.test.ts.
 *
 * A recorded pickup is admitted (the simulator runs it) unless BELT_PICKUP_NOT_ADMITTED lists it. The core holds the
 * same table (clock-generator-core, build/belt_pickup_keys.rs), and a test sends every key through both.
 */
export const BELT_PICKUP_PLACES: readonly BeltPickupPlace[] = [
    { layout: "side-straight", lanes: "both", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-entrance", lanes: "both", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-exit", lanes: "both", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-straight", lanes: "near", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-straight", lanes: "far", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-entrance", lanes: "near", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-entrance", lanes: "far", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-exit", lanes: "near", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-exit", lanes: "far", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-straight", lanes: "two-items", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-entrance", lanes: "two-items", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "side-exit", lanes: "two-items", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "front-entrance", lanes: "both", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "front-entrance", lanes: "near", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "front-entrance", lanes: "far", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "front-entrance", lanes: "two-items", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "front-exit", lanes: "both", ...FRONT_EXIT, clears_not_tested_warning: true },
    { layout: "front-exit", lanes: "near", ...FRONT_EXIT, clears_not_tested_warning: true },
    { layout: "front-exit", lanes: "far", ...FRONT_EXIT, clears_not_tested_warning: true },
    { layout: "front-exit", lanes: "two-items", ...FRONT_EXIT, clears_not_tested_warning: true },
    { layout: "over-hood-exit", lanes: "both", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "over-hood-exit", lanes: "near", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "over-hood-exit", lanes: "far", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    { layout: "over-hood-exit", lanes: "two-items", ...EVERY_COMBINATION, clears_not_tested_warning: true },
    // near is line 1 of the bend, and far line 2
    { layout: "bend-right-upstream", lanes: "both", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-right-open-side", lanes: "both", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-right-terminal", lanes: "both", ...BEND_END, clears_not_tested_warning: true },
    { layout: "bend-left-upstream", lanes: "both", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-left-open-side", lanes: "both", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-left-terminal", lanes: "both", ...BEND_END, clears_not_tested_warning: true },
    { layout: "bend-right-upstream", lanes: "near", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-right-open-side", lanes: "near", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-right-terminal", lanes: "near", ...BEND_END, clears_not_tested_warning: true },
    { layout: "bend-left-upstream", lanes: "near", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-left-open-side", lanes: "near", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-left-terminal", lanes: "near", ...BEND_END, clears_not_tested_warning: true },
    { layout: "bend-right-upstream", lanes: "far", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-right-open-side", lanes: "far", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-right-terminal", lanes: "far", ...BEND_END, clears_not_tested_warning: true },
    { layout: "bend-left-upstream", lanes: "far", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-left-open-side", lanes: "far", ...BEND, clears_not_tested_warning: true },
    { layout: "bend-left-terminal", lanes: "far", ...BEND_END, clears_not_tested_warning: true },
];

export function beltPickupKeyText(key: BeltPickupKey): string {
    return `${key.quality} ${key.kind} hand ${key.hand}, ${key.belt} stack ${key.stack}, ${key.supply}, ${key.layout}, ${key.lanes}`;
}

/**
 * The recorded pickups in which the simulator's hand differs from the game's, by their key text: not admitted. The
 * first sample that differs in each is in the replay's report. A pickup of two items is listed too when the same pickup
 * with one item on the far lane differs.
 */
export const BELT_PICKUP_NOT_ADMITTED: readonly string[] = [
    "normal inserter hand 1, express-transport-belt stack 1, moving, side-entrance, far",
    "normal inserter hand 1, express-transport-belt stack 2, moving, side-entrance, far",
    "normal inserter hand 1, express-transport-belt stack 3, moving, side-entrance, far",
    "normal inserter hand 1, express-transport-belt stack 4, moving, side-entrance, far",
    "normal inserter hand 1, transport-belt stack 1, moving, side-entrance, far",
    "normal inserter hand 1, transport-belt stack 2, moving, side-entrance, far",
    "normal inserter hand 1, transport-belt stack 3, moving, side-entrance, far",
    "normal inserter hand 1, transport-belt stack 4, moving, side-entrance, far",
    "normal inserter hand 4, express-transport-belt stack 1, backed, side-entrance, far",
    "normal inserter hand 4, express-transport-belt stack 4, moving, side-entrance, far",
    "normal inserter hand 4, transport-belt stack 4, moving, side-entrance, far",
    "normal inserter hand 1, fast-transport-belt stack 1, moving, side-exit, far",
    "normal inserter hand 1, fast-transport-belt stack 2, moving, side-exit, far",
    "normal inserter hand 1, fast-transport-belt stack 3, moving, side-exit, far",
    "normal inserter hand 1, fast-transport-belt stack 4, moving, side-exit, far",
    "normal inserter hand 4, fast-transport-belt stack 1, moving, side-exit, far",
    "normal inserter hand 4, fast-transport-belt stack 4, moving, side-exit, far",
    "normal inserter hand 4, express-transport-belt stack 1, moving, side-exit, far",
    "normal inserter hand 4, fast-transport-belt stack 1, backed, side-exit, far",
    "epic inserter hand 4, fast-transport-belt stack 1, backed, side-exit, far",
    "normal inserter hand 1, transport-belt stack 1, moving, side-straight, far",
    "normal inserter hand 1, transport-belt stack 2, moving, side-straight, far",
    "normal inserter hand 1, transport-belt stack 3, moving, side-straight, far",
    "normal inserter hand 1, transport-belt stack 4, moving, side-straight, far",
    "normal inserter hand 4, express-transport-belt stack 1, backed, side-straight, far",
    "normal inserter hand 4, express-transport-belt stack 1, moving, side-straight, far",
    "normal inserter hand 4, express-transport-belt stack 2, moving, side-straight, far",
    "normal inserter hand 4, express-transport-belt stack 3, moving, side-straight, far",
    "normal inserter hand 4, fast-transport-belt stack 1, moving, side-straight, far",
    "normal inserter hand 4, transport-belt stack 1, moving, side-exit, both",
    "normal inserter hand 4, transport-belt stack 4, moving, side-straight, far",
    "normal inserter hand 1, transport-belt stack 1, moving, side-straight, two-items",
    "normal inserter hand 1, transport-belt stack 2, moving, side-straight, two-items",
    "normal inserter hand 1, transport-belt stack 3, moving, side-straight, two-items",
    "normal inserter hand 1, transport-belt stack 4, moving, side-straight, two-items",
    "normal inserter hand 4, transport-belt stack 4, moving, side-straight, two-items",
    "normal inserter hand 4, fast-transport-belt stack 1, moving, side-straight, two-items",
    "normal inserter hand 4, express-transport-belt stack 1, moving, side-straight, two-items",
    "normal inserter hand 4, express-transport-belt stack 2, moving, side-straight, two-items",
    "normal inserter hand 4, express-transport-belt stack 3, moving, side-straight, two-items",
    "normal inserter hand 4, express-transport-belt stack 1, backed, side-straight, two-items",
    "normal inserter hand 1, express-transport-belt stack 1, moving, side-entrance, two-items",
    "normal inserter hand 1, express-transport-belt stack 2, moving, side-entrance, two-items",
    "normal inserter hand 1, express-transport-belt stack 3, moving, side-entrance, two-items",
    "normal inserter hand 1, express-transport-belt stack 4, moving, side-entrance, two-items",
    "normal inserter hand 1, transport-belt stack 1, moving, side-entrance, two-items",
    "normal inserter hand 1, transport-belt stack 2, moving, side-entrance, two-items",
    "normal inserter hand 1, transport-belt stack 3, moving, side-entrance, two-items",
    "normal inserter hand 1, transport-belt stack 4, moving, side-entrance, two-items",
    "normal inserter hand 4, express-transport-belt stack 1, backed, side-entrance, two-items",
    "normal inserter hand 4, express-transport-belt stack 4, moving, side-entrance, two-items",
    "normal inserter hand 4, transport-belt stack 4, moving, side-entrance, two-items",
    "normal inserter hand 1, fast-transport-belt stack 1, moving, side-exit, two-items",
    "normal inserter hand 1, fast-transport-belt stack 2, moving, side-exit, two-items",
    "normal inserter hand 1, fast-transport-belt stack 3, moving, side-exit, two-items",
    "normal inserter hand 1, fast-transport-belt stack 4, moving, side-exit, two-items",
    "normal inserter hand 4, fast-transport-belt stack 1, moving, side-exit, two-items",
    "normal inserter hand 4, fast-transport-belt stack 4, moving, side-exit, two-items",
    "normal inserter hand 4, express-transport-belt stack 1, moving, side-exit, two-items",
    "normal inserter hand 4, fast-transport-belt stack 1, backed, side-exit, two-items",
    "epic inserter hand 4, fast-transport-belt stack 1, backed, side-exit, two-items",
    "normal inserter hand 1, express-transport-belt stack 1, moving, side-straight, two-items",
    "normal inserter hand 1, express-transport-belt stack 4, moving, side-straight, two-items",
    "rare long-handed-inserter hand 1, transport-belt stack 1, moving, side-exit, two-items",
    "uncommon long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, side-exit, two-items",
    "normal inserter hand 1, express-transport-belt stack 2, moving, side-straight, two-items",
    "normal inserter hand 1, express-transport-belt stack 3, moving, side-straight, two-items",
    "rare long-handed-inserter hand 1, transport-belt stack 2, moving, side-exit, two-items",
    "rare long-handed-inserter hand 1, transport-belt stack 3, moving, side-exit, two-items",
    "rare long-handed-inserter hand 1, transport-belt stack 4, moving, side-exit, two-items",
    "uncommon inserter hand 4, fast-transport-belt stack 2, moving, side-exit, two-items",
    "uncommon inserter hand 4, fast-transport-belt stack 3, moving, side-exit, two-items",
    "epic inserter hand 4, transport-belt stack 1, moving, front-entrance, both",
    "uncommon bulk-inserter hand 10, transport-belt stack 1, backed, front-entrance, both",
    "uncommon bulk-inserter hand 12, transport-belt stack 1, backed, front-entrance, both",
    "uncommon stack-inserter hand 15, transport-belt stack 1, backed, front-entrance, both",
    "uncommon stack-inserter hand 16, transport-belt stack 1, backed, front-entrance, both",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, front-entrance, both",
    "normal fast-inserter hand 4, fast-transport-belt stack 1, moving, front-entrance, both",
    "rare inserter hand 4, transport-belt stack 1, moving, over-hood-exit, both",
    "rare inserter hand 4, transport-belt stack 2, moving, over-hood-exit, both",
    "rare inserter hand 4, transport-belt stack 3, moving, over-hood-exit, both",
    "rare inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "epic inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal fast-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal bulk-inserter hand 10, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal bulk-inserter hand 12, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal stack-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal stack-inserter hand 16, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "rare inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "epic inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "normal bulk-inserter hand 12, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "normal stack-inserter hand 15, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "normal stack-inserter hand 16, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "rare inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "epic inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "normal bulk-inserter hand 10, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "normal bulk-inserter hand 12, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "normal stack-inserter hand 16, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "normal stack-inserter hand 15, fast-transport-belt stack 4, moving, over-hood-exit, both",
    "normal stack-inserter hand 16, fast-transport-belt stack 4, moving, over-hood-exit, both",
    "rare inserter hand 4, transport-belt stack 2, moving, over-hood-exit, near",
    "rare inserter hand 4, transport-belt stack 3, moving, over-hood-exit, near",
    "rare inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, near",
    "epic inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, near",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, near",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, near",
    "rare inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, near",
    "epic inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, near",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, near",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, near",
    "rare inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, near",
    "epic inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, near",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, near",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, near",
    "rare inserter hand 4, transport-belt stack 2, moving, over-hood-exit, far",
    "rare inserter hand 4, transport-belt stack 3, moving, over-hood-exit, far",
    "rare inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, far",
    "epic inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, far",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, far",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, far",
    "rare inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, far",
    "epic inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, far",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, far",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, far",
    "rare inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, far",
    "epic inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, far",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, far",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, far",
    "rare inserter hand 4, transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic inserter hand 4, transport-belt stack 2, moving, over-hood-exit, two-items",
    "rare inserter hand 4, transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic inserter hand 4, transport-belt stack 3, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "rare inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "epic inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "rare inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "rare inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, fast-transport-belt stack 4, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, fast-transport-belt stack 4, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, express-transport-belt stack 2, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, express-transport-belt stack 3, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, turbo-transport-belt stack 1, moving, over-hood-exit, two-items",
    "epic inserter hand 1, turbo-transport-belt stack 1, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 1, turbo-transport-belt stack 1, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, turbo-transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic inserter hand 1, turbo-transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic inserter hand 4, turbo-transport-belt stack 2, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 1, turbo-transport-belt stack 2, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, turbo-transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic inserter hand 1, turbo-transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic inserter hand 4, turbo-transport-belt stack 3, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 1, turbo-transport-belt stack 3, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "epic inserter hand 1, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "epic inserter hand 4, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 1, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-upstream, both",
    "uncommon bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-right-upstream, both",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-upstream, both",
    "rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-right-upstream, both",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-upstream, near",
    "uncommon bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-right-upstream, near",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-upstream, near",
    "rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-right-upstream, near",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, both",
    "epic fast-inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, both",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, both",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, both",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, near",
    "epic fast-inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, near",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, near",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, near",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "uncommon long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "epic long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "rare bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-upstream, both",
    "uncommon bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-left-upstream, both",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-upstream, both",
    "rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-left-upstream, both",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-upstream, far",
    "uncommon bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-left-upstream, far",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-upstream, far",
    "rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-left-upstream, far",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, both",
    "epic fast-inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, both",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, both",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, both",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "uncommon long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "epic long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "rare bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, far",
    "epic fast-inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, far",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, far",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, far",
];

/** A recording of the legendary stack inserter in which the simulator differs from the game */
export interface BeltPickupMismatch {
    /** The pickup, by its key text */
    readonly key: string;
    /** The recording, by its id, and where it first differs */
    readonly trace: string;
    readonly sample: number;
    readonly what: string;
}

/**
 * The known mismatches of the legendary stack inserter. It is never refused, so it keeps generating there, and it keeps
 * its "not tested" warning. For any other inserter a mismatch belongs in BELT_PICKUP_NOT_ADMITTED.
 */
export const BELT_PICKUP_KNOWN_MISMATCHES: readonly BeltPickupMismatch[] = [
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 2, backed, side-straight, both", trace: "matrix/fast-s2-backed-lboth/52", sample: 34, what: "lane stock" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 2, backed, side-straight, both", trace: "matrix/fast-s2-backed-lboth/53", sample: 34, what: "lane stock" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 1, backed, side-exit, both", trace: "underground-both-lanes/transport-s1-backed-lboth-exit/53", sample: 10, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 1, moving, side-exit, both", trace: "underground-both-lanes/transport-s1-moving-lboth-exit/53", sample: 8, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 2, backed, side-exit, both", trace: "underground-both-lanes/transport-s2-backed-lboth-exit/53", sample: 10, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 2, moving, side-exit, both", trace: "underground-both-lanes/transport-s2-moving-lboth-exit/53", sample: 8, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 3, backed, side-exit, both", trace: "underground-both-lanes/transport-s3-backed-lboth-exit/53", sample: 18, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 3, moving, side-exit, both", trace: "underground-both-lanes/transport-s3-moving-lboth-exit/53", sample: 8, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 4, backed, side-exit, both", trace: "underground-both-lanes/transport-s4-backed-lboth-exit/53", sample: 18, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 4, moving, side-exit, both", trace: "underground-both-lanes/transport-s4-moving-lboth-exit/53", sample: 32, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 3, moving, side-exit, both", trace: "underground-both-lanes/fast-s3-moving-lboth-exit/52", sample: 36, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 1, backed, side-exit, both", trace: "underground-both-lanes/transport-s1-backed-lboth-exit/52", sample: 10, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 1, moving, side-exit, both", trace: "underground-both-lanes/transport-s1-moving-lboth-exit/52", sample: 8, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 2, backed, side-exit, both", trace: "underground-both-lanes/transport-s2-backed-lboth-exit/52", sample: 10, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 2, moving, side-exit, both", trace: "underground-both-lanes/transport-s2-moving-lboth-exit/52", sample: 8, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 3, backed, side-exit, both", trace: "underground-both-lanes/transport-s3-backed-lboth-exit/52", sample: 18, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 3, moving, side-exit, both", trace: "underground-both-lanes/transport-s3-moving-lboth-exit/52", sample: 8, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 1, moving, front-entrance, both", trace: "in-line-one-item/transport-s1-moving-lboth-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 1, moving, front-entrance, both", trace: "in-line-one-item/transport-s1-moving-lboth-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 1, moving, front-entrance, both", trace: "in-line-one-item/transport-s1-moving-lboth-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 2, moving, front-entrance, both", trace: "in-line-one-item/transport-s2-moving-lboth-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 2, moving, front-entrance, both", trace: "in-line-one-item/transport-s2-moving-lboth-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 2, moving, front-entrance, both", trace: "in-line-one-item/transport-s2-moving-lboth-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 3, moving, front-entrance, both", trace: "in-line-one-item/transport-s3-moving-lboth-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 3, moving, front-entrance, both", trace: "in-line-one-item/transport-s3-moving-lboth-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 3, moving, front-entrance, both", trace: "in-line-one-item/transport-s3-moving-lboth-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 4, moving, front-entrance, both", trace: "in-line-one-item/transport-s4-moving-lboth-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 4, moving, front-entrance, both", trace: "in-line-one-item/transport-s4-moving-lboth-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 4, moving, front-entrance, both", trace: "in-line-one-item/transport-s4-moving-lboth-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 1, moving, front-entrance, both", trace: "in-line-one-item/fast-s1-moving-lboth-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 1, moving, front-entrance, both", trace: "in-line-one-item/fast-s1-moving-lboth-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 1, moving, front-entrance, both", trace: "in-line-one-item/fast-s1-moving-lboth-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 2, moving, front-entrance, both", trace: "in-line-one-item/fast-s2-moving-lboth-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 2, moving, front-entrance, both", trace: "in-line-one-item/fast-s2-moving-lboth-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 2, moving, front-entrance, both", trace: "in-line-one-item/fast-s2-moving-lboth-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 3, moving, front-entrance, both", trace: "in-line-one-item/fast-s3-moving-lboth-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 3, moving, front-entrance, both", trace: "in-line-one-item/fast-s3-moving-lboth-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 3, moving, front-entrance, both", trace: "in-line-one-item/fast-s3-moving-lboth-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 4, moving, front-entrance, both", trace: "in-line-one-item/fast-s4-moving-lboth-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 4, moving, front-entrance, both", trace: "in-line-one-item/fast-s4-moving-lboth-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 4, moving, front-entrance, both", trace: "in-line-one-item/fast-s4-moving-lboth-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, both", trace: "start-phase/turbo-s4-moving-lboth-front-entrance-w401/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, both", trace: "start-phase/turbo-s4-moving-lboth-front-entrance-w403/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, both", trace: "start-phase/turbo-s4-moving-lboth-front-entrance-w405/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, both", trace: "start-phase/turbo-s4-moving-lboth-front-entrance-w407/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 1, moving, front-entrance, near", trace: "in-line-one-item/transport-s1-moving-l1-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 1, moving, front-entrance, near", trace: "in-line-one-item/transport-s1-moving-l1-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 1, moving, front-entrance, near", trace: "in-line-one-item/transport-s1-moving-l1-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 2, moving, front-entrance, near", trace: "in-line-one-item/transport-s2-moving-l1-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 2, moving, front-entrance, near", trace: "in-line-one-item/transport-s2-moving-l1-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 2, moving, front-entrance, near", trace: "in-line-one-item/transport-s2-moving-l1-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 3, moving, front-entrance, near", trace: "in-line-one-item/transport-s3-moving-l1-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 3, moving, front-entrance, near", trace: "in-line-one-item/transport-s3-moving-l1-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 3, moving, front-entrance, near", trace: "in-line-one-item/transport-s3-moving-l1-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 4, moving, front-entrance, near", trace: "in-line-one-item/transport-s4-moving-l1-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 4, moving, front-entrance, near", trace: "in-line-one-item/transport-s4-moving-l1-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 4, moving, front-entrance, near", trace: "in-line-one-item/transport-s4-moving-l1-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 1, moving, front-entrance, near", trace: "in-line-one-item/fast-s1-moving-l1-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 1, moving, front-entrance, near", trace: "in-line-one-item/fast-s1-moving-l1-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 1, moving, front-entrance, near", trace: "in-line-one-item/fast-s1-moving-l1-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 2, moving, front-entrance, near", trace: "in-line-one-item/fast-s2-moving-l1-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 2, moving, front-entrance, near", trace: "in-line-one-item/fast-s2-moving-l1-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 2, moving, front-entrance, near", trace: "in-line-one-item/fast-s2-moving-l1-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 3, moving, front-entrance, near", trace: "in-line-one-item/fast-s3-moving-l1-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 3, moving, front-entrance, near", trace: "in-line-one-item/fast-s3-moving-l1-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 3, moving, front-entrance, near", trace: "in-line-one-item/fast-s3-moving-l1-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 4, moving, front-entrance, near", trace: "in-line-one-item/fast-s4-moving-l1-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 4, moving, front-entrance, near", trace: "in-line-one-item/fast-s4-moving-l1-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 4, moving, front-entrance, near", trace: "in-line-one-item/fast-s4-moving-l1-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, near", trace: "start-phase/turbo-s4-moving-l1-front-entrance-w401/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, near", trace: "start-phase/turbo-s4-moving-l1-front-entrance-w403/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, near", trace: "start-phase/turbo-s4-moving-l1-front-entrance-w405/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, near", trace: "start-phase/turbo-s4-moving-l1-front-entrance-w407/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 1, moving, front-entrance, far", trace: "in-line-one-item/transport-s1-moving-l2-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 1, moving, front-entrance, far", trace: "in-line-one-item/transport-s1-moving-l2-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 1, moving, front-entrance, far", trace: "in-line-one-item/transport-s1-moving-l2-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 2, moving, front-entrance, far", trace: "in-line-one-item/transport-s2-moving-l2-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 2, moving, front-entrance, far", trace: "in-line-one-item/transport-s2-moving-l2-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 2, moving, front-entrance, far", trace: "in-line-one-item/transport-s2-moving-l2-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 3, moving, front-entrance, far", trace: "in-line-one-item/transport-s3-moving-l2-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 3, moving, front-entrance, far", trace: "in-line-one-item/transport-s3-moving-l2-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 3, moving, front-entrance, far", trace: "in-line-one-item/transport-s3-moving-l2-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 4, moving, front-entrance, far", trace: "in-line-one-item/transport-s4-moving-l2-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 4, moving, front-entrance, far", trace: "in-line-one-item/transport-s4-moving-l2-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 4, moving, front-entrance, far", trace: "in-line-one-item/transport-s4-moving-l2-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 1, moving, front-entrance, far", trace: "in-line-one-item/fast-s1-moving-l2-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 1, moving, front-entrance, far", trace: "in-line-one-item/fast-s1-moving-l2-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 1, moving, front-entrance, far", trace: "in-line-one-item/fast-s1-moving-l2-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 2, moving, front-entrance, far", trace: "in-line-one-item/fast-s2-moving-l2-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 2, moving, front-entrance, far", trace: "in-line-one-item/fast-s2-moving-l2-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 2, moving, front-entrance, far", trace: "in-line-one-item/fast-s2-moving-l2-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 3, moving, front-entrance, far", trace: "in-line-one-item/fast-s3-moving-l2-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 3, moving, front-entrance, far", trace: "in-line-one-item/fast-s3-moving-l2-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 3, moving, front-entrance, far", trace: "in-line-one-item/fast-s3-moving-l2-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 4, moving, front-entrance, far", trace: "in-line-one-item/fast-s4-moving-l2-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 4, moving, front-entrance, far", trace: "in-line-one-item/fast-s4-moving-l2-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 4, moving, front-entrance, far", trace: "in-line-one-item/fast-s4-moving-l2-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, far", trace: "start-phase/turbo-s4-moving-l2-front-entrance-w401/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, far", trace: "start-phase/turbo-s4-moving-l2-front-entrance-w403/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, far", trace: "start-phase/turbo-s4-moving-l2-front-entrance-w405/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, far", trace: "start-phase/turbo-s4-moving-l2-front-entrance-w407/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s1-moving-ltwo-front-entrance-k1of240in480/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s1-moving-ltwo-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s1-moving-ltwo-front-entrance-k1of240in480/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s1-moving-ltwo-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s1-moving-ltwo-front-entrance-k1of240in480/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s1-moving-ltwo-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s2-moving-ltwo-front-entrance-k1of240in480/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s2-moving-ltwo-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s2-moving-ltwo-front-entrance-k1of240in480/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s2-moving-ltwo-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s2-moving-ltwo-front-entrance-k1of240in480/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s2-moving-ltwo-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s3-moving-ltwo-front-entrance-k1of240in480/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s3-moving-ltwo-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s3-moving-ltwo-front-entrance-k1of240in480/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s3-moving-ltwo-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s3-moving-ltwo-front-entrance-k1of240in480/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s3-moving-ltwo-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s4-moving-ltwo-front-entrance-k1of240in480/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s4-moving-ltwo-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s4-moving-ltwo-front-entrance-k1of240in480/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s4-moving-ltwo-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items-keep/transport-s4-moving-ltwo-front-entrance-k1of240in480/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items/transport-s4-moving-ltwo-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s1-moving-ltwo-front-entrance-k1of240in480/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s1-moving-ltwo-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s1-moving-ltwo-front-entrance-k1of240in480/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s1-moving-ltwo-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s1-moving-ltwo-front-entrance-k1of240in480/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 1, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s1-moving-ltwo-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s2-moving-ltwo-front-entrance-k1of240in480/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s2-moving-ltwo-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s2-moving-ltwo-front-entrance-k1of240in480/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s2-moving-ltwo-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s2-moving-ltwo-front-entrance-k1of240in480/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 2, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s2-moving-ltwo-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s3-moving-ltwo-front-entrance-k1of240in480/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s3-moving-ltwo-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s3-moving-ltwo-front-entrance-k1of240in480/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s3-moving-ltwo-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s3-moving-ltwo-front-entrance-k1of240in480/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 3, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s3-moving-ltwo-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s4-moving-ltwo-front-entrance-k1of240in480/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 4, fast-transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s4-moving-ltwo-front-entrance/54", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s4-moving-ltwo-front-entrance-k1of240in480/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 15, fast-transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s4-moving-ltwo-front-entrance/53", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items-keep/fast-s4-moving-ltwo-front-entrance-k1of240in480/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, fast-transport-belt stack 4, moving, front-entrance, two-items", trace: "in-line-two-items/fast-s4-moving-ltwo-front-entrance/52", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, two-items", trace: "start-phase/turbo-s4-moving-ltwo-front-entrance-w401/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, two-items", trace: "start-phase/turbo-s4-moving-ltwo-front-entrance-w403/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, two-items", trace: "start-phase/turbo-s4-moving-ltwo-front-entrance-w405/9", sample: 1, what: "held count" },
    { key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4, moving, front-entrance, two-items", trace: "start-phase/turbo-s4-moving-ltwo-front-entrance-w407/9", sample: 1, what: "held count" },
];

/** The recorded place of a layout and lane use, undefined where nothing was recorded */
export function beltPickupPlaceOf(layout: string, lanes: BeltPickupKey["lanes"], places: readonly BeltPickupPlace[] = BELT_PICKUP_PLACES): BeltPickupPlace | undefined {
    return places.find(place => place.layout === layout && place.lanes === lanes);
}

/** The hands recorded for a kind in any place, smallest first; empty for a kind that was not recorded */
export function beltPickupHandsOfKind(kind: string, places: readonly BeltPickupPlace[] = BELT_PICKUP_PLACES): readonly number[] {
    return [...new Set(places.flatMap(place => place.hands[kind] ?? []))].sort((a, b) => a - b);
}

/** The hands recorded for a kind in a layout and lane use. Where the kind was not recorded it is the largest hand recorded elsewhere. */
export function beltPickupRecordedHands(kind: string, layout: string, lanes: BeltPickupKey["lanes"], places: readonly BeltPickupPlace[] = BELT_PICKUP_PLACES): readonly number[] {
    return beltPickupPlaceOf(layout, lanes, places)?.hands[kind] ?? beltPickupHandsOfKind(kind, places).slice(-1);
}

/** Whether the recordings of a place hold this pickup */
export function beltPickupPlaceHolds(place: BeltPickupPlace, key: BeltPickupKey): boolean {
    return place.layout === key.layout && place.lanes === key.lanes && (place.hands[key.kind] ?? []).includes(key.hand)
        && place.qualities.includes(key.quality) && place.belts.includes(key.belt) && place.stacks.includes(key.stack) && place.supplies.includes(key.supply);
}

/** Whether the game recordings hold this pickup */
export function beltPickupKeyRecorded(key: BeltPickupKey, places: readonly BeltPickupPlace[] = BELT_PICKUP_PLACES): boolean {
    return places.some(place => beltPickupPlaceHolds(place, key));
}

/** Whether the simulator runs this pickup: recorded, and not in the list of the pickups that differ from the game */
export function beltPickupKeyAdmitted(key: BeltPickupKey, not_admitted: readonly string[] = BELT_PICKUP_NOT_ADMITTED, places: readonly BeltPickupPlace[] = BELT_PICKUP_PLACES): boolean {
    return beltPickupKeyRecorded(key, places) && !not_admitted.includes(beltPickupKeyText(key));
}

/** Every recorded pickup, each once */
export function beltPickupRecordedKeys(places: readonly BeltPickupPlace[] = BELT_PICKUP_PLACES): BeltPickupKey[] {
    return places.flatMap(({ layout, lanes, hands, qualities, belts, stacks, supplies }) => Object.entries(hands).flatMap(([kind, of_kind]) =>
        qualities.flatMap(quality => of_kind.flatMap(hand => belts.flatMap(belt => stacks.flatMap(stack =>
            supplies.map(supply => ({ kind, quality, hand, belt, stack, supply, layout, lanes }))))))));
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
