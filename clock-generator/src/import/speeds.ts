/**
 * The speeds of a pasted blueprint: what each machine, drill and rocket silo makes of its own modules and of the beacons
 * around it.
 *
 * `speedsOf` takes the entities the paste dialog read, the world they stand in and the prototype rows of the game data.
 * For each crafting machine, mining drill and rocket silo it gives the crafting speed (the speed bonus of a drill), the
 * productivity that modules and beacons give, the change in energy consumption of a machine that burns nutrients, and
 * the beacons that reach it. Research and the 300% cap of productivity are not here.
 *
 * A value that no game read holds carries a mark: `unread` lists the field and a reason code for each. The codes are
 * not user text; the words are the paste dialog's. The function is pure and total: the same input gives the same output,
 * rows are sorted by entity number, and what it cannot compute is a listed problem, not a throw.
 *
 * An effect of modules and beacons is a whole number of 1/10000, rounded three times as the game rounds it:
 * 1. each module: its value x the quality factor (a 32-bit float), to the nearest whole number, halves away from zero;
 * 2. each beacon: the sum of its modules x its efficiency (32-bit floats), cut toward zero;
 * 3. each beacon prototype: the sum of its beacons x the profile entry, to the nearest again. The data file writes 14 of
 *    the 100 entries with float noise (0.44719999999999993 for the game's 0.4472), which `profileEntry` takes off.
 * Speed, consumption and productivity all follow this. With it the speeds of all 73 recorded cells are the game's.
 *
 * All other arithmetic is exact, on numbers read from their shortest decimal string. The numbers that leave this module are fractions.
 */
import Fraction, { gcdBig } from "../data-types/fraction";
import { MiningDrillType } from "../common/entity-types";
import { entitiesByNumber, ofKind, type BuildEntity } from "./build-entity";
import type { BuildWorld, PlacedEntity, Tile } from "./world";

// ---------------------------------------------------------------- the game data this step reads

type SpeedEffect = "consumption" | "speed" | "productivity" | "pollution" | "quality";

const EFFECTS: readonly SpeedEffect[] = ["consumption", "speed", "productivity", "pollution", "quality"];

type EffectRow = Partial<Record<SpeedEffect, number>>;

/** A quality. The multipliers the game data leaves out are read as the game's defaults. */
type QualityRow = {
    level: number;
    default_multiplier?: number;
    beacon_module_slots_bonus?: number;
    beacon_supply_area_distance_bonus?: number;
} & Partial<Record<`module_${SpeedEffect}_multiplier`, number>>;

/** A module. `<effect>_quality_multiplier` is how much of the quality's multiplier an effect takes: 1 for a benefit, else 0, when left out. */
type ModuleRow = {
    category: string;
    effect: EffectRow;
} & Partial<Record<`${SpeedEffect}_quality_multiplier`, number>>;

type BeaconRow = {
    distribution_effectivity: number;
    distribution_effectivity_bonus_per_quality_level?: number;
    supply_area_distance: number;
    module_slots: number;
    /** An effect list left out lets every effect through */
    allowed_effects?: readonly SpeedEffect[];
    /** Left out, a profile of one entry that is 1 */
    profile?: readonly number[];
    beacon_counter?: string;
    quality_affects_module_slots?: boolean;
    quality_affects_supply_area_distance?: boolean;
};

/** A crafting machine, a rocket silo or a mining drill */
type ReceiverRow = {
    crafting_speed?: number;
    /** Left out: no module slot */
    module_slots?: number;
    /** Left out: no effect on a crafting machine or a rocket silo, every effect on a mining drill */
    allowed_effects?: readonly SpeedEffect[];
    effect_receiver?: {
        base_effect?: EffectRow;
        uses_module_effects?: boolean;
        uses_beacon_effects?: boolean;
    };
    burner_fuel_categories?: readonly string[];
};

/** The sections of the game data that this step reads, with the game's own property names */
export type SpeedData = {
    quality: Readonly<Record<string, QualityRow>>;
    module: Readonly<Record<string, ModuleRow>>;
    beacon: Readonly<Record<string, BeaconRow>>;
    crafting_machine: Readonly<Record<string, ReceiverRow>>;
    rocket_silo: Readonly<Record<string, ReceiverRow>>;
    "mining-drill": Readonly<Record<string, ReceiverRow>>;
};

// ---------------------------------------------------------------- what comes out

type SpeedField = "crafting_speed" | "speed_bonus" | "productivity" | "energy_consumption_bonus";

/**
 * Why a value has no game read.
 * - beacon-mix: beacons of different kinds or contents reach the machine
 * - quality: a combination of qualities that no read of the game holds
 * - effect-limit: the total of an effect hit the lowest value the game allows
 * - receiver-flags: the machine ignores the modules or the beacons it has
 * - allowed-effects: a list of allowed effects dropped an effect of a module or a beacon
 * - module-request: a request for modules that the game cannot fill as written
 * - consumption-not-read: no read of the game holds a change in energy consumption
 */
