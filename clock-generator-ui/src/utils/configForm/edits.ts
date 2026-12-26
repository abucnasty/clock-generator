import { ChestType, drillStopMarginForResearch, remapSplitterFeeds, sameItem } from 'clock-generator/light';
import { containerSlotCount, resizedSlotFilters, withSlotFilters, withoutBlockedPast } from '../containerSlotFilters';
import { INSERTER_HANDS } from '../researchProfiles';
import {
    BELT_FORM_DEFAULT_STACK_SIZE,
    BELT_FORM_DEFAULT_TYPE,
    type ChestFormData,
    type ConfigFormData,
    type DrillFormData,
    type EntityKind,
    type ContainerChestFormData,
    type ContainerSettingsMemory,
    type SlotContainerFormData,
    type SlotFilterFormData,
    isContainerChest,
    isRocketSilo,
} from './formData';

// Plain edits of the form state: each takes the state and returns the edited state, for `setConfig`

type EntityRow = Pick<DrillFormData, 'id' | '_uuid' | 'entity_number'>;

function nextRowId(items: readonly { id: number }[]): number {
    return Math.max(1, ...items.map((item) => item.id + 1));
}

function editRows(
    prev: ConfigFormData,
    kind: EntityKind,
    edit: <T extends EntityRow>(items: T[]) => { items: T[]; id_map?: Map<number, number> } | undefined,
): ConfigFormData {
    if (kind === 'drills') {
        if (!prev.drills) return prev;
        const next = edit(prev.drills.configs);
        // nothing refers to a drill
        return next ? { ...prev, drills: { ...prev.drills, configs: next.items } } : prev;
    }
    const target_kind = kind;
    const finish = (next: ConfigFormData, id_map?: Map<number, number>): ConfigFormData =>
        id_map ? followRenumber(next, target_kind, id_map) : next;
    switch (target_kind) {
        case 'machines': { const next = edit(prev.machines); return next ? finish({ ...prev, machines: next.items }, next.id_map) : prev; }
        case 'inserters': { const next = edit(prev.inserters); return next ? finish({ ...prev, inserters: next.items }, next.id_map) : prev; }
        case 'belts': { const next = edit(prev.belts); return next ? finish({ ...prev, belts: next.items }, next.id_map) : prev; }
        case 'chests': { const next = edit(prev.chests); return next ? finish({ ...prev, chests: next.items }, next.id_map) : prev; }
    }
}

/** The id for a new entity of a kind: one past the highest of the kind's entities */
export function nextId(prev: ConfigFormData, kind: EntityKind): number {
    return nextRowId(kind === 'drills' ? prev.drills?.configs ?? [] : prev[kind]);
}

/** Append a deep copy without changing references to the original entity. The copy stands for no entity of the pasted blueprint. */
export function duplicateEntity(prev: ConfigFormData, kind: EntityKind, index: number): ConfigFormData {
    // A second inserter needs its own physical drop position; copying that position would invent geometry.
    if (kind === 'inserters' && prev.inserters[index]?.sink.drop !== undefined) return prev;
    return editRows(prev, kind, <T extends EntityRow>(list: T[]) => {
        const item = list[index];
        if (!item) return undefined;
        const copy: T = { ...structuredClone(item), id: nextRowId(list), _uuid: crypto.randomUUID() };
        delete copy.entity_number;
        return { items: [...list, copy] };
    });
}

/**
 * Numbers the entities 1, 2, 3 … by their place, keeping every other field. The map takes the old id of every entity
 * to its new one (the first entity wins where two had the same id).
 */
function renumberKind<T extends { id: number }>(items: T[]): { items: T[]; id_map: Map<number, number> } {
    const id_map = new Map<number, number>();
    items.forEach((item, i) => {
        if (!id_map.has(item.id)) id_map.set(item.id, i + 1);
    });
    return { items: items.map((item, i) => ({ ...item, id: i + 1 })), id_map };
}

/** Rearrange an id-bearing array and reassign sequential ids (1-based). Returns the new array and an old→new id map. */
function reorderWithIdReassignment<T extends { id: number }>(
    items: T[],
    from_index: number,
    to_index: number,
): { items: T[]; id_map: Map<number, number> } {
    const reordered = [...items];
    const [moved] = reordered.splice(from_index, 1);
    reordered.splice(to_index, 0, moved);
    return renumberKind(reordered);
}

