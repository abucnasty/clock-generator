import { canonicalRate } from 'clock-generator/light';
import type { Config, RuleSet } from 'clock-generator/browser';
import { ChestType, type ItemRef } from 'clock-generator/light';
import { takesItem } from '../laneTakers';
import { withDefaultPickupType } from '../pickupGeometry';
import { isContainerChest, laneFieldUpdate, sanitizePickupPathPositions } from './formData';
import type {
    BeltFormData,
    BeltLaneFormData,
    ChestFormData,
    ConfigFormData,
    ContainerChestFormData,
    EnableControlOverride,
    SlotFilterFormData,
    LatchConfig,
    MachineFormData,
} from './formData';

// Helper to convert imported enable rule to form data
function mapEnableControlOverride(ec: {
    mode: string;
    ranges?: { start: number; end: number }[];
    window_cycle_ticks?: number;
    decider_build_order?: number;
    latency_ticks?: number;
    rule_set?: RuleSet;
    latch?: LatchConfig;
}): EnableControlOverride {
    switch (ec.mode) {
        case 'AUTO':
            return { mode: 'AUTO' };
        case 'ALWAYS':
            return { mode: 'ALWAYS' };
        case 'CLOCKED':
            return {
                mode: 'CLOCKED',
                ranges: ec.ranges?.map(r => ({ start: r.start, end: r.end })) ?? [],
                window_cycle_ticks: ec.window_cycle_ticks,
                // these two have no field on the page: they stay with the windows they came with
                ...(ec.decider_build_order !== undefined && { decider_build_order: ec.decider_build_order }),
                ...(ec.latency_ticks !== undefined && { latency_ticks: ec.latency_ticks }),
            };
        case 'CONDITIONAL':
            return {
                mode: 'CONDITIONAL',
                rule_set: ec.rule_set ?? { operator: 'AND', rules: [] },
                latch: ec.latch,
            };
        default:
            return { mode: 'AUTO' };
    }
}

