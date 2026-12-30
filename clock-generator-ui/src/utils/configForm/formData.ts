import type { ItemRef } from 'clock-generator/light';
import type { SetpointRate } from 'clock-generator/light';
import type {
    Config,
    Condition as EngineCondition,
    EnableControlOverrideConfig,
    GroundInserter,
    LayoutBuild,
    RuleSet as EngineRuleSet,
    ValueReference as EngineValueReference,
} from 'clock-generator/browser';
import type { LayoutRead } from '@/worker/layoutTypes';
import { ChestType, infinityBeltVerdict, ItemSet, type BLOCKED_SLOT_MARKERS } from 'clock-generator/light';

export interface MachineFormData {
    id: number;
    /** Internal UUID used to track this entity in the UI (e.g. for drag-and-drop).
     *  Not related to the numeric `id` that ends up in exported configs. */
    _uuid: string;
    recipe: Config['machines'][number]['recipe'] | null;
    productivity: number;
    crafting_speed: number;
    /** Energy consumption effect in percent; only used by burner machines, which burn a fuel (a biochamber burns nutrients). */
    energy_consumption_bonus?: number;
    fuel?: Config['machines'][number]['fuel'];
    /**
     * What the machine is ("electric-furnace"), shown as its icon; the engine works out how to simulate it from it. A
     * blueprint names it, it is chosen by hand, or picked for the recipe of a row without one
     */
    prototype?: string;
    /** UI-only: where `prototype` came from, for its tooltip; none for a build file, a share link or an older saved build */
    _prototype_source?: 'sample' | 'hand' | 'recipe' | 'blueprint';
    quality?: Config['machines'][number]['quality'];
    /** Placement in the game, kept for the layout and fluid connections. */
    position?: Config['machines'][number]['position'];
    direction?: Config['machines'][number]['direction'];
    mirror?: Config['machines'][number]['mirror'];
    /**
     * The container a machine that places its results itself (a recycler) puts them into, picked as its direct output
     * field, as a drill's `target`. Unset (id 0) once the container is deleted; none, the results stay in the machine.
     */
    result_target?: Config['machines'][number]['result_target'];
    /** The number of the entity it stands for in the blueprint of the build's `pasted_build` */
    entity_number?: number;
}

/** The icon of a machine: its prototype when the config has it, else an assembling machine's, as it is simulated */
export function machineIconName(machine: Pick<MachineFormData, 'prototype'> | undefined): string {
    return machine?.prototype ?? 'assembling-machine-3';
}

// An unfinished conditional rule can leave a required item unset until Check.
type RequiredItemValue = Extract<EngineValueReference, { item_name: ItemRef }>;
type DraftItemValue = {
    [Kind in RequiredItemValue["type"]]: Omit<Extract<RequiredItemValue, { type: Kind }>, "item_name"> & { item_name: ItemRef | null };
}[RequiredItemValue["type"]];
export type ValueReference = Exclude<EngineValueReference, RequiredItemValue> | DraftItemValue;
export type Condition = Omit<EngineCondition, "left" | "right"> & { left: ValueReference; right: ValueReference };
export interface RuleSet { operator: EngineRuleSet["operator"]; rules: (Condition | RuleSet)[] }
export interface LatchConfig { release: RuleSet }
export type EnableControlOverride = Exclude<EnableControlOverrideConfig, { mode: "CONDITIONAL" }>
    | { mode: "CONDITIONAL"; rule_set: RuleSet; latch?: LatchConfig };

export interface InserterOverrides {
    animation?: {
        pickup_duration_ticks?: number;
    };
    enable_control?: EnableControlOverride;
}