/** No entity has id 0: a reference to it is one not chosen, which the form shows empty and the generator rejects */
const UNSET_ID = 0;

const TARGET_TYPE = { machines: 'machine', belts: 'belt', chests: 'chest' } as const;

/**
 * Moves the references to the entities of a kind along with their renumbering. A reference to an id that is not in
 * the map (the removed entity's, or one no entity had) is unset.
 */
function followRenumber(prev: ConfigFormData, kind: Exclude<EntityKind, 'drills'>, id_map: Map<number, number>): ConfigFormData {
    if (kind === 'inserters') {
        return { ...prev, inserters: prev.inserters.map(arm => ({
            ...arm, source: remapSplitterFeeds(arm.source, (list, id) => list === 'inserters' ? id_map.get(id) : id),
        })) };
    }
    const type = TARGET_TYPE[kind];
    const followedId = (end: { type: string; id: number }): number =>
        end.type !== type || end.id === UNSET_ID ? end.id : id_map.get(end.id) ?? UNSET_ID;
    const follow = <E extends { type: string; id: number }>(end: E): E => {
        const id = followedId(end);
        if (id === end.id) return end;
        // an unset end has no lane
        return id === UNSET_ID ? { type: end.type, id } as E : { ...end, id };
    };
    return {
        ...prev,
        ...(prev._ground_inserters && { _ground_inserters: prev._ground_inserters.map(row => {
            const { connected, ...ground } = row;
            if (connected?.list !== kind) return row;
            const id = id_map.get(connected.id);
            return id === undefined ? ground : { ...ground, connected: { list: kind, id } };
        }) }),
        inserters: prev.inserters.map(ins => ({
            ...ins, source: remapSplitterFeeds(follow(ins.source), (list, id) => list === kind ? id_map.get(id) : id), sink: follow(ins.sink),
        })),
        ...(prev.drills && {
            drills: { ...prev.drills, configs: prev.drills.configs.map((d) => ({
                ...d,
                // Keep the drill's margin or drop position while its target is unset.
                target: { ...d.target, id: followedId(d.target) },
            })) },
        }),
        // a machine that places its results itself names the container they go into
        ...((type === 'chest' || type === 'machine') && {
            machines: prev.machines.map((m) => m.result_target === undefined ? m : { ...m, result_target: follow(m.result_target) }),
        }),
    };
}

/** Takes out the entity at an index and renumbers the rest; undefined if there is none there */
function removeAndRenumber<T extends { id: number }>(items: T[], index: number): { items: T[]; id_map: Map<number, number> } | undefined {
    if (index < 0 || index >= items.length) return undefined;
    return renumberKind(items.filter((_, i) => i !== index));
}

function removeKind(prev: ConfigFormData, kind: EntityKind, index: number): ConfigFormData {
    return editRows(prev, kind, <T extends EntityRow>(items: T[]) => removeAndRenumber(items, index));
}

function reorderKind(prev: ConfigFormData, kind: EntityKind, from_index: number, to_index: number): ConfigFormData {
    return editRows(prev, kind, <T extends EntityRow>(items: T[]) => reorderWithIdReassignment(items, from_index, to_index));
}

// Machines
export function addMachine(prev: ConfigFormData): ConfigFormData {
    return {
        ...prev,
        machines: [
            ...prev.machines,
            {
                id: nextId(prev, 'machines'),
                _uuid: crypto.randomUUID(),
                recipe: null,
                productivity: 0,
                crafting_speed: 1,
                // every entity in the game has a quality, Normal unless built otherwise
                quality: 'normal',
            }
        ],
    };
}

export function removeMachine(prev: ConfigFormData, index: number): ConfigFormData {
    return removeKind(prev, 'machines', index);
}

// Inserters
export function addInserter(prev: ConfigFormData): ConfigFormData {
    return {
        ...prev,
        inserters: [
            ...prev.inserters,
            {
                id: nextId(prev, 'inserters'),
                _uuid: crypto.randomUUID(),
                source: { type: 'machine', id: 1 },
                sink: { type: 'belt', id: 1 },
            }
        ],
    };
}

export function removeInserter(prev: ConfigFormData, index: number): ConfigFormData {
    return removeKind(prev, 'inserters', index);
}