/** The form state of an imported config; `prototypeSource` says where its machines' prototypes came from (an example's are the sample's) */
export function configToFormData(imported: Config, prototype_source?: MachineFormData['_prototype_source']): ConfigFormData {
    return {
        setpoint: canonicalRate(imported).setpoint,
        machines: imported.machines.map((m) => ({
            id: m.id,
            _uuid: crypto.randomUUID(),
            recipe: m.recipe,
            productivity: m.productivity,
            crafting_speed: m.crafting_speed,
            energy_consumption_bonus: m.energy_consumption_bonus,
            ...(m.fuel !== undefined && { fuel: m.fuel }),
            ...(m.prototype !== undefined && { prototype: m.prototype }),
            ...(m.prototype !== undefined && prototype_source !== undefined && { _prototype_source: prototype_source }),
            ...(m.quality !== undefined && { quality: m.quality }),
            ...(m.position !== undefined && { position: m.position }),
            ...(m.direction !== undefined && { direction: m.direction }),
            ...(m.mirror !== undefined && { mirror: m.mirror }),
            ...(m.result_target !== undefined && { result_target: m.result_target }),
            ...(m.entity_number !== undefined && { entity_number: m.entity_number }),
        })),
        inserters: imported.inserters.map((ins, index) => ({
            id: ins.id ?? (index + 1),
            _uuid: crypto.randomUUID(),
            source: ins.source,
            sink: ins.sink,
            prototype: ins.prototype,
            quality: ins.quality,
            stack_size: ins.stack_size,
            filters: ins.filters,
            ...(ins.filter_mode !== undefined && { filter_mode: ins.filter_mode }),
            ...(ins.position !== undefined && { position: ins.position }),
            ...(ins.direction !== undefined && { direction: ins.direction }),
            ...(ins.entity_number !== undefined && { entity_number: ins.entity_number }),
            overrides: ins.overrides ? {
                animation: ins.overrides.animation,
                enable_control: ins.overrides.enable_control
                    ? mapEnableControlOverride(ins.overrides.enable_control)
                    : undefined,
            } : undefined,
        })),
        belts: imported.belts.map((b) => ({
            id: b.id,
            _uuid: crypto.randomUUID(),
            type: b.type,
            ...(b.strategy !== undefined && { strategy: b.strategy }),
            ...(b.flow_direction !== undefined && { flow_direction: b.flow_direction }),
            ...(b.entity_number !== undefined && { entity_number: b.entity_number }),
            lanes: b.lanes as [BeltLaneFormData, BeltLaneFormData],
        })),
        chests: (imported.chests ?? []).map((raw): ChestFormData => {
            // a car, a tank, a cargo wagon or a rocket silo is kept as it is: the form does not edit it yet
            if (raw.type !== undefined && raw.type !== ChestType.BUFFER_CHEST && raw.type !== ChestType.INFINITY_CHEST) {
                return { ...raw, _uuid: crypto.randomUUID() } as ChestFormData;
            }
            const c = raw as { type?: string; id: number; storage_size?: number; remove_unfiltered_items?: boolean; prototype?: string;
                position?: { x: number; y: number }; entity_number?: number; item_filter: ItemRef | { item_name: ItemRef; request_count: number }[] };
            // Handle infinity chest
            if (c.type === ChestType.INFINITY_CHEST) {
                return {
                    type: ChestType.INFINITY_CHEST,
                    id: c.id,
                    _uuid: crypto.randomUUID(),
                    ...(c.remove_unfiltered_items !== undefined && { remove_unfiltered_items: c.remove_unfiltered_items }),
                    ...(c.position !== undefined && { position: c.position }),
                    ...(c.entity_number !== undefined && { entity_number: c.entity_number }),
                    item_filter: ((c.item_filter ?? []) as { item_name: ItemRef; request_count: number }[]).map(f => ({
                        item_name: f.item_name,
                        request_count: f.request_count,
                    })),
                };
            }
            // Default to buffer chest (for backwards compatibility)
            return {
                type: ChestType.BUFFER_CHEST,
                id: c.id,
                _uuid: crypto.randomUUID(),
                storage_size: c.storage_size ?? 1,
                item_filter: c.item_filter as ItemRef,
                ...(c.prototype !== undefined && { prototype: c.prototype }),
                ...(c.position !== undefined && { position: c.position }),
                ...(c.entity_number !== undefined && { entity_number: c.entity_number }),
            };
        }),
        drills: imported.drills
            ? {
                configs: imported.drills.configs.map((d) => ({
                    id: d.id,
                    _uuid: crypto.randomUUID(),
                    type: d.type,
                    mined_item_name: d.mined_item_name,
                    speed_bonus: d.speed_bonus,
                    productivity: d.productivity,
                    target: d.target,
                    overrides: d.overrides?.enable_control || d.overrides?.extra_window_ticks !== undefined ? {
                        ...(d.overrides.enable_control && { enable_control: mapEnableControlOverride(d.overrides.enable_control) }),
                        ...(d.overrides.extra_window_ticks !== undefined && { extra_window_ticks: d.overrides.extra_window_ticks }),
                    } : undefined,
                    ...(d.position !== undefined && { position: d.position }),
                    ...(d.direction !== undefined && { direction: d.direction }),
                    ...(d.entity_number !== undefined && { entity_number: d.entity_number }),
                })),
            }
            : undefined,
        overrides: imported.overrides,
        // the output belt has no editor: it is kept as it was stated
        ...(imported.output_belt !== undefined && { output_belt: imported.output_belt }),
        // nor have the output lines that the import read from the blueprint
        ...(imported.output_lines !== undefined && { output_lines: imported.output_lines }),
        ...(imported.fluid_topology !== undefined && { fluid_topology: imported.fluid_topology }),
        // the research block has no editor either: it is kept as it was stated
        ...(imported.research !== undefined && { research: imported.research }),
        ...(imported.pasted_build !== undefined && { pasted_build: imported.pasted_build }),
    };
}

/** Converts a single form-data entity to its config equivalent, stripping UI-only fields. */
function toConfig<T extends { _uuid: string }>({ _uuid: _, ...rest }: T) { void _; return rest; }

/**
 * A car, a tank, a cargo wagon or a rocket silo as the config takes it: its rows of slot filters and contents without an
 * item yet are left out, a blocked slot is `blocked: true` without the marker painted on it, and the fields left unset
 * are left out
 */