type UnreadReason =
    | "beacon-mix"
    | "quality"
    | "effect-limit"
    | "receiver-flags"
    | "allowed-effects"
    | "module-request"
    | "consumption-not-read";

const REASONS: readonly UnreadReason[] = [
    "beacon-mix",
    "quality",
    "effect-limit",
    "receiver-flags",
    "allowed-effects",
    "module-request",
    "consumption-not-read",
];

type Unread = { field: SpeedField; reason: UnreadReason };

/**
 * One row for a crafting machine, a rocket silo or a mining drill.
 * - `beacons`: the entity numbers of the beacons that count for this row, sorted
 * - `crafting_speed` (machines and the silo) or `speed_bonus` (drills; the multiplier less 1)
 * - `productivity`: percent; the machine's base effect and the productivity its modules and beacons give, with no research and no cap
 * - `energy_consumption_bonus`: percent; only for a machine that burns nutrients
 * - `unread`: sorted by field and reason; empty where every value has a game read
 */
export type SpeedEffectParts = {
    base: Fraction;
    modules: Fraction;
    beacons: Fraction;
    /** Minimum allowed total in percent (-80 for speed and consumption) */
    min: number;
    /** Effective total in percent after the minimum */
    total: Fraction;
};

export type ModuleEffectPart = {
    item: string;
    quality: string;
    count: number;
    /** Effective per-module bonus in percent (0 when ignored or disallowed) */
    speed: Fraction;
    productivity: Fraction;
    energy: Fraction;
};

export type BeaconGroupPart = {
    prototype: string;
    quality: string;
    count: number;
    efficiency: Fraction;
    modules: ModuleEffectPart[];
    /** Bonus transmitted by one beacon before the beacon-count profile, in percent */
    passed: { speed: Fraction; productivity: Fraction; energy: Fraction };
};

export type BeaconPrototypePart = {
    prototype: string;
    count: number;
    profile: number;
    groups: BeaconGroupPart[];
    /** Effective bonus of all beacons of this prototype after profile rounding, in percent */
    given: { speed: Fraction; productivity: Fraction; energy: Fraction };
};

export type SpeedParts = {
    base_speed?: Fraction;
    quality_multiplier?: Fraction;
    quality_speed?: Fraction;
    speed: SpeedEffectParts;
    productivity: Omit<SpeedEffectParts, "min">;
    energy?: SpeedEffectParts;
    own_modules: ModuleEffectPart[];
    beacon_prototypes: BeaconPrototypePart[];
};

export type SpeedRow = {
    entity_number: number;
    beacons: number[];
    crafting_speed?: Fraction;
    speed_bonus?: Fraction;
    productivity: Fraction;
    energy_consumption_bonus?: Fraction;
    parts: SpeedParts;
    unread: Unread[];
};

type SpeedProblemCode =
    /** The world has no tiles for the entity, so nothing can reach it */
    | "not-placed"
    /** The game data has no row for the entity, or the row lacks a crafting speed */
    | "no-data"
    /** A beacon whose footprint is not square */
    | "beacon-not-square"
    /** A quality that the game data does not list */
    | "unknown-quality";

type SpeedProblem = { entity_number: number; problem: SpeedProblemCode };

/** The entities in the supply area of a beacon by number, sorted; also those that take nothing from a beacon */
export type BeaconReach = { entity_number: number; reaches: number[] };

/** `beacon_reach` has the beacons that reach an entity, and is absent where there is none */
export type SpeedResult = { rows: SpeedRow[]; problems: SpeedProblem[]; quality_module_owners?: number[]; beacon_reach?: BeaconReach[] };

// ---------------------------------------------------------------- the rules that are written down once

/** Effects are whole numbers of 1 / EFFECT_SCALE */
export const EFFECT_SCALE = 10_000;

/** A beacon with no module in it counts in the number of beacons that reach a machine */
export const COUNT_EMPTY_BEACONS = true;

/** A beacon with modules that give no speed (efficiency modules) counts in the number of beacons that reach a machine */
export const COUNT_NO_SPEED_BEACONS = true;

/** The lowest total of the speed and the consumption effect: -80% */
export const EFFECT_LOW = -8_000;

/** The factor of a quality level on a machine's own speed and on a module's benefit: 1 + 0.3 for each level */
export const QUALITY_STEP = 0.3;

/** The modules a request of a machine, a beacon and a drill puts in the module inventory */
export const MODULE_INVENTORY = { machine: 4, beacon: 1, drill: 2 } as const;

type ModuleOwner = "machine" | "silo" | "drill" | "beacon";