export interface InserterFormData {
    id: number;
    /** Internal UUID — see MachineFormData._uuid. */
    _uuid: string;
    /** `near_lane`: of a belt, the lane nearest to the inserter (1 or 2, by its place in the belt's lanes), which it takes from first */
    source: { type: 'machine' | 'belt' | 'chest'; id: number;
        near_lane?: Extract<Config['inserters'][number]['source'], { type: 'belt' }>['near_lane'];
        pickup_capture?: Extract<Config['inserters'][number]['source'], { type: 'belt' }>['pickup_capture'];
        pickup_length?: Extract<Config['inserters'][number]['source'], { type: 'belt' }>['pickup_length'];
        pickup_layout?: Extract<Config['inserters'][number]['source'], { type: 'belt' }>['pickup_layout'];
        path_position?: Extract<Config['inserters'][number]['source'], { type: 'belt' }>['path_position'];
        pickup_lane_lines?: Extract<Config['inserters'][number]['source'], { type: 'belt' }>['pickup_lane_lines'];
        splitter_feeds?: Extract<Config['inserters'][number]['source'], { type: 'belt' }>['splitter_feeds'];
        front_end_supply?: Extract<Config['inserters'][number]['source'], { type: 'belt' }>['front_end_supply'];
        /** UI-only: the pickup before a front pickup changed it, which another pickup type starts from again */
        _before_front?: Pick<InserterFormData['source'], 'pickup_length' | 'pickup_layout' | 'near_lane' | 'pickup_lane_lines' | 'pickup_capture'>;
        drop?: Extract<Config['inserters'][number]['source'], { type: 'belt' }>['drop'] };
    sink: { type: 'machine' | 'belt' | 'chest'; id: number;
        drop?: Extract<Config['inserters'][number]['sink'], { type: 'belt' }>['drop'];
        /** Sidecar mark of a drop that side-loads onto another belt: a note, read by nothing that generates */
        drop_capture?: Extract<Config['inserters'][number]['sink'], { type: 'belt' }>['drop_capture'];
        /** Sidecar belt direction at the drop: it orders the drops along the belt in the check of the copies' drops */
        belt_direction?: Extract<Config['inserters'][number]['sink'], { type: 'belt' }>['belt_direction'] };
    prototype?: string;
    quality?: Config['inserters'][number]['quality'];
    /** Omitted means the prototype's fully researched capacity (Automatic). */
    stack_size?: number;
    filters?: Config['inserters'][number]['filters'];
    /** How the game reads the saved filter list. */
    filter_mode?: Config['inserters'][number]['filter_mode'];
    overrides?: InserterOverrides;
    /** Where it stands and the way it faces in the game; Sidecar exports them, nothing reads them */
    position?: Config['inserters'][number]['position'];
    direction?: Config['inserters'][number]['direction'];
    /** The number of the entity it stands for in the blueprint of the build's `pasted_build` */
    entity_number?: number;
}

/**
 * The lane facts a lane of the config may state; a fact the lane does not state is left out, never written as a default.
 * The supply length (`supply_tiles`) and the underground entrances (`underground_entrances`) have no field on the page:
 * a loaded lane keeps them as they are, a duplicated belt has neither, and `formDataToConfig` leaves out the supply length
 * of a lane that no inserter takes from
 */
type LaneFactsFormData = Pick<Config['belts'][number]['lanes'][number], 'supply_rate' | 'lane_end' | 'sharing' | 'supply_tiles' | 'underground_entrances'>;

export interface BeltLaneFormData extends LaneFactsFormData {
    ingredient: ItemRef | null;
    stack_size: number;
    /** Export belts only: items per second taken off this lane by consumers outside the config */
    consumption_per_second?: number;
}

export type BeltStrategyFormValue = 'normal' | 'export';

export interface BeltFormData {
    id: number;
    /** Internal UUID — see MachineFormData._uuid. */
    _uuid: string;
    type: 'transport-belt' | 'fast-transport-belt' | 'express-transport-belt' | 'turbo-transport-belt';
    strategy?: BeltStrategyFormValue;
    /** The way the items on both lanes move along the copies; left out where the config states none */
    flow_direction?: Config['belts'][number]['flow_direction'];
    /** The number of the entity it stands for in the blueprint of the build's `pasted_build` */
    entity_number?: number;
    lanes: [BeltLaneFormData, BeltLaneFormData];
}

