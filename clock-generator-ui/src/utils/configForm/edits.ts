import { sameItem, type ItemRef } from "clock-generator/light";
import type { SerializableTransferPlan } from 'clock-generator/browser';
import { ChestType, drillStopMarginForResearch, remapSplitterFeeds } from 'clock-generator/light';
import { beltGeometryEditProblem, endpointEditProblem } from '../inserterMetadata';
import { INSERTER_HANDS } from '../researchProfiles';
import {
    BELT_FORM_DEFAULT_STACK_SIZE,
    BELT_FORM_DEFAULT_TYPE,
    type BeltFormData,
    type ChestFormData,
    type ConfigFormData,
    type DrillFormData,
    type EntityKind,
    type InserterFormData,
    type ContainerChestFormData,
    type ContainerSettingsMemory,
    type MachineFormData,
    isContainerChest,
    isRocketSilo,
    sanitizePickupPathPositions,
} from './formData';

// Plain edits of the form state: each takes the state and returns the edited state, for `setConfig`

/** The id for a new entity of a kind: one past the highest of the kind's entities */
export function nextId(prev: ConfigFormData, kind: EntityKind): number {
    const items: { id: number }[] = kind === 'drills' ? prev.drills?.configs ?? [] : prev[kind];
    return Math.max(1, ...items.map((item) => item.id + 1));
}

/** Append a deep copy without changing references to the original entity. */
export function duplicateEntity(prev: ConfigFormData, kind: EntityKind, index: number): ConfigFormData {
    const list = kind === 'drills' ? prev.drills?.configs ?? [] : prev[kind];
    const item = list[index];
    if (!item) return prev;
    // A second inserter needs its own physical drop position; copying that position would invent geometry.
    if (kind === 'inserters' && (item as InserterFormData).sink.drop !== undefined) return prev;
    const copy = { ...structuredClone(item), id: nextId(prev, kind), _uuid: crypto.randomUUID() };
    if (kind === 'drills') {
        return { ...prev, drills: { ...prev.drills!, configs: [...prev.drills!.configs, copy as DrillFormData] } };
    }
    return { ...prev, [kind]: [...prev[kind], copy] };
}

/**
 * Numbers the entities 1, 2, 3 … by their place, keeping every other field. The map takes the old id of every entity
 * to its new one (the first entity wins where two had the same id).
 */
function renumberKind<T extends { id: number }>(items: T[]): { items: T[]; idMap: Map<number, number> } {
    const idMap = new Map<number, number>();
    items.forEach((item, i) => {
        if (!idMap.has(item.id)) idMap.set(item.id, i + 1);
    });
    return { items: items.map((item, i) => ({ ...item, id: i + 1 })), idMap };
}

/** Rearrange an id-bearing array and reassign sequential ids (1-based). Returns the new array and an old→new id map. */
function reorderWithIdReassignment<T extends { id: number }>(
    items: T[],
    fromIndex: number,
    toIndex: number,
): { items: T[]; idMap: Map<number, number> } {
    const reordered = [...items];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, moved);
    return renumberKind(reordered);
}

/** No entity has id 0: a reference to it is one not chosen, which the form shows empty and the generator rejects */
const UNSET_ID = 0;

/**
 * Moves the references to the entities of a kind along with their renumbering. A reference to an id that is not in
 * the map (the removed entity's, or one no entity had) is unset.
 */