// Belts
export function addBelt(prev: ConfigFormData): ConfigFormData {
    return {
        ...prev,
        belts: [
            ...prev.belts,
            {
                id: nextId(prev, 'belts'),
                _uuid: crypto.randomUUID(),
                type: BELT_FORM_DEFAULT_TYPE,
                lanes: [{ ingredient: null, stack_size: BELT_FORM_DEFAULT_STACK_SIZE }, { ingredient: null, stack_size: BELT_FORM_DEFAULT_STACK_SIZE }],
            },
        ],
    };
}

export function removeBelt(prev: ConfigFormData, index: number): ConfigFormData {
    return removeKind(prev, 'belts', index);
}

// Chests
export function addChest(prev: ConfigFormData, chest_type: ChestType = ChestType.BUFFER_CHEST): ConfigFormData {
    const id = nextId(prev, 'chests');
    const new_chest: ChestFormData = chest_type === ChestType.BUFFER_CHEST
        ? {
            type: ChestType.BUFFER_CHEST,
            id,
            _uuid: crypto.randomUUID(),
            storage_size: 1,
            item_filter: null,
        }
        : chest_type === ChestType.INFINITY_CHEST
            ? {
                type: ChestType.INFINITY_CHEST,
                id,
                _uuid: crypto.randomUUID(),
                item_filter: [{ item_name: null, request_count: 1 }],
            }
            // a car, a tank, a cargo wagon or a rocket silo starts empty, without filtered slots, at the game's defaults
            : { type: chest_type, id, _uuid: crypto.randomUUID() } as ContainerChestFormData;
    return {
        ...prev,
        chests: [...prev.chests, new_chest],
    };
}

export function updateChest(prev: ConfigFormData, index: number, updates: Partial<ChestFormData>): ConfigFormData {
    return {
        ...prev,
        chests: prev.chests.map((c, i) =>
            i === index ? { ...c, ...updates } as ChestFormData : c
        ),
    };
}

/** What a car, a tank, a cargo wagon or a rocket silo has set, to be kept while it is switched to another type */
function containerMemory(chest: ContainerChestFormData): ContainerSettingsMemory {
    const memory = { ...chest._chest_settings?.container };
    if (isRocketSilo(chest)) {
        return { ...memory, recipe_quality: chest.recipe_quality, crafting_speed: chest.crafting_speed, productivity: chest.productivity, silo_contents: chest.contents };
    }
    const count = containerSlotCount(chest);
    // the blocked slots left out at the switch to this type are still meant, unless a wagon has had another quality since
    const unchanged = chest.type !== ChestType.CARGO_WAGON || count === containerSlotCount({ type: chest.type, quality: memory.quality });
    const shown = shownSlotFilters(chest.type, memory);
    const left_out = unchanged ? memory.slot_filters?.filter(filter => !shown?.includes(filter)) ?? [] : [];
    const slot_filters = withSlotFilters(chest.slot_filters, left_out);
    return { ...memory, slot_filters, slot_contents: chest.contents,
        ...(chest.type === ChestType.CARGO_WAGON ? { quality: chest.quality } : {}) };
}

/**
 * The slot filters that a car, a tank or a cargo wagon shows of those remembered. Blocked slots past its last one stay in the
 * memory only, as the generator refuses a filter there. A wagon that ends in an open slot shows them, as another quality can have them.
 */
function shownSlotFilters(type: SlotContainerFormData['type'], { slot_filters, quality }: ContainerSettingsMemory): SlotFilterFormData[] | undefined {
    const count = containerSlotCount({ type, quality });
    return slot_filters && (type === ChestType.CARGO_WAGON ? resizedSlotFilters(slot_filters, count, count) : withoutBlockedPast(slot_filters, count));
}

/** The fields of a car, a tank, a cargo wagon or a rocket silo from what was set on it before, none left undefined */
function containerFromMemory(type: ContainerChestFormData['type'], id: number, uuid: string, memory: ContainerSettingsMemory): Record<string, unknown> {
    const fields: Record<string, unknown> = type === ChestType.ROCKET_SILO
        ? { recipe_quality: memory.recipe_quality, crafting_speed: memory.crafting_speed, productivity: memory.productivity, contents: memory.silo_contents }
        : { slot_filters: shownSlotFilters(type, memory), contents: memory.slot_contents, ...(type === ChestType.CARGO_WAGON ? { quality: memory.quality } : {}) };
    return { type, id, _uuid: uuid, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) };
}