/** The effects that an entity lets through. A list left out lets every effect through on a drill and none on the others (BeaconPrototype's default, api-015-005). */
export const allowedEffectsOf = ({ allowed_effects }: Pick<ReceiverRow, "allowed_effects">, owner: ModuleOwner): readonly SpeedEffect[] =>
    allowed_effects ?? (owner === "drill" ? EFFECTS : []);

/** Whether an entity's list of allowed effects drops an effect of a module that counts: a negative quality or pollution effect does not */
const isDropped = (effect: SpeedEffect, value: number, allowed: readonly SpeedEffect[]): boolean =>
    value !== 0 && !allowed.includes(effect) && !((effect === "quality" || effect === "pollution") && value < 0);

/** Whether an entity with these allowed effects takes a module with this effect */
export const takesModule = (effect: EffectRow, allowed: readonly SpeedEffect[]): boolean => !EFFECTS.some(name => isDropped(name, effect[name] ?? 0, allowed));

/** The drills that the configuration knows */
const DRILL_NAMES: readonly string[] = Object.values(MiningDrillType);

// ---------------------------------------------------------------- exact numbers

type Ratio = { n: bigint; d: bigint };

function ratio(n: bigint, d: bigint = 1n): Ratio {
    const sign = d < 0n ? -1n : 1n;
    const divisor = gcdBig(n, d) || 1n;
    return { n: (sign * n) / divisor, d: (sign * d) / divisor };
}

const ZERO = ratio(0n);
const ONE = ratio(1n);
const add = (a: Ratio, b: Ratio): Ratio => ratio(a.n * b.d + b.n * a.d, a.d * b.d);
const multiply = (a: Ratio, b: Ratio): Ratio => ratio(a.n * b.n, a.d * b.d);

/** A number of the game data, from its shortest decimal string; a number that is not finite is 0 */
function decimal(value: number): Ratio {
    if (!Number.isFinite(value)) return ZERO;
    const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(value));
    if (!match) return ZERO;
    const [, sign, whole, part = "", exponent = "0"] = match;
    const digits = BigInt(whole + part);
    const scale = part.length - Number(exponent);
    const signed = sign === "-" ? -digits : digits;
    return scale >= 0 ? ratio(signed, 10n ** BigInt(scale)) : ratio(signed * 10n ** BigInt(-scale));
}

/** A whole number of `1 / scale` */
const share = (whole: number, scale: number): Ratio => ratio(BigInt(whole), BigInt(scale));

function toFraction(value: Ratio): Fraction {
    const safe = (x: bigint) => x >= BigInt(Number.MIN_SAFE_INTEGER) && x <= BigInt(Number.MAX_SAFE_INTEGER);
    return safe(value.n) && safe(value.d) ? new Fraction(Number(value.n), Number(value.d)) : new Fraction(Number(value.n) / Number(value.d));
}

// ---------------------------------------------------------------- the game's rounding of effects

/** The nearest whole number, halves away from zero; a number that is not finite is 0 */
function nearest(value: number): number {
    if (!Number.isFinite(value)) return 0;
    const whole = Math.trunc(value);
    return Math.abs(value - whole) >= 0.5 ? whole + Math.sign(value) : whole;
}

/** What one module gives at a quality, in whole 1/10000 */
const moduleEffect = (value: number, quality_factor: number): number => nearest(nearest(value * EFFECT_SCALE) * Math.fround(quality_factor));

/** What one beacon passes on of the sum of its modules, before the profile */
const beaconEffect = (modules: number, efficiency: number): number => Math.trunc(Math.fround(Math.fround(modules) * Math.fround(efficiency)));

/** A profile entry without the float noise of the data file: 12 significant digits, more than an entry is written with */
const profileEntry = (value: number): number => Number(value.toPrecision(12));

/** What all beacons of one prototype give a machine together */
const prototypeEffect = (beacons: number, profile_entry: number): number => nearest(beacons * profile_entry);

// ---------------------------------------------------------------- reading the data and the entities

const has = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

function rowOf<T>(section: Readonly<Record<string, T>>, name: string): T | undefined {
    return has(section, name) ? section[name] : undefined;
}

type QualityInfo = { name: string; row: QualityRow | undefined; level: number; known: boolean };

type Modules = { items: { item: string; quality: string }[]; bad: boolean };

/** Each effect in whole 1/10000 */
type Effects = Record<SpeedEffect, number>;

type BeaconModuleGroup = { item: string; quality: string; count: number; speed: number; productivity: number; energy: number };

type BeaconInfo = {
    entity: PlacedEntity;
    row: BeaconRow;
    quality: QualityInfo;
    efficiency: Fraction;
    modules: Modules;
    module_groups: BeaconModuleGroup[];
    speed_module_of_pair: Modules["items"][number] | undefined;
    /** A module of this beacon has an effect that the beacon's own list of allowed effects drops (not a negative quality or pollution effect) */
    drops_an_effect: boolean;
    /** The effects of this beacon's modules that it lets through, each at the beacon's efficiency */
    passed: Effects;
    area: Tile[];
    counter: string;
    /** The module slots of the beacon at its quality */
    slots: number;
    /** It holds modules and every one is an efficiency module */
    efficiency_only: boolean;
    /** One of its modules has a speed effect */
    has_speed: boolean;
};