function followRenumber(prev: ConfigFormData, kind: EntityKind, idMap: Map<number, number>): ConfigFormData {
    const type = kind === 'machines' ? 'machine' : kind === 'belts' ? 'belt' : kind === 'chests' ? 'chest' : undefined;
    // nothing refers to an inserter or a drill
    if (type === undefined) return prev;
    const followedId = (end: { type: string; id: number }): number =>
        end.type !== type || end.id === UNSET_ID ? end.id : idMap.get(end.id) ?? UNSET_ID;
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
            const id = idMap.get(connected.id);
            return id === undefined ? ground : { ...ground, connected: { list: kind, id } };
        }) }),
        inserters: prev.inserters.map(ins => ({
            ...ins, source: remapSplitterFeeds(follow(ins.source), (list, id) => list === kind ? idMap.get(id) : id), sink: follow(ins.sink),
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
function removeAndRenumber<T extends { id: number }>(items: T[], index: number): { items: T[]; idMap: Map<number, number> } | undefined {
    if (index < 0 || index >= items.length) return undefined;
    return renumberKind(items.filter((_, i) => i !== index));
}

// Target output
export function updateSetpoint(
    prev: ConfigFormData,
    field: keyof ConfigFormData['setpoint'],
    value: ConfigFormData['setpoint'][keyof ConfigFormData['setpoint']],
): ConfigFormData {
    // an optional field cleared is left out, not kept as undefined
    const target: Record<string, unknown> = { ...prev.setpoint };
    if (value === undefined) delete target[field];
    else target[field] = value;
    return sanitizePickupPathPositions({ ...prev, setpoint: target as ConfigFormData['setpoint'] });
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

export function updateMachine<Field extends keyof MachineFormData>(
    prev: ConfigFormData,
    index: number,
    field: Field,
    value: MachineFormData[Field],
): ConfigFormData {
    return {
        ...prev,
        machines: prev.machines.map((m, i) =>
            i === index ? { ...m, [field]: value } : m
        ),
    };
}

/** Sets several fields of a machine at once (the Machine picker sets the prototype, its source and its rule); undefined removes a field */
export function patchMachine(prev: ConfigFormData, index: number, patch: Partial<MachineFormData>): ConfigFormData {
    return {
        ...prev,
        machines: prev.machines.map((m, i) => {
            if (i !== index) return m;
            const next = { ...m, ...patch };
            for (const key of Object.keys(patch) as (keyof MachineFormData)[]) if (patch[key] === undefined) delete next[key];
            return next;
        }),
    };
}

export function removeMachine(prev: ConfigFormData, index: number): ConfigFormData {
    const removed = removeAndRenumber(prev.machines, index);
    if (!removed) return prev;
    return followRenumber({ ...prev, machines: removed.items }, 'machines', removed.idMap);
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

/** Keep no-op endpoint metadata and refuse moving a physical drop position onto another route. */
function withPreservedEndpoints(ins: InserterFormData, updates: Partial<InserterFormData>): InserterFormData {
    const endpoint = <E extends { type: InserterFormData['source']['type']; id: number }>(before: E, after: E | undefined, side: 'source' | 'sink'): E => {
        if (after === undefined) return before;
        // Source updates are complete endpoints: withNearLane deliberately removes the optional key for Not set.
        // No-op pickers/connections use endpointUpdate and send no replacement at all.
        if (before.type === after.type && before.id === after.id) return after;
        return endpointEditProblem(ins, side, after) === null ? after : before;
    };
    return { ...ins, ...updates, source: endpoint(ins.source, updates.source, 'source'),
        // Imported drop geometry is read-only, including attempts to clear it on the same route.
        sink: ins.sink.drop !== undefined ? ins.sink : endpoint(ins.sink, updates.sink, 'sink') };
}

/**
 * Filters set back to Automatic take a captured blacklist's mode with them: a blacklist that names nothing moves what no
 * filters move, and filters picked by hand later are the items to move, not a blacklist the engine refuses.
 */
function dropStaleFilterMode(next: InserterFormData, updates: Partial<InserterFormData>): void {
    if ('filters' in updates && !updates.filters?.length) delete next.filter_mode;
}

/** An update with `overrides` replaces the rule, so it is no longer one forced by Exclude from LCM. */
export function updateInserter(prev: ConfigFormData, index: number, updates: Partial<InserterFormData>): ConfigFormData {
    return {
        ...prev,
        inserters: prev.inserters.map((ins, i) => {
            if (i !== index) return ins;
            const next = withPreservedEndpoints(ins, updates);
            if ('overrides' in updates) delete next._forced_always;
            dropStaleFilterMode(next, updates);
            return next;
        }),
    };
}

/** One bulk edit; each row keeps its own fields and non-rule overrides. */
export function updateInserters(prev: ConfigFormData, uuids: readonly string[], updates: Partial<InserterFormData>): ConfigFormData {
    if (uuids.length === 0) return prev;
    const selected = new Set(uuids);
    return {
        ...prev,
        inserters: prev.inserters.map(ins => {
            if (!selected.has(ins._uuid)) return ins;
            const next = withPreservedEndpoints(ins, updates);
            if ('overrides' in updates) {
                delete next._forced_always;
                next.overrides = { ...ins.overrides, ...updates.overrides };
            }
            if ('filters' in updates && updates.filters === undefined) delete next.filters;
            dropStaleFilterMode(next, updates);
            if ('stack_size' in updates && updates.stack_size === undefined) delete next.stack_size;
            return next;
        }),
    };
}

export function removeInserter(prev: ConfigFormData, index: number): ConfigFormData {
    const removed = removeAndRenumber(prev.inserters, index);
    if (!removed) return prev;
    return followInserterRenumber(prev, removed);
}

function followInserterRenumber(prev: ConfigFormData, { items, idMap }: { items: InserterFormData[]; idMap: Map<number, number> }): ConfigFormData {
    return { ...prev, inserters: items.map(arm => ({
        ...arm, source: remapSplitterFeeds(arm.source, (list, id) => list === 'inserters' ? idMap.get(id) : id),
    })) };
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

export function updateBelt(prev: ConfigFormData, index: number, updates: Partial<BeltFormData>): ConfigFormData {
    const belt = prev.belts[index];
    if (belt && beltGeometryEditProblem(prev.inserters, belt, updates)) return prev;
    return sanitizePickupPathPositions({
        ...prev,
        belts: prev.belts.map((b, i) =>
            i === index ? { ...b, ...updates } : b
        ),
    });
}

export function removeBelt(prev: ConfigFormData, index: number): ConfigFormData {
    const removed = removeAndRenumber(prev.belts, index);
    if (!removed) return prev;
    return followRenumber({ ...prev, belts: removed.items }, 'belts', removed.idMap);
}

// Chests
export function addChest(prev: ConfigFormData, chestType: ChestType = ChestType.BUFFER_CHEST): ConfigFormData {
    const id = nextId(prev, 'chests');
    const newChest: ChestFormData = chestType === ChestType.BUFFER_CHEST
        ? {
            type: ChestType.BUFFER_CHEST,
            id,
            _uuid: crypto.randomUUID(),
            storage_size: 1,
            item_filter: null,
        }
        : chestType === ChestType.INFINITY_CHEST
            ? {
                type: ChestType.INFINITY_CHEST,
                id,
                _uuid: crypto.randomUUID(),
                item_filter: [{ item_name: null, request_count: 1 }],
            }
            // a car, a tank, a cargo wagon or a rocket silo starts empty, without filtered slots, at the game's defaults
            : { type: chestType, id, _uuid: crypto.randomUUID() } as ContainerChestFormData;
    return {
        ...prev,
        chests: [...prev.chests, newChest],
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
    return { ...memory, slot_filters: chest.slot_filters, slot_contents: chest.contents,
        ...(chest.type === ChestType.CARGO_WAGON ? { quality: chest.quality } : {}) };
}

/** The fields of a car, a tank, a cargo wagon or a rocket silo from what was set on it before, none left undefined */
function containerFromMemory(type: ChestType, id: number, uuid: string, memory: ContainerSettingsMemory): Record<string, unknown> {
    const fields: Record<string, unknown> = type === ChestType.ROCKET_SILO
        ? { recipe_quality: memory.recipe_quality, crafting_speed: memory.crafting_speed, productivity: memory.productivity, contents: memory.silo_contents }
        : { slot_filters: memory.slot_filters, contents: memory.slot_contents, ...(type === ChestType.CARGO_WAGON ? { quality: memory.quality } : {}) };
    return { type, id, _uuid: uuid, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) };
}

/** The same chest conversion for a dialog draft and the committed form. */
export function switchedChest(chest: ChestFormData, newType: ChestType, disposal = false): ChestFormData {
    if (chest.type === newType) return chest;
    if (isContainerChest(chest)) {
        const settings = { ...chest._chest_settings, container: containerMemory(chest) };
        if (newType !== ChestType.BUFFER_CHEST && newType !== ChestType.INFINITY_CHEST) {
            return { ...containerFromMemory(newType, chest.id, chest._uuid, settings.container), _chest_settings: settings } as ContainerChestFormData;
        }
        if (newType === ChestType.BUFFER_CHEST) {
            return { type: ChestType.BUFFER_CHEST, id: chest.id, _uuid: chest._uuid, storage_size: settings.storage_size ?? 1,
                item_filter: settings.buffer_filter ?? null, _chest_settings: settings };
        }
        return { type: ChestType.INFINITY_CHEST, id: chest.id, _uuid: chest._uuid,
            item_filter: disposal ? [] : (settings.infinity_filters ?? [{ item_name: settings.buffer_filter ?? null, request_count: 1 }]).map(filter => ({ ...filter })),
            ...(disposal ? { remove_unfiltered_items: true } : settings.remove_unfiltered_items !== undefined ? { remove_unfiltered_items: settings.remove_unfiltered_items } : {}),
            _chest_settings: settings };
    }
    if (newType !== ChestType.BUFFER_CHEST && newType !== ChestType.INFINITY_CHEST) {
        // a buffer or an infinity chest becomes a container: its own settings are kept for a switch back
        const settings = chest.type === ChestType.INFINITY_CHEST
            ? { ...chest._chest_settings, infinity_filters: chest.item_filter.map(filter => ({ ...filter })), remove_unfiltered_items: chest.remove_unfiltered_items }
            : { ...chest._chest_settings, buffer_filter: chest.item_filter, storage_size: chest.storage_size };
        return { ...containerFromMemory(newType, chest.id, chest._uuid, settings.container ?? {}), _chest_settings: settings } as ContainerChestFormData;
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
    const restoreEmpty = chest._chest_settings?.infinity_filters !== undefined && previous.length === 0
        && sameItem(chest.item_filter, chest._chest_settings.buffer_filter);
    const first = { item_name: chest.item_filter, request_count: sameItem(previous[0]?.item_name, chest.item_filter) ? previous[0]?.request_count ?? 1 : 1 };
    return {
        type: ChestType.INFINITY_CHEST, id: chest.id, _uuid: chest._uuid,
        item_filter: disposal || restoreEmpty ? [] : [first, ...previous.slice(1).map(filter => ({ ...filter }))],
        ...(disposal ? { remove_unfiltered_items: true } : chest._chest_settings?.remove_unfiltered_items !== undefined ? { remove_unfiltered_items: chest._chest_settings.remove_unfiltered_items } : {}),
        _chest_settings: { ...chest._chest_settings, buffer_filter: chest.item_filter, storage_size: chest.storage_size },
    };
}

export function switchChestType(prev: ConfigFormData, index: number, newType: ChestType, disposal = false): ConfigFormData {
    return { ...prev, chests: prev.chests.map((chest, i) => i === index ? switchedChest(chest, newType, disposal) : chest) };
}

export function removeChest(prev: ConfigFormData, index: number): ConfigFormData {
    const removed = removeAndRenumber(prev.chests, index);
    if (!removed) return prev;
    return followRenumber({ ...prev, chests: removed.items }, 'chests', removed.idMap);
}

// Drills
export function addDrill(prev: ConfigFormData): ConfigFormData {
    const currentDrills = prev.drills ?? { configs: [] };
    return {
        ...prev,
        drills: {
            ...currentDrills,
            configs: [
                ...currentDrills.configs,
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
    if (!prev.drills) return prev;
    const removed = removeAndRenumber(prev.drills.configs, index);
    if (!removed) return prev;
    return { ...prev, drills: { ...prev.drills, configs: removed.items } };
}

// Overrides
export function updateOverrides(
    prev: ConfigFormData,
    field: keyof NonNullable<ConfigFormData['overrides']>,
    value: NonNullable<ConfigFormData['overrides']>[keyof NonNullable<ConfigFormData['overrides']>],
): ConfigFormData {
    const newOverrides = {
        ...prev.overrides,
        [field]: value,
    };
    // Remove null/undefined values
    Object.keys(newOverrides).forEach((key) => {
        const val = newOverrides[key as keyof typeof newOverrides];
        if (val === undefined || val === null) {
            delete newOverrides[key as keyof typeof newOverrides];
        }
    });
    // If no overrides left, remove the object
    if (Object.keys(newOverrides).length === 0) {
        const { overrides: _overrides, ...rest } = prev;
        void _overrides;
        return rest as ConfigFormData;
    }
    return {
        ...prev,
        overrides: newOverrides,
    };
}

/**
 * Sets the ingredients left out of the LCM. An inserter whose items are now all excluded and that has no rule of its
 * own (AUTO) is forced to ALWAYS, and flagged so; including one of its items again takes away only that forced ALWAYS.
 * A rule the player set (ALWAYS, CLOCKED or CONDITIONAL) is never replaced or removed.
 */
export function updateIgnoredIngredients(
    prev: ConfigFormData,
    items: ItemRef[],
    transferPlan: SerializableTransferPlan,
): ConfigFormData {
    const updatedInserters = prev.inserters.map((ins) => {
        const planEntry = transferPlan.entities.find(
            (e) => e.entity_type === 'inserter' && e.entity_number === ins.id
        );
        if (!planEntry || planEntry.item_transfers.length === 0) return ins;

        const allNowIgnored = planEntry.item_transfers.every((t) => items.some(item => sameItem(item, t.item_name)));
        const mode = ins.overrides?.enable_control?.mode ?? 'AUTO';

        if (allNowIgnored) {
            // a rule of the player's own stays; an inserter already forced stays forced
            if (mode !== 'AUTO') return ins;
            return {
                ...ins,
                overrides: {
                    ...ins.overrides,
                    enable_control: { mode: 'ALWAYS' as const },
                },
                _forced_always: true as const,
            };
        }
        if (ins._forced_always) {
            const { _forced_always: _f, overrides, ...unflagged } = ins;
            void _f;
            // any rule other than the forced ALWAYS stays (replacing the rule unflags the inserter, so this is only
            // a safeguard)
            if (mode !== 'ALWAYS') return overrides ? { ...unflagged, overrides } : unflagged;
            // the ALWAYS was put there by Exclude, so it goes, and the overrides with it once none is left
            const { enable_control: _ec, ...restOverrides } = overrides ?? {};
            void _ec;
            return Object.keys(restOverrides).length > 0 ? { ...unflagged, overrides: restOverrides } : unflagged;
        }

        return ins;
    });

    const newOverrides = {
        ...prev.overrides,
        ignored_lcm_ingredients: items.length > 0 ? items : undefined,
    };
    if (newOverrides.ignored_lcm_ingredients === undefined) {
        delete newOverrides.ignored_lcm_ingredients;
    }

    // Use the same pattern as updateOverrides: remove the overrides key entirely when empty
    if (Object.keys(newOverrides).length === 0) {
        const { overrides: _o, ...rest } = prev;
        void _o;
        return { ...rest, inserters: updatedInserters } as ConfigFormData;
    }

    return {
        ...prev,
        inserters: updatedInserters,
        overrides: newOverrides,
    };
}

// ── Reorders ──────────────────────────────────────────────────────────
// Each rearranges the array, reassigns sequential IDs, then follows the
// renumbering in the references to the kind, as a remove does.

export function reorderMachines(prev: ConfigFormData, fromIndex: number, toIndex: number): ConfigFormData {
    const { items, idMap } = reorderWithIdReassignment(prev.machines, fromIndex, toIndex);
    return followRenumber({ ...prev, machines: items }, 'machines', idMap);
}

export function reorderInserters(prev: ConfigFormData, fromIndex: number, toIndex: number): ConfigFormData {
    return followInserterRenumber(prev, reorderWithIdReassignment(prev.inserters, fromIndex, toIndex));
}

export function reorderBelts(prev: ConfigFormData, fromIndex: number, toIndex: number): ConfigFormData {
    const { items, idMap } = reorderWithIdReassignment(prev.belts, fromIndex, toIndex);
    return followRenumber({ ...prev, belts: items }, 'belts', idMap);
}

export function reorderChests(prev: ConfigFormData, fromIndex: number, toIndex: number): ConfigFormData {
    const { items, idMap } = reorderWithIdReassignment(prev.chests, fromIndex, toIndex);
    return followRenumber({ ...prev, chests: items }, 'chests', idMap);
}

export function reorderDrills(prev: ConfigFormData, fromIndex: number, toIndex: number): ConfigFormData {
    if (!prev.drills) return prev;
    const { items } = reorderWithIdReassignment(prev.drills.configs, fromIndex, toIndex);
    return { ...prev, drills: { ...prev.drills, configs: items } };
}