/**
 * The same chest conversion for a dialog draft and the committed form. The row still stands for the same entity at the
 * same place. Only a buffer chest has a prototype: another type remembers it for the switch back.
 */
export function switchedChest(chest: ChestFormData, new_type: ChestType, disposal = false): ChestFormData {
    if (chest.type === new_type) return chest;
    const switched = chestOfType(chest, new_type, disposal);
    const prototype = new_type === ChestType.BUFFER_CHEST ? switched._chest_settings?.prototype : undefined;
    return {
        ...switched,
        ...(prototype !== undefined && { prototype }),
        ...(chest.position !== undefined && { position: chest.position }),
        ...(chest.entity_number !== undefined && { entity_number: chest.entity_number }),
    };
}

function chestOfType(chest: ChestFormData, new_type: ChestType, disposal: boolean): ChestFormData {
    if (isContainerChest(chest)) {
        const settings = { ...chest._chest_settings, container: containerMemory(chest) };
        if (new_type !== ChestType.BUFFER_CHEST && new_type !== ChestType.INFINITY_CHEST) {
            return { ...containerFromMemory(new_type, chest.id, chest._uuid, settings.container), _chest_settings: settings } as ContainerChestFormData;
        }
        if (new_type === ChestType.BUFFER_CHEST) {
            return { type: ChestType.BUFFER_CHEST, id: chest.id, _uuid: chest._uuid, storage_size: settings.storage_size ?? 1,
                item_filter: settings.buffer_filter ?? null, _chest_settings: settings };
        }
        return { type: ChestType.INFINITY_CHEST, id: chest.id, _uuid: chest._uuid,
            item_filter: disposal ? [] : (settings.infinity_filters ?? [{ item_name: settings.buffer_filter ?? null, request_count: 1 }]).map(filter => ({ ...filter })),
            ...(disposal ? { remove_unfiltered_items: true } : settings.remove_unfiltered_items !== undefined ? { remove_unfiltered_items: settings.remove_unfiltered_items } : {}),
            _chest_settings: settings };
    }
    if (new_type !== ChestType.BUFFER_CHEST && new_type !== ChestType.INFINITY_CHEST) {
        // a buffer or an infinity chest becomes a container: its own settings are kept for a switch back
        const settings = chest.type === ChestType.INFINITY_CHEST
            ? { ...chest._chest_settings, infinity_filters: chest.item_filter.map(filter => ({ ...filter })), remove_unfiltered_items: chest.remove_unfiltered_items }
            : { ...chest._chest_settings, buffer_filter: chest.item_filter, storage_size: chest.storage_size, prototype: chest.prototype };
        return { ...containerFromMemory(new_type, chest.id, chest._uuid, settings.container ?? {}), _chest_settings: settings } as ContainerChestFormData;
    }
    if (chest.type === ChestType.INFINITY_CHEST) {
        return {
            type: ChestType.BUFFER_CHEST, id: chest.id, _uuid: chest._uuid,
            storage_size: chest._chest_settings?.storage_size ?? 1,
            item_filter: chest.item_filter[0]?.item_name ?? chest._chest_settings?.buffer_filter ?? null,
            _chest_settings: { ...chest._chest_settings, buffer_filter: chest.item_filter[0]?.item_name ?? chest._chest_settings?.buffer_filter ?? null, infinity_filters: chest.item_filter.map(filter => ({ ...filter })), remove_unfiltered_items: chest.remove_unfiltered_items },
        };
    }
    const previous = chest._chest_settings?.infinity_filters ?? [];
    const restore_empty = chest._chest_settings?.infinity_filters !== undefined && previous.length === 0
        && sameItem(chest.item_filter, chest._chest_settings.buffer_filter);
    const first = { item_name: chest.item_filter, request_count: sameItem(previous[0]?.item_name, chest.item_filter) ? previous[0]?.request_count ?? 1 : 1 };
    return {
        type: ChestType.INFINITY_CHEST, id: chest.id, _uuid: chest._uuid,
        item_filter: disposal || restore_empty ? [] : [first, ...previous.slice(1).map(filter => ({ ...filter }))],
        ...(disposal ? { remove_unfiltered_items: true } : chest._chest_settings?.remove_unfiltered_items !== undefined ? { remove_unfiltered_items: chest._chest_settings.remove_unfiltered_items } : {}),
        _chest_settings: { ...chest._chest_settings, buffer_filter: chest.item_filter, storage_size: chest.storage_size, prototype: chest.prototype },
    };
}