const zeroEffects = (): Effects => ({ consumption: 0, speed: 0, productivity: 0, pollution: 0, quality: 0 });

function benefit(effect: SpeedEffect, value: number): boolean {
    return effect === "consumption" || effect === "pollution" ? value < 0 : value > 0;
}

export function speedsOf(entities: readonly BuildEntity[], world: BuildWorld, data: SpeedData): SpeedResult {
    const problems = new Map<string, SpeedProblem>();
    const problem = (entity_number: number, code: SpeedProblemCode) => problems.set(`${entity_number}/${code}`, { entity_number, problem: code });

    const reads = entitiesByNumber(entities);

    const qualityOf = (owner: number, name: string): QualityInfo => {
        const row = rowOf(data.quality, name);
        if (!row) problem(owner, "unknown-quality");
        return { name, row, level: row ? row.level : 0, known: row !== undefined };
    };

    /** A module's effects at a quality, each times 1 + (the quality's multiplier - 1) x the share the module takes */
    const effectsOfModule = (item: string, quality: QualityInfo): Effects => {
        const module_row = rowOf(data.module, item);
        const effects = zeroEffects();
        if (!module_row) return effects;
        for (const effect of EFFECTS) {
            const value = module_row.effect[effect] ?? 0;
            if (value === 0) continue;
            const taken = module_row[`${effect}_quality_multiplier`] ?? (benefit(effect, value) ? 1 : 0);
            const multiplier = quality.row?.[`module_${effect}_multiplier`] ?? quality.row?.default_multiplier ?? 1 + QUALITY_STEP * quality.level;
            effects[effect] = moduleEffect(value, 1 + (multiplier - 1) * taken);
        }
        return effects;
    };

    /**
     * The modules a request puts in the module inventory (the whole entity for a silo, which keeps no number), and whether the request is one the game
     * cannot fill as written. An item that is no module in another inventory (fuel) is left out.
     */
    const modulesOf = (read: BuildEntity | undefined, slots: number, inventory: number | null): Modules => {
        const found: Modules = { items: [], bad: false };
        for (const request of ofKind(read, "beacon", "machine", "drill", "rocket-silo")?.requests ?? []) {
            const is_module = has(data.module, request.item);
            if (inventory !== null && request.inventory !== inventory) {
                if (is_module) found.bad = true;
                continue;
            }
            if (!is_module) {
                if (inventory !== null) found.bad = true;
                continue;
            }
            const count = Number.isInteger(request.count) && (request.count as number) > 0 ? (request.count as number) : 1;
            for (let i = 0; i < count; i += 1) found.items.push({ item: request.item, quality: request.quality });
        }
        if (found.items.length > slots) {
            found.bad = true;
            found.items.length = Math.max(0, slots);
        }
        return found;
    };

    // ------------------------------------------------------------ the beacons
    const beacons: BeaconInfo[] = [];
    for (const entity of world.entities) {
        if (entity.prototype !== "beacon") continue;
        const row = rowOf(data.beacon, entity.name);
        if (!row) {
            problem(entity.entity_number, "no-data");
            continue;
        }
        if (!entity.placed) {
            problem(entity.entity_number, "not-placed");
            continue;
        }
        const xs = new Set(entity.tiles.map(tile => tile.x));
        const ys = new Set(entity.tiles.map(tile => tile.y));
        if (xs.size !== ys.size) {
            problem(entity.entity_number, "beacon-not-square");
            continue;
        }
        const read = reads.get(entity.entity_number);
        const quality = qualityOf(entity.entity_number, read ? read.quality : "normal");
        const slots = row.module_slots + (row.quality_affects_module_slots ? (quality.row?.beacon_module_slots_bonus ?? quality.level) : 0);
        const modules = modulesOf(read, slots, MODULE_INVENTORY.beacon);
        const allowed = allowedEffectsOf(row, "beacon");
        const efficiency = row.distribution_effectivity + (row.distribution_effectivity_bonus_per_quality_level ?? 0) * quality.level;
        const exact_efficiency = toFraction(add(decimal(row.distribution_effectivity), multiply(decimal(row.distribution_effectivity_bonus_per_quality_level ?? 0), ratio(BigInt(quality.level)))));
        const passed = zeroEffects();
        let drops_an_effect = false;
        const module_group_map = new Map<string, BeaconModuleGroup>();
        for (const held of modules.items) {
            const module_quality = qualityOf(entity.entity_number, held.quality);
            const effects = effectsOfModule(held.item, module_quality);
            for (const effect of EFFECTS) {
                if (effects[effect] === 0) continue;
                if (allowed.includes(effect)) passed[effect] += effects[effect];
                else if (isDropped(effect, effects[effect], allowed)) drops_an_effect = true;
            }
            const key = `${held.item}\0${held.quality}`;
            const existing = module_group_map.get(key);
            if (existing) existing.count += 1;
            else module_group_map.set(key, {
                item: held.item, quality: held.quality, count: 1,
                speed: allowed.includes("speed") ? effects.speed : 0,
                productivity: allowed.includes("productivity") ? effects.productivity : 0,
                energy: allowed.includes("consumption") ? effects.consumption : 0,
            });
        }
        const module_groups = [...module_group_map.values()].sort((a, b) => a.item.localeCompare(b.item) || a.quality.localeCompare(b.quality));
        for (const effect of EFFECTS) passed[effect] = beaconEffect(passed[effect], efficiency);
        const distance = row.supply_area_distance + (row.quality_affects_supply_area_distance ? (quality.row?.beacon_supply_area_distance_bonus ?? Math.min(64, Math.max(0, quality.level))) : 0);
        const left = Math.min(...entity.tiles.map(tile => tile.x));
        const top = Math.min(...entity.tiles.map(tile => tile.y));
        const size = xs.size;
        const area: Tile[] = [];
        for (let x = left - distance; x < left + size + distance; x += 1) {
            for (let y = top - distance; y < top + size + distance; y += 1) area.push({ x, y });
        }
        const categories = modules.items.map(held => rowOf(data.module, held.item)?.category);
        const efficiency_only = categories.length > 0 && categories.every(category => category === "efficiency");
        const speed_module_of_pair = categories.length === 2 && categories.includes("efficiency")
            ? modules.items.find((_, index) => categories[index] === "speed")
            : undefined;
        const has_speed = modules.items.some(held => (rowOf(data.module, held.item)?.effect.speed ?? 0) !== 0);
        beacons.push({ entity, row, quality, efficiency: exact_efficiency, modules, module_groups, speed_module_of_pair, drops_an_effect, passed, area, counter: row.beacon_counter ?? "total", slots, efficiency_only, has_speed });
    }

    // the machines, silos and drills each beacon reaches
    const reached_by = new Map<number, BeaconInfo[]>();
    const beacon_reach: BeaconReach[] = [];
    for (const beacon of beacons) {
        const seen = new Set<number>();
        for (const tile of beacon.area) {
            const found = world.entityAt(tile);
            if (!found || found.entity_number === beacon.entity.entity_number || seen.has(found.entity_number)) continue;
            seen.add(found.entity_number);
            const list = reached_by.get(found.entity_number) ?? [];
            list.push(beacon);
            reached_by.set(found.entity_number, list);
        }
        if (seen.size > 0) beacon_reach.push({ entity_number: beacon.entity.entity_number, reaches: [...seen].sort((a, b) => a - b) });
    }

    // ------------------------------------------------------------ the rows
    const rows: SpeedRow[] = [];
    const quality_module_owners: number[] = [];
    for (const entity of world.entities) {
        const kind = receiverKind(entity);
        if (!kind) continue;
        const section = kind === "silo" ? data.rocket_silo : kind === "drill" ? data["mining-drill"] : data.crafting_machine;
        const row = rowOf(section, entity.name);
        const modules = modulesOf(reads.get(entity.entity_number), row?.module_slots ?? 0, kind === "silo" ? null : MODULE_INVENTORY[kind]);
        if (modules.items.some(held => rowOf(data.module, held.item)?.category === "quality")) {
            quality_module_owners.push(entity.entity_number);
        }
        if (!row || (kind !== "drill" && row.crafting_speed === undefined)) {
            problem(entity.entity_number, "no-data");
            continue;
        }
        if (!entity.placed) {
            problem(entity.entity_number, "not-placed");
            continue;
        }
        rows.push(rowFor(entity, kind, row, modules));
    }

    function rowFor(entity: PlacedEntity, kind: "machine" | "silo" | "drill", row: ReceiverRow, own: Modules): SpeedRow {
        const read = reads.get(entity.entity_number);
        const quality = qualityOf(entity.entity_number, read ? read.quality : "normal");
        const flags = row.effect_receiver ?? {};
        const use_modules = flags.uses_module_effects !== false;
        const use_beacons = flags.uses_beacon_effects !== false;
        const allowed = allowedEffectsOf(row, kind);
        const speed_field: SpeedField = kind === "drill" ? "speed_bonus" : "crafting_speed";
        const has_consumption_field = (row.burner_fuel_categories ?? []).includes("nutrients");
        const has_verified_consumption = entity.name === "biochamber";
        const fieldOf = (effect: SpeedEffect): SpeedField | undefined =>
            effect === "speed" ? speed_field : effect === "productivity" ? "productivity" : effect === "consumption" && has_consumption_field ? "energy_consumption_bonus" : undefined;
        const fields: SpeedField[] = [speed_field, "productivity", ...(has_consumption_field ? (["energy_consumption_bonus"] as const) : [])];

        const marks = new Set<string>();
        const mark = (field: SpeedField | undefined, reason: UnreadReason) => {
            if (field) marks.add(`${field}/${reason}`);
        };
        const markEffect = (effect: SpeedEffect, reason: UnreadReason) => mark(fieldOf(effect), reason);
        const markAll = (reason: UnreadReason) => fields.forEach(field => mark(field, reason));

        // the own modules
        const own_qualities = own.items.map(held => qualityOf(entity.entity_number, held.quality));
        const own_effects = own.items.map((held, i) => effectsOfModule(held.item, own_qualities[i]));
        if (own.bad) markAll("module-request");
        if (has_consumption_field && !has_verified_consumption) mark("energy_consumption_bonus", "consumption-not-read");

        // the beacons in reach that count
        const in_reach = (reached_by.get(entity.entity_number) ?? []).filter(beacon => {
            const empty = beacon.modules.items.length === 0;
            const no_speed = !empty && beacon.modules.items.every(held => effectsOfModule(held.item, beacon.quality).speed === 0);
            return !(empty && !COUNT_EMPTY_BEACONS) && !(no_speed && !COUNT_NO_SPEED_BEACONS);
        });
        in_reach.sort((a, b) => a.entity.entity_number - b.entity.entity_number);
        if (in_reach.some(beacon => beacon.modules.bad)) markAll("module-request");

        // the flags
        if ((!use_modules && own.items.length > 0) || (!use_beacons && in_reach.length > 0)) {
            mark(speed_field, "receiver-flags");
            mark("productivity", "receiver-flags");
        }

        // the effects: the base, the own modules, and the beacons
        const percentShare = (whole: number) => toFraction(share(whole, EFFECT_SCALE / 100));
        const base = zeroEffects();
        for (const effect of EFFECTS) base[effect] = nearest((flags.base_effect?.[effect] ?? 0) * EFFECT_SCALE);
        const from_own = zeroEffects();
        const own_group_map = new Map<string, ModuleEffectPart>();
        own.items.forEach((held, i) => {
            const effects = own_effects[i];
            if (use_modules) {
                const dropped = EFFECTS.filter(effect => effects[effect] !== 0 && !allowed.includes(effect));
                for (const effect of EFFECTS) {
                    if (effects[effect] === 0) continue;
                    if (allowed.includes(effect)) from_own[effect] += effects[effect];
                    if (dropped.length > 0) markEffect(effect, "allowed-effects");
                }
            }
            const key = `${held.item}\0${held.quality}`;
            const existing = own_group_map.get(key);
            if (existing) existing.count += 1;
            else own_group_map.set(key, {
                item: held.item, quality: held.quality, count: 1,
                speed: percentShare(use_modules && allowed.includes("speed") ? effects.speed : 0),
                productivity: percentShare(use_modules && allowed.includes("productivity") ? effects.productivity : 0),
                energy: percentShare(use_modules && allowed.includes("consumption") ? effects.consumption : 0),
            });
        });
        const from_beacons = zeroEffects();
        const beacon_prototypes: BeaconPrototypePart[] = [];
        // a beacon counts with those of its own prototype, or with all that count together
        const counted = new Map<string, number>();
        const prototypes = new Map<string, BeaconInfo[]>();
        const counterOf = (beacon: BeaconInfo) => (beacon.counter === "same_type" ? beacon.entity.name : "");
        for (const beacon of in_reach) {
            counted.set(counterOf(beacon), (counted.get(counterOf(beacon)) ?? 0) + 1);
            prototypes.set(beacon.entity.name, [...(prototypes.get(beacon.entity.name) ?? []), beacon]);
        }
        const takes = (effect: SpeedEffect) => use_beacons && allowed.includes(effect);
        for (const [prototype, alike] of [...prototypes.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            const profile = alike[0].row.profile ?? [1];
            const entry = profile.length === 0 ? 1 : profileEntry(profile[Math.min(counted.get(counterOf(alike[0])) ?? 1, profile.length) - 1]);
            const proto_given = zeroEffects();
            if (use_beacons) {
                for (const effect of EFFECTS) {
                    const given = prototypeEffect(alike.reduce((sum, beacon) => sum + beacon.passed[effect], 0), entry);
                    if (given === 0) continue;
                    if (allowed.includes(effect)) {
                        from_beacons[effect] += given;
                        proto_given[effect] = given;
                    } else markEffect(effect, "allowed-effects");
                }
            }
            const group_map = new Map<string, { level: number; group: BeaconGroupPart }>();
            for (const beacon of alike) {
                const key = `${beacon.quality.name}\0${beacon.module_groups.map(m => `${m.item}@${m.quality}x${m.count}`).join(",")}`;
                const existing = group_map.get(key);
                if (existing) existing.group.count += 1;
                else group_map.set(key, {
                    level: beacon.quality.level,
                    group: {
                        prototype, quality: beacon.quality.name, count: 1, efficiency: beacon.efficiency,
                        modules: beacon.module_groups.map(m => ({
                            item: m.item, quality: m.quality, count: m.count,
                            speed: percentShare(takes("speed") ? m.speed : 0),
                            productivity: percentShare(takes("productivity") ? m.productivity : 0),
                            energy: percentShare(takes("consumption") ? m.energy : 0),
                        })),
                        passed: {
                            speed: percentShare(takes("speed") ? beacon.passed.speed : 0),
                            productivity: percentShare(takes("productivity") ? beacon.passed.productivity : 0),
                            energy: percentShare(takes("consumption") ? beacon.passed.consumption : 0),
                        },
                    },
                });
            }
            beacon_prototypes.push({
                prototype, count: alike.length, profile: entry,
                groups: [...group_map.entries()].sort(([ka, a], [kb, b]) => a.level - b.level || ka.localeCompare(kb)).map(([, entry_group]) => entry_group.group),
                given: { speed: percentShare(proto_given.speed), productivity: percentShare(proto_given.productivity), energy: percentShare(proto_given.consumption) },
            });
        }
        if (use_beacons && in_reach.some(beacon => beacon.drops_an_effect)) {
            mark(speed_field, "allowed-effects");
            mark("productivity", "allowed-effects");
            mark(has_consumption_field ? "energy_consumption_bonus" : undefined, "allowed-effects");
        }
        const total = (effect: SpeedEffect) => base[effect] + from_own[effect] + from_beacons[effect];

        const limited = (effect: "speed" | "consumption", field: SpeedField): number => {
            const effect_total = total(effect);
            if (effect_total < EFFECT_LOW && (effect !== "consumption" || !has_verified_consumption)) mark(field, "effect-limit");
            return Math.max(EFFECT_LOW, effect_total);
        };
        const speed_effect = limited("speed", speed_field);
        const energy_effect = has_consumption_field ? limited("consumption", "energy_consumption_bonus") : undefined;
        const machine_factor = add(ONE, multiply(decimal(QUALITY_STEP), ratio(BigInt(quality.level))));
        const base_speed_ratio = decimal(row.crafting_speed ?? 0);
        const quality_speed_ratio = multiply(base_speed_ratio, machine_factor);
        const parts: SpeedParts = {
            ...(kind !== "drill" && {
                base_speed: toFraction(base_speed_ratio),
                quality_multiplier: toFraction(machine_factor),
                quality_speed: toFraction(quality_speed_ratio),
            }),
            speed: { base: percentShare(base.speed), modules: percentShare(from_own.speed), beacons: percentShare(from_beacons.speed), min: EFFECT_LOW / 100, total: percentShare(speed_effect) },
            productivity: { base: percentShare(base.productivity), modules: percentShare(from_own.productivity), beacons: percentShare(from_beacons.productivity), total: percentShare(total("productivity")) },
            ...(energy_effect !== undefined && {
                energy: { base: percentShare(base.consumption), modules: percentShare(from_own.consumption), beacons: percentShare(from_beacons.consumption), min: EFFECT_LOW / 100, total: percentShare(energy_effect) },
            }),
            own_modules: [...own_group_map.values()],
            beacon_prototypes,
        };
        const result: SpeedRow = {
            entity_number: entity.entity_number,
            beacons: in_reach.map(beacon => beacon.entity.entity_number),
            productivity: toFraction(share(total("productivity"), EFFECT_SCALE / 100)),
            parts,
            unread: [],
        };
        if (kind === "drill") {
            result.speed_bonus = toFraction(share(speed_effect, EFFECT_SCALE));
        } else {
            result.crafting_speed = toFraction(multiply(quality_speed_ratio, share(EFFECT_SCALE + speed_effect, EFFECT_SCALE)));
        }
        if (energy_effect !== undefined) {
            result.energy_consumption_bonus = toFraction(share(energy_effect, EFFECT_SCALE / 100));
        }

        // the beacons that differ
        const mixed = kind === "drill" ? drillBeaconMix(in_reach) : machineBeaconMix(in_reach);
        if (mixed) {
            mark(speed_field, "beacon-mix");
            mark(has_consumption_field ? "energy_consumption_bonus" : undefined, "beacon-mix");
        }

        // the qualities
        const beacon_module_qualities = in_reach.flatMap(beacon => beacon.modules.items.map(held => held.quality));
        const unknown = !quality.known || own_qualities.some(q => !q.known) || in_reach.some(beacon => !beacon.quality.known || beacon.modules.items.some(held => !rowOf(data.quality, held.quality)));
        const own_productivity = own_effects.some(effects => effects.productivity !== 0);
        let pattern_fails = unknown;
        if (kind === "drill") {
            const others = [...own_qualities.map(q => q.name), ...in_reach.map(beacon => beacon.quality.name), ...beacon_module_qualities];
            pattern_fails = pattern_fails || others.some(name => name !== "legendary");
        } else {
            pattern_fails = pattern_fails || !qualitiesFit(quality.name, in_reach.map(beacon => beacon.quality.name), [...own_qualities.map(q => q.name), ...beacon_module_qualities]);
        }
        if (pattern_fails) {
            mark(speed_field, "quality");
            if (own_productivity) mark("productivity", "quality");
            mark(has_consumption_field ? "energy_consumption_bonus" : undefined, "quality");
        }

        result.unread = [...marks]
            .map(text => {
                const [field, reason] = text.split("/") as [SpeedField, UnreadReason];
                return { field, reason };
            })
            .sort((a, b) => fields.indexOf(a.field) - fields.indexOf(b.field) || REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason));
        return result;
    }

    rows.sort((a, b) => a.entity_number - b.entity_number);
    return { rows, ...(quality_module_owners.length > 0 && { quality_module_owners }), ...(beacon_reach.length > 0 && { beacon_reach }),
        problems: [...problems.values()].sort((a, b) => a.entity_number - b.entity_number || (a.problem < b.problem ? -1 : a.problem > b.problem ? 1 : 0)) };
}