export const BELT_FORM_DEFAULT_TYPE = 'turbo-transport-belt';
export const BELT_FORM_DEFAULT_STACK_SIZE = 4;

export const BELT_STRATEGIES: { value: BeltStrategyFormValue; label: string; description: string }[] = [
    { value: 'normal', label: 'Normal', description: 'Each lane\'s end is the one it states. A lane that states none has the end its role gives: a dead end where an inserter takes from it, an infinite end where the build only drops onto it.' },
    { value: 'export', label: 'Export', description: 'Normal, plus a consumption rate per lane for machines outside this configuration. Inserters filling the lane are clocked for that rate.' },
];

export const LANE_CONSUMPTION_TOOLTIP =
    'Items per second taken off this lane by machines outside this configuration. Inserters filling the lane are planned for this rate.';

/**
 * A lane with one field set; undefined takes the field away, so the lane states nothing of it. A consumption rate states
 * what leaves the end of an export lane, which the config may not state beside a lane end: a lane that gets one drops its
 * lane end (a lane with one shows no Lane end field)
 */
export function laneFieldUpdate<K extends keyof BeltLaneFormData>(lane: BeltLaneFormData, field: K, value: BeltLaneFormData[K] | undefined): BeltLaneFormData {
    const updated: BeltLaneFormData = { ...lane, [field]: value };
    const drop = value === undefined ? field : field === 'consumption_per_second' ? 'lane_end' : null;
    if (drop === null) return updated;
    const { [drop]: _dropped, ...rest } = updated;
    void _dropped;
    return rest as BeltLaneFormData;
}

/** Switching a belt to normal drops the lane consumption rates only export belts have, and keeps every other lane field */
export function beltStrategyUpdate(belt: BeltFormData, strategy: BeltStrategyFormValue): Partial<BeltFormData> {
    if (strategy === 'export') {
        return { strategy };
    }
    const lanes = belt.lanes.map(({ consumption_per_second: _c, ...lane }) => { void _c; return lane; }) as BeltFormData['lanes'];
    return { strategy: undefined, lanes };
}

export interface DrillOverrides {
    enable_control?: EnableControlOverride;
    /** Extra ticks of the windows made for a drill into a chest: the page keeps them and has no field for them */
    extra_window_ticks?: number;
}

export interface DrillFormData {
    id: number;
    /** Internal UUID — see MachineFormData._uuid. */
    _uuid: string;
    type: 'electric-mining-drill' | 'burner-mining-drill' | 'big-mining-drill';
    mined_item_name: ItemRef | null;
    speed_bonus: number;
    /** The drill's mining productivity in percent: the research and its productivity modules together */
    productivity: number;
    /** What it drops into: a machine, or a chest of any type (a car, a tank, a cargo wagon, a rocket silo), picked in one Target field */
    target: NonNullable<Config['drills']>['configs'][number]['target'];
    overrides?: DrillOverrides;
    /** Where it stands and the way it faces in the game; Sidecar exports them, nothing reads them */
    position?: { x: number; y: number };
    direction?: number;
    /** The number of the entity it stands for in the blueprint of the build's `pasted_build` */
    entity_number?: number;
}

// Infinity chest filter for item_name + request_count pairs
export interface InfinityFilterFormData {
    item_name: ItemRef | null;
    request_count: number;
}

/** A car's, a tank's, a cargo wagon's or a rocket silo's settings, kept while the chest is switched to another type */
export interface ContainerSettingsMemory {
    slot_filters?: SlotFilterFormData[];
    slot_contents?: SlotContentFormData[];
    quality?: QualityName;
    recipe_quality?: QualityName;
    crafting_speed?: number;
    productivity?: number;
    silo_contents?: ItemCountFormData[];
    remove_cargo?: boolean;
}