export function switchChestType(prev: ConfigFormData, index: number, new_type: ChestType, disposal = false): ConfigFormData {
    return { ...prev, chests: prev.chests.map((chest, i) => i === index ? switchedChest(chest, new_type, disposal) : chest) };
}

export function removeChest(prev: ConfigFormData, index: number): ConfigFormData {
    return removeKind(prev, 'chests', index);
}

// Drills
export function addDrill(prev: ConfigFormData): ConfigFormData {
    const current_drills = prev.drills ?? { configs: [] };
    return {
        ...prev,
        drills: {
            ...current_drills,
            configs: [
                ...current_drills.configs,
                {
                    id: nextId(prev, 'drills'),
                    _uuid: crypto.randomUUID(),
                    type: 'electric-mining-drill' as const,
                    mined_item_name: null,
                    speed_bonus: 0,
                    productivity: 0,
                    target: { type: 'machine' as const, id: 1 },
                },
            ],
        },
    };
}

function movedDrillTarget(from: DrillFormData['target'], to: DrillFormData['target'], research: ConfigFormData['research']): DrillFormData['target'] {
    if (to.type !== 'machine' || to.stop_margin !== undefined) return to;
    const margin = from.type === 'machine' ? from.stop_margin
        : research && drillStopMarginForResearch(INSERTER_HANDS['stack-inserter'].bonus, research.bonuses.bulk_inserter_capacity_bonus);
    return margin === undefined ? to : { ...to, stop_margin: margin };
}

export function updateDrill(prev: ConfigFormData, index: number, updates: Partial<DrillFormData>): ConfigFormData {
    if (!prev.drills) return prev;
    return {
        ...prev,
        drills: {
            ...prev.drills,
            configs: prev.drills.configs.map((d, i) => {
                if (i !== index) return d;
                const target = updates.target === undefined ? d.target : movedDrillTarget(d.target, updates.target, prev.research);
                return { ...d, ...updates, target };
            }),
        },
    };
}

export function removeDrill(prev: ConfigFormData, index: number): ConfigFormData {
    return removeKind(prev, 'drills', index);
}

// Overrides
export function updateOverrides(
    prev: ConfigFormData,
    field: keyof NonNullable<ConfigFormData['overrides']>,
    value: NonNullable<ConfigFormData['overrides']>[keyof NonNullable<ConfigFormData['overrides']>],
): ConfigFormData {
    const new_overrides = {
        ...prev.overrides,
        [field]: value,
    };
    // Remove null/undefined values
    Object.keys(new_overrides).forEach((key) => {
        const val = new_overrides[key as keyof typeof new_overrides];
        if (val === undefined || val === null) {
            delete new_overrides[key as keyof typeof new_overrides];
        }
    });
    // If no overrides left, remove the object
    if (Object.keys(new_overrides).length === 0) {
        const { overrides: _overrides, ...rest } = prev;
        void _overrides;
        return rest as ConfigFormData;
    }
    return {
        ...prev,
        overrides: new_overrides,
    };
}

// ── Reorders ──────────────────────────────────────────────────────────
// Each rearranges the array, reassigns sequential IDs, then follows the
// renumbering in the references to the kind, as a remove does.

export function reorderMachines(prev: ConfigFormData, from_index: number, to_index: number): ConfigFormData {
    return reorderKind(prev, 'machines', from_index, to_index);
}

export function reorderInserters(prev: ConfigFormData, from_index: number, to_index: number): ConfigFormData {
    return reorderKind(prev, 'inserters', from_index, to_index);
}

export function reorderBelts(prev: ConfigFormData, from_index: number, to_index: number): ConfigFormData {
    return reorderKind(prev, 'belts', from_index, to_index);
}

export function reorderChests(prev: ConfigFormData, from_index: number, to_index: number): ConfigFormData {
    return reorderKind(prev, 'chests', from_index, to_index);
}

export function reorderDrills(prev: ConfigFormData, from_index: number, to_index: number): ConfigFormData {
    return reorderKind(prev, 'drills', from_index, to_index);
}