/** What kind of receiver a placed entity is: a crafting machine, a rocket silo, a mining drill that the configuration knows, or none */
function receiverKind(entity: PlacedEntity): "machine" | "silo" | "drill" | undefined {
    if (entity.prototype === "assembling-machine" || entity.prototype === "furnace") return "machine";
    if (entity.prototype === "rocket-silo") return "silo";
    if (entity.prototype === "mining-drill" && DRILL_NAMES.includes(entity.name)) return "drill";
    return undefined;
}

const distinct = <T>(values: readonly T[]): T[] => [...new Set(values)];

function sameModule(a: Modules["items"][number] | undefined, b: Modules["items"][number] | undefined): boolean {
    return a?.item === b?.item && a?.quality === b?.quality;
}

/**
 * Crafting machines flag beacons of different prototypes or qualities, and differences in their modules.
 * Empty slots, empty beacons and efficiency-only beacons are allowed. For a beacon with one speed and one
 * efficiency module, compare just its speed module with the modules of other beacons.
 */
function machineBeaconMix(beacons: readonly BeaconInfo[]): boolean {
    if (distinct(beacons.map(beacon => beacon.entity.name)).length > 1 || distinct(beacons.map(beacon => beacon.quality.name)).length > 1) return true;
    const has_module_mix = beacons.some(({ modules, speed_module_of_pair }) => speed_module_of_pair === undefined
        && (distinct(modules.items.map(held => held.item)).length > 1 || distinct(modules.items.map(held => held.quality)).length > 1));
    if (has_module_mix) return true;
    // The mix check above leaves one module kind and quality per beacon, or a speed/efficiency pair.
    const modules = beacons.filter(beacon => beacon.modules.items.length > 0 && !beacon.efficiency_only)
        .map(({ modules, speed_module_of_pair }) => speed_module_of_pair ?? modules.items[0]);
    return modules.some(held => !sameModule(held, modules[0]));
}