/** Form-only settings retained while switching chest types; never sent to the backend. */
interface ChestSettingsMemory {
    _chest_settings?: { infinity_filters?: InfinityFilterFormData[]; remove_unfiltered_items?: boolean; buffer_filter?: ItemRef | null; storage_size?: number; prototype?: string;
        container?: ContainerSettingsMemory };
}

// Buffer chest form data
export interface BufferChestFormData extends ChestSettingsMemory {
    type: typeof ChestType.BUFFER_CHEST;
    id: number;
    /** Internal UUID — see MachineFormData._uuid. */
    _uuid: string;
    storage_size: number;
    item_filter: ItemRef | null;
    /** The chest's prototype name ("steel-chest"); Sidecar exports it */
    prototype?: string;
    /** Where it stands in the game; Sidecar exports it, nothing reads it */
    position?: { x: number; y: number };
    /** The number of the entity it stands for in the blueprint of the build's `pasted_build` */
    entity_number?: number;
}

// Infinity chest form data
export interface InfinityChestFormData extends ChestSettingsMemory {
    type: typeof ChestType.INFINITY_CHEST;
    id: number;
    /** Internal UUID — see MachineFormData._uuid. */
    _uuid: string;
    item_filter: InfinityFilterFormData[];
    remove_unfiltered_items?: boolean;
    /** Where it stands in the game; Sidecar exports it, nothing reads it */
    position?: { x: number; y: number };
    /** The number of the entity it stands for in the blueprint of the build's `pasted_build` */
    entity_number?: number;
}

/**
 * A car, a tank, a cargo wagon or a rocket silo, in the config's own shape: the form edits its fields and saves them as
 * they are, leaving out only rows without an item
 */
type ChestConfig = NonNullable<Config['chests']>[number];
type ContainerChestConfig = Exclude<ChestConfig, { type: typeof ChestType.BUFFER_CHEST } | { type: typeof ChestType.INFINITY_CHEST }>;
type ConfigSlotFilter = NonNullable<Extract<ContainerChestConfig, { slot_filters?: unknown }>['slot_filters']>[number];
export type BlockedSlotMarker = typeof BLOCKED_SLOT_MARKERS[number];
/** A slot filter as the form keeps it: a blocked slot remembers the marker painted on it, which the config leaves out */
export type SlotFilterFormData = Exclude<ConfigSlotFilter, { blocked: true }> | (Extract<ConfigSlotFilter, { blocked: true }> & { _marker?: BlockedSlotMarker });
type WithFormContents<T> = T extends { contents?: (infer Row)[] } ? Omit<T, 'contents'> & { contents?: (Omit<Row, 'item'> & { item: ItemRef | null })[] } : T;
type WithFormSlotFilters<T> = T extends { slot_filters?: unknown } ? Omit<T, 'slot_filters'> & { slot_filters?: SlotFilterFormData[] } : T;
export type ContainerChestFormData = WithFormContents<WithFormSlotFilters<ContainerChestConfig>> & ChestSettingsMemory & { _uuid: string };
export type SlotContainerFormData = Exclude<ContainerChestFormData, { type: typeof ChestType.ROCKET_SILO }>;
export type RocketSiloFormData = Extract<ContainerChestFormData, { type: typeof ChestType.ROCKET_SILO }>;
export type SlotContentFormData = NonNullable<SlotContainerFormData['contents']>[number];
export type ItemCountFormData = NonNullable<RocketSiloFormData['contents']>[number];
export type QualityName = NonNullable<RocketSiloFormData['recipe_quality']>;