function containerConfig(chest: ContainerChestFormData): ContainerChestFormData {
    const config = { ...chest };
    if (config.contents === undefined) {
        delete config.contents;
    } else if (config.type === ChestType.ROCKET_SILO) {
        config.contents = config.contents.filter(row => row.item !== null);
    } else {
        config.contents = config.contents.filter(row => row.item !== null);
    }
    if ('slot_filters' in config && config.slot_filters !== undefined) {
        config.slot_filters = config.slot_filters.flatMap((row): SlotFilterFormData[] => row.blocked
            ? [{ slot: row.slot, blocked: true }] : row.item !== null ? [row] : []);
    }
    for (const [key, value] of Object.entries(config)) {
        if (value === undefined) Reflect.deleteProperty(config, key);
    }
    return config;
}

/**
 * A belt as the config takes it: without the supply length of a lane that no inserter takes from, which the schema refuses
 * and the page has no field for. The form keeps it for when an inserter takes from the lane again.
 */
function beltConfig(belt: BeltFormData, inserters: ConfigFormData['inserters']) {
    const from_belt = inserters.filter(({ source }) => source.type === 'belt' && source.id === belt.id);
    return toConfig({ ...belt, lanes: belt.lanes.map(lane => lane.supply_tiles === undefined
        || from_belt.some(inserter => takesItem(inserter, lane.ingredient)) ? lane : laneFieldUpdate(lane, 'supply_tiles', undefined)) });
}

/** The connections with each profile at the speed and productivity that its machine has now */
export function withMachineValues(topology: NonNullable<Config['fluid_topology']>,
    machines: readonly { id: number; crafting_speed: number; productivity: number }[]): NonNullable<Config['fluid_topology']> {
    const row_of = new Map(machines.map(machine => [machine.id, machine]));
    return { ...topology, machines: topology.machines.map(profile => {
        const row = row_of.get(profile.machine_id);
        return row === undefined ? profile : { ...profile, crafting_speed: row.crafting_speed, productivity: row.productivity };
    }) };
}

/** The config of the form state, for export, validation and generation */
export function formDataToConfig(form: ConfigFormData): Config {
    const config = sanitizePickupPathPositions(form);
    const { fluid_topology: topology, _ground_inserters: ground_inserters, _layout: layout, ...canonical } = canonicalRate(config);
    void ground_inserters;
    void layout;
    const machines = new Map(config.machines.map(machine => [machine.id, machine]));
    const layout_matches = topology?.machines.every(profile => {
        const row = machines.get(profile.machine_id);
        return row?.recipe?.name === profile.recipe && row.prototype === profile.prototype && (row.quality ?? 'normal') === profile.quality
            && (row.recipe.quality) === profile.recipe_quality
            && row.position?.x === profile.position.x && row.position?.y === profile.position.y
            // Older saved builds give the orientation only in the topology profile.
            && (row.direction ?? profile.direction) === profile.direction && (row.mirror ?? profile.mirror) === profile.mirror;
    });
    const fluid_topology = topology && layout_matches ? withMachineValues(topology, config.machines) : undefined;
    // Strip the UI-only fields (every entity's _uuid) before handing the config to any external consumer.
    return {
        ...canonical,
        ...(fluid_topology !== undefined && { fluid_topology }),
        machines: config.machines.map(({ _prototype_source: _s, ...machine }) => { void _s; return toConfig(machine); }),
        inserters: config.inserters.map(ins => {
            const { _before_front, ...source } = ins.source;
            void _before_front;
            const listed = source.type === 'belt' && config.belts.some(belt => belt.id === source.id);
            return toConfig({ ...ins, source: withDefaultPickupType(source, listed) });
        }),
        belts: config.belts.map(belt => beltConfig(belt, config.inserters)),
        chests: config.chests.map(({ _chest_settings: memory, ...chest }) => {
            void memory;
            if (chest.type === ChestType.INFINITY_CHEST) {
                return toConfig({ ...chest, item_filter: chest.item_filter.filter(filter => filter.item_name !== null) });
            }
            if (isContainerChest(chest)) return toConfig(containerConfig(chest));
            return toConfig(chest);
        }),
        ...(config.drills && {
            drills: { ...config.drills, configs: config.drills.configs.map(toConfig) },
        }),
    } as Config;
}