/** On a drill no read holds an empty slot, a mix, or a beacon with no speed effect: every beacon in reach must be full, alike and a speed beacon */
function drillBeaconMix(beacons: readonly BeaconInfo[]): boolean {
    if (beacons.some(beacon => beacon.modules.items.length < beacon.slots || !beacon.has_speed)) return true;
    if (beacons.some(beacon => distinct(beacon.modules.items.map(held => held.item)).length > 1 || distinct(beacon.modules.items.map(held => held.quality)).length > 1)) return true;
    const first = beacons[0];
    return beacons.some(beacon => beacon.entity.name !== first.entity.name || beacon.quality.name !== first.quality.name
        || beacon.modules.items.length !== first.modules.items.length
        || !sameModule(beacon.modules.items[0], first.modules.items[0]));
}

/**
 * The qualities of a machine row fit what the game was read with: all of one base quality (normal or legendary), except at most one of the three
 * groups (the machine, the beacons, the modules of the machine and of the beacons) at one other quality
 */
function qualitiesFit(machine: string, beacons: readonly string[], modules: readonly string[]): boolean {
    const groups = [[machine], distinct(beacons), distinct(modules)].filter(group => group.length > 0);
    return ["normal", "legendary"].some(base => {
        const apart = groups.filter(group => group.length !== 1 || group[0] !== base);
        return apart.length === 0 || (apart.length === 1 && apart[0].length === 1);
    });
}