/** Every chest type, in the order the form offers them, with the name the player sees */
export const CHEST_TYPE_LABELS: Record<ChestType, string> = {
    [ChestType.BUFFER_CHEST]: 'Buffer chest',
    [ChestType.INFINITY_CHEST]: 'Infinity chest',
    [ChestType.CAR]: 'Car',
    [ChestType.TANK]: 'Tank',
    [ChestType.CARGO_WAGON]: 'Cargo wagon',
    [ChestType.ROCKET_SILO]: 'Rocket silo',
};
export const CHEST_TYPES = Object.keys(CHEST_TYPE_LABELS) as ChestType[];
/** The types that are not plain chests: a car, a tank, a cargo wagon and a rocket silo */
export const CONTAINER_CHEST_TYPES = CHEST_TYPES.filter(type => type !== ChestType.BUFFER_CHEST && type !== ChestType.INFINITY_CHEST);

/** The icon of a chest type: a buffer chest is drawn as a steel chest, the others as themselves */
export function chestTypeIcon(type: ChestType | undefined): string {
    return type === undefined || type === ChestType.BUFFER_CHEST ? 'steel-chest' : type;
}

// Discriminated union for chest types
export type ChestFormData = BufferChestFormData | InfinityChestFormData | ContainerChestFormData;

// Type guards - handle legacy data without type field (default to buffer chest)
export function isBufferChest(chest: ChestFormData): chest is BufferChestFormData {
    return chest.type === ChestType.BUFFER_CHEST || !('type' in chest) || chest.type === undefined;
}

export function isInfinityChest(chest: ChestFormData): chest is InfinityChestFormData {
    return chest.type === ChestType.INFINITY_CHEST;
}

export function isContainerChest(chest: ChestFormData): chest is ContainerChestFormData {
    return !isBufferChest(chest) && !isInfinityChest(chest);
}

export function isRocketSilo(chest: ChestFormData): chest is RocketSiloFormData {
    return chest.type === ChestType.ROCKET_SILO;
}

/** The items a car, a tank, a cargo wagon or a rocket silo names: what it starts with and what its slots are filtered to */
export function containerItems(chest: ContainerChestFormData | Exclude<ChestConfig, { type: typeof ChestType.BUFFER_CHEST } | { type: typeof ChestType.INFINITY_CHEST }>): ItemRef[] {
    const filtered = 'slot_filters' in chest ? (chest.slot_filters ?? []).flatMap(filter => filter.blocked ? [] : [filter.item]) : [];
    return Array.from(new ItemSet([...(chest.contents ?? []).flatMap(content => content.item === null ? [] : [content.item]), ...filtered]));
}

/** The inserters and belts of a build or a config, which say what an empty infinity chest a belt pickup fills holds */
export type BeltBufferBuild = Parameters<typeof infinityBeltVerdict>[0];

/**
 * The one item an empty infinity chest that removes nothing holds when a belt pickup fills it, as the engine models it
 * (its belt-buffer.ts); null for any other chest, and for one that two items reach
 */
export function beltBufferItemOf(chest: ChestFormData | ChestConfig, build: BeltBufferBuild): ItemRef | null {
    if (chest.type !== ChestType.INFINITY_CHEST) return null;
    const verdict = infinityBeltVerdict(build, chest);
    return verdict?.kind === 'buffer' ? verdict.item : null;
}

/**
 * The items a chest of a config names: a buffer chest's filter, an infinity chest's supplies or the one item a belt
 * pickup gives it (with `config`), a container's items
 */
export function chestConfigItems(chest: ChestConfig, config?: BeltBufferBuild): ItemRef[] {
    if (chest.type === ChestType.BUFFER_CHEST) return [chest.item_filter];
    if (chest.type === ChestType.INFINITY_CHEST) {
        const item = config ? beltBufferItemOf(chest, config) : null;
        // a row of 0 removes its item: the chest supplies none of it
        return item ? [item] : (chest.item_filter ?? []).filter(filter => filter.request_count > 0).map(filter => filter.item_name);
    }
    return containerItems(chest);
}

/** The kinds of entity of the form, which number their entities each on their own */
export type EntityKind = 'machines' | 'inserters' | 'belts' | 'chests' | 'drills';

type GroundGeometry = Pick<GroundInserter, 'position' | 'pickup' | 'drop'>;

/** Older saved builds can show the warning without the blueprint geometry. */
export type GroundInserterNote = Omit<GroundInserter, keyof GroundGeometry> & Partial<GroundGeometry>;

export interface ConfigFormData {
    setpoint: {
        item: ItemRef | null;
        items_per_second: SetpointRate;
        /** Number of duplicate setups being modeled (multiplier for ratio calculations) */
        copies: number;
        /** Where the next copy stands from this one, in tiles: the result checks the drops of the copies onto a shared belt with it */
        copy_offset?: { x: number; y: number };
        /** What the rate counts: the item made and taken out (none set, or "made"), or the item taken in and destroyed */
        counts?: Config['setpoint']['counts'];
    };
    machines: MachineFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    drills?: {
        configs: DrillFormData[];
    };
    overrides?: Config['overrides'];
    /** The output belt as the config states it: the site keeps it and has no editor for it */
    output_belt?: Config['output_belt'];
    /** The output lines the import read from the blueprint, as the config states them: the site keeps them and has no editor for them */
    output_lines?: Config['output_lines'];
    fluid_topology?: Config['fluid_topology'];
    /** Left-out ground inserters shown in Build check and the layout. */
    _ground_inserters?: GroundInserterNote[];
    /** The research the values were made with, as the config states it: the site keeps it and has no editor for it */
    research?: Config['research'];
    /** The blueprint the build was pasted from, which the site keeps with the build */
    pasted_build?: Config['pasted_build'];
    /**
     * Only for a build that is saved as its blueprint and what the user added: the build itself. The lists are then what
     * its last read gave, and no edit of a row counts. Without it the form is the build.
     */
    _layout?: OpenLayout;
}

/** A build that is saved as its blueprint, as it is open on the page. Nothing here is changed in place. */
export interface OpenLayout {
    build: LayoutBuild;
    /** What the worker read of `build`; null while it reads, when the form's lists are those of an earlier state */
    read: LayoutRead | null;
    /** The build before each edit since it was opened, the last one at the end */
    past: readonly LayoutBuild[];
    /** What Undo took back, the next Redo at the end */
    future: readonly LayoutBuild[];
    /** What the last edit was of, where it was one of several that make one step, as the letters typed in a field do */
    joins?: string;
}

export const createDefaultConfig = (): ConfigFormData => ({
    setpoint: {
        item: null,
        items_per_second: 1,
        copies: 1,
    },
    machines: [
        {
            id: 1,
            _uuid: crypto.randomUUID(),
            recipe: null,
            productivity: 0,
            crafting_speed: 1,
            quality: 'normal',
        },
    ],
    inserters: [],
    belts: [],
    chests: [],
});

/** Keep only pickup path positions that fit the target and the belt's current lanes. */
export function sanitizePickupPathPositions(form: ConfigFormData): ConfigFormData {
    const repeated = (form.setpoint.copies ?? 1) > 1;
    const lane_counts = new Map(form.belts.map(belt => [belt.id, belt.lanes.length]));
    let changed = false;
    const inserters = form.inserters.map(row => {
        const { path_position, ...source } = row.source;
        if (path_position === undefined) return row;
        const count = row.source.type === 'belt' && !repeated ? lane_counts.get(source.id) ?? 0 : 0;
        const first = count >= 1 ? path_position['1'] : undefined;
        const second = count >= 2 ? path_position['2'] : undefined;
        if ((first !== undefined || second !== undefined) && first === path_position['1'] && second === path_position['2']) return row;
        changed = true;
        if (first === undefined && second === undefined) return { ...row, source };
        return { ...row, source: { ...source, path_position: { ...(first !== undefined && { '1': first }), ...(second !== undefined && { '2': second }) } } };
    });
    return changed ? { ...form, inserters } : form;
}
