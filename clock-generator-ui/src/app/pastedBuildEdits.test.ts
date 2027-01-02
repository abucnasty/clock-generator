// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { ChestType, itemRef } from 'clock-generator/light';
import type { InserterCoverageIssue, InserterFixOption } from 'clock-generator/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page_builds } from '@/app/pageBuilds';
import { useConfigForm } from '@/features/configuration';
import { belt, bufferChest, build, containerChest, drill, infinityChest, inserter, machine } from '@/test/fixtures';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import { beltStrategyUpdate, type BeltFormData, type BeltLaneFormData, type ConfigFormData, type EnableControlOverride } from '@/utils/configForm/formData';

const { quiet } = vi.hoisted(() => ({ quiet: vi.fn() }));
vi.mock('@/worker/engineClient', () => ({ askEngine: vi.fn(() => new Promise(() => {})) }));
vi.mock('@/hooks/useMessages', () => ({ useNotify: () => quiet, useDismissMessage: () => quiet, useAnnounce: () => quiet, useAnnounceMessage: () => quiet }));

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
});

const blueprint = '0pasted';
const plate = itemRef('iron-plate');
const cable = itemRef('copper-cable');
const always: EnableControlOverride = { mode: 'ALWAYS' };

const lanes = (change: Partial<BeltLaneFormData>): Partial<BeltFormData> => {
    const [first, second] = belt(1).lanes;
    return { lanes: [first, { ...second, ...change }] };
};

/** A build with two rows of each kind, each with the number of its entity */
const pasted = (): ConfigFormData => build({
    machines: [machine(1, { entity_number: 11 }), machine(2, { recipe: itemRef('electronic-circuit'), entity_number: 12 })],
    inserters: [
        inserter(1, { source: { type: 'belt', id: 1, path_position: { '1': 0.5 } }, sink: { type: 'machine', id: 1 }, filters: [plate], stack_size: 4,
            overrides: { animation: { pickup_duration_ticks: 9 } }, entity_number: 21 }),
        inserter(2, { source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, entity_number: 22 }),
    ],
    belts: [belt(1, { entity_number: 31 }), belt(2, { strategy: 'export', ...lanes({ consumption_per_second: 2 }), entity_number: 32 })],
    chests: [bufferChest(1, { item_filter: plate, entity_number: 41 }), infinityChest(2, { entity_number: 42 }), containerChest(3, ChestType.CAR, { entity_number: 43 })],
    drills: { configs: [drill(1, { entity_number: 51 }), drill(2, { target: { type: 'machine', id: 2 }, entity_number: 52 })] },
    pasted_build: { blueprint },
});

const openForm = (form: ConfigFormData) => {
    const { result } = renderHook(() => useConfigForm(page_builds));
    act(() => result.current.replaceConfig(form));
    return result;
};
type FormHook = ReturnType<typeof useConfigForm>;
type Change = (hook: FormHook) => void;
type Cases = { unmarked?: Record<string, Change>; marked?: Record<string, Change> };

const issue = (kind: InserterCoverageIssue['kind']): InserterCoverageIssue =>
    ({ kind, machine_id: 2, recipe: itemRef('electronic-circuit'), item_name: cable, fix_options: [] });
const fix = (option: InserterFixOption, kind: InserterCoverageIssue['kind'] = 'missing_input_inserter'): Change => hook => hook.applyInserterFix(issue(kind), option);

/** Every edit of the form, by its function: the cases that leave the build as pasted, and those that mark it as changed */
const EDITS = {
    updateSetpoint: { unmarked: {
        item: hook => hook.updateSetpoint('item', cable),
        rate: hook => hook.updateSetpoint('items_per_second', 7),
        // the inserter's pickup positions go with it
        copies: hook => hook.updateSetpoint('copies', 3),
        'copy offset': hook => hook.updateSetpoint('copy_offset', { x: 3, y: 0 }),
        counts: hook => hook.updateSetpoint('counts', 'destroyed'),
    } },
    updateOverrides: { unmarked: { 'a generator setting': hook => hook.updateOverrides('search_for_fewer_wake_ups', true) } },
    applyResearch: { unmarked: {
        'research and the values it gives': hook => hook.applyResearch({ ...hook.config, machines: hook.config.machines.map(row => ({ ...row, productivity: 50 })),
            inserters: hook.config.inserters.map(row => ({ ...row, stack_size: 12 })) }),
    } },
    reorderEntity: { unmarked: {
        machines: hook => hook.reorderEntity('machines', 0, 1),
        inserters: hook => hook.reorderEntity('inserters', 0, 1),
        belts: hook => hook.reorderEntity('belts', 0, 1),
        chests: hook => hook.reorderEntity('chests', 0, 2),
        drills: hook => hook.reorderEntity('drills', 0, 1),
    } },
    updateInserter: {
        unmarked: {
            filters: hook => hook.updateInserter(0, { filters: [cable] }),
            'no filters': hook => hook.updateInserter(0, { filters: undefined }),
            'filter mode': hook => hook.updateInserter(0, { filter_mode: 'blacklist' }),
            'when it is enabled': hook => hook.updateInserter(0, { overrides: { enable_control: always } }),
            'when one without other settings is enabled': hook => hook.updateInserter(1, { overrides: { enable_control: always } }),
        },
        marked: {
            source: hook => hook.updateInserter(0, { source: { type: 'belt', id: 2 } }),
            'near lane': hook => hook.updateInserter(0, { source: { ...hook.config.inserters[0].source, near_lane: 2 } }),
            sink: hook => hook.updateInserter(1, { sink: { type: 'chest', id: 2 } }),
            type: hook => hook.updateInserter(0, { prototype: 'bulk-inserter' }),
            quality: hook => hook.updateInserter(0, { quality: 'rare' }),
            'stack size': hook => hook.updateInserter(0, { stack_size: 1 }),
            'pickup duration': hook => hook.updateInserter(0, { overrides: { animation: { pickup_duration_ticks: 12 } } }),
            'filters together with the type': hook => hook.updateInserter(0, { filters: [cable], prototype: 'bulk-inserter' }),
        },
    },
    updateInserters: {
        unmarked: {
            filters: hook => hook.updateInserters(['inserter-1', 'inserter-2'], { filters: [cable] }),
            'when they are enabled': hook => hook.updateInserters(['inserter-1', 'inserter-2'], { overrides: { enable_control: always } }),
        },
        marked: { 'stack size': hook => hook.updateInserters(['inserter-1', 'inserter-2'], { stack_size: 2 }) },
    },
    updateBelt: {
        unmarked: {
            'lane item': hook => hook.updateBelt(0, lanes({ ingredient: cable })),
            'lane supply': hook => hook.updateBelt(0, lanes({ supply_rate: 5 })),
            'lane end': hook => hook.updateBelt(0, lanes({ lane_end: { kind: 'infinite' } })),
            'lane sharing': hook => hook.updateBelt(0, lanes({ sharing: 'per_copy' })),
            strategy: hook => hook.updateBelt(0, { strategy: 'export' }),
            'lane consumption, which only the export strategy has': hook => hook.updateBelt(0, lanes({ consumption_per_second: 3 })),
            'the normal strategy, which drops the consumption': hook => hook.updateBelt(1, beltStrategyUpdate(hook.config.belts[1], 'normal')),
        },
        marked: {
            type: hook => hook.updateBelt(0, { type: 'fast-transport-belt' }),
            'lane stack size': hook => hook.updateBelt(0, lanes({ stack_size: 1 })),
        },
    },
    updateDrill: {
        unmarked: { 'when it is enabled': hook => hook.updateDrill(0, { overrides: { enable_control: always } }) },
        marked: {
            type: hook => hook.updateDrill(0, { type: 'big-mining-drill' }),
            'mined item': hook => hook.updateDrill(0, { mined_item_name: itemRef('copper-ore') }),
            speed: hook => hook.updateDrill(0, { speed_bonus: 50 }),
            productivity: hook => hook.updateDrill(0, { productivity: 10 }),
            target: hook => hook.updateDrill(0, { target: { type: 'machine', id: 2 } }),
        },
    },
    updateMachine: { marked: {
        recipe: hook => hook.updateMachine(0, 'recipe', cable),
        speed: hook => hook.updateMachine(0, 'crafting_speed', 3),
        productivity: hook => hook.updateMachine(0, 'productivity', 40),
    } },
    patchMachine: {
        unmarked: { 'the machine it has, picked by hand': hook => hook.patchMachine(0, { prototype: undefined, _prototype_source: 'hand' }) },
        marked: {
            machine: hook => hook.patchMachine(0, { prototype: 'foundry' }),
            quality: hook => hook.patchMachine(0, { quality: 'epic' }),
            fuel: hook => hook.patchMachine(0, { fuel: itemRef('coal') }),
            'result target': hook => hook.patchMachine(0, { result_target: { type: 'chest', id: 1 } }),
        },
    },
    updateChest: {
        unmarked: { 'settings kept for another type': hook => hook.updateChest(0, { _chest_settings: { storage_size: 3 } }) },
        marked: {
            'buffer item': hook => hook.updateChest(0, { item_filter: cable }),
            size: hook => hook.updateChest(0, { storage_size: 16 }),
            'infinity items': hook => hook.updateChest(1, { item_filter: [{ item_name: cable, request_count: 5 }] }),
            'removal of other items': hook => hook.updateChest(1, { remove_unfiltered_items: false }),
            'slot filters': hook => hook.updateChest(2, { slot_filters: [{ slot: 1, blocked: true }] } as object),
        },
    },
    enableChestRemoval: { marked: { 'removal in a car': hook => hook.enableChestRemoval(2) } },
    switchChestType: { marked: {
        type: hook => hook.switchChestType(0, ChestType.INFINITY_CHEST),
        'type and back': hook => { hook.switchChestType(0, ChestType.INFINITY_CHEST); hook.switchChestType(0, ChestType.BUFFER_CHEST); },
    } },
    addMachine: { marked: { machine: hook => hook.addMachine() } },
    addInserter: { marked: { inserter: hook => hook.addInserter() } },
    addBelt: { marked: { belt: hook => hook.addBelt() } },
    addChest: { marked: { chest: hook => hook.addChest() } },
    addDrill: { marked: { drill: hook => hook.addDrill() } },
    duplicateEntity: { marked: {
        machine: hook => hook.duplicateEntity('machines', 0),
        inserter: hook => hook.duplicateEntity('inserters', 0),
        belt: hook => hook.duplicateEntity('belts', 0),
        chest: hook => hook.duplicateEntity('chests', 0),
        drill: hook => hook.duplicateEntity('drills', 0),
    } },
    removeEntity: { marked: {
        machine: hook => hook.removeEntity('machines', 1),
        inserter: hook => hook.removeEntity('inserters', 1),
        belt: hook => hook.removeEntity('belts', 1),
        chest: hook => hook.removeEntity('chests', 2),
        drill: hook => hook.removeEntity('drills', 1),
    } },
    applyInserterFix: {
        unmarked: { 'the item on an empty lane': fix({ type: 'fill_empty_lane', belt_id: 1, item_name: cable }) },
        marked: {
            'a connection to a belt': fix({ type: 'existing_connection', endpoint_type: 'belt', endpoint_id: 2, item_name: cable }),
            'a connection to a machine': fix({ type: 'machine_to_machine', source_machine_id: 1, item_name: cable }),
            'a belt': fix({ type: 'new_belt', item_name: cable }),
            'a chest': fix({ type: 'infinity_chest', item_name: cable }, 'missing_output_inserter'),
        },
    },
} satisfies Partial<Record<keyof FormHook, Cases>>;

const casesOf = (which: keyof Cases) => Object.entries(EDITS as Record<string, Cases>)
    .flatMap(([edit, cases]) => Object.entries(cases[which] ?? {}).map(([name, change]) => [edit, name, change] as const));

describe('the edits of a pasted build', () => {
    it.each(casesOf('unmarked'))('%s leaves it as pasted: %s', (_edit, _name, change) => {
        const hook = openForm(pasted());
        act(() => change(hook.current));
        expect(hook.current.config).not.toEqual(pasted());
        expect(hook.current.config.pasted_build).toEqual({ blueprint });
    });

    it.each(casesOf('marked'))('%s marks it as changed: %s', (_edit, _name, change) => {
        const hook = openForm(pasted());
        act(() => change(hook.current));
        expect(hook.current.config.pasted_build).toEqual({ blueprint, changed: true });
    });

    it('has a case for every edit of the form', () => {
        const form = openForm(pasted()).current;
        const not_edits = ['replaceConfig', 'importConfig', 'resetConfig', 'followResearch', 'captureBuildMutation', 'commitBuildReplacement', 'dismissLoadNotice'];
        const functions = Object.entries(form).filter(([, value]) => typeof value === 'function').map(([name]) => name);
        expect(functions.filter(name => !not_edits.includes(name)).sort()).toEqual(Object.keys(EDITS).sort());
    });

    it.each<[string, Change]>([
        ['machine', hook => hook.patchMachine(0, { added_later: 1 } as object)],
        ['inserter', hook => hook.updateInserter(0, { added_later: 1 } as object)],
        ['inserter override', hook => hook.updateInserter(0, { overrides: { added_later: 1 } as object })],
        ['belt', hook => hook.updateBelt(0, { added_later: 1 } as object)],
        ['belt lane', hook => hook.updateBelt(0, lanes({ added_later: 1 } as object))],
        ['chest', hook => hook.updateChest(0, { added_later: 1 } as object)],
        ['drill', hook => hook.updateDrill(0, { added_later: 1 } as object)],
        ['drill override', hook => hook.updateDrill(0, { overrides: { added_later: 1 } as object })],
    ])('is marked by a field that a %s gets later', (_row, change) => {
        const hook = openForm(pasted());
        act(() => change(hook.current));
        expect(hook.current.config.pasted_build).toEqual({ blueprint, changed: true });
    });

    it.each<[string, Change]>([
        ['the warning', hook => hook.enableChestRemoval(3)],
        ['the settings', hook => hook.updateChest(3, { remove_cargo: true })],
    ])('stays as pasted when the cargo is taken out of a rocket silo from %s', (_where, change) => {
        const form = pasted();
        const hook = openForm({ ...form, chests: [...form.chests, containerChest(4, ChestType.ROCKET_SILO, { entity_number: 44 })] });
        const before = formDataToConfig(hook.current.config);
        act(() => change(hook.current));
        const after = formDataToConfig(hook.current.config);
        expect(after).toEqual({ ...before, chests: before.chests!.map(chest => chest.id === 4 ? { ...chest, remove_cargo: true } : chest) });
        expect(after.pasted_build).toEqual({ blueprint });
    });

    it('keeps the mark when the value is set back and through later edits, until the form from before is put back', () => {
        const hook = openForm(pasted());
        const before = hook.current.config;
        act(() => hook.current.updateMachine(0, 'crafting_speed', 3));
        act(() => hook.current.updateMachine(0, 'crafting_speed', 1));
        act(() => hook.current.updateInserter(0, { filters: [cable] }));
        expect(hook.current.config.pasted_build).toEqual({ blueprint, changed: true });
        act(() => hook.current.replaceConfig(before));
        expect(hook.current.config.pasted_build).toEqual({ blueprint });
    });

    it('is not marked by an edit that writes the values the row has, in another order', () => {
        const hook = openForm(pasted());
        act(() => hook.current.updateInserter(1, { sink: { id: 1, type: 'chest' }, quality: undefined }));
        expect(hook.current.config.pasted_build).toEqual({ blueprint });
    });

    it('gives a build without a pasted blueprint none', () => {
        const by_hand = pasted();
        delete by_hand.pasted_build;
        const hook = openForm(by_hand);
        act(() => hook.current.addMachine());
        expect(hook.current.config).not.toHaveProperty('pasted_build');
    });
});

it('keeps each row with its own entity through moves and removals, and gives added and duplicated rows none', () => {
    const hook = openForm(pasted());
    const numbers = () => {
        const saved = formDataToConfig(hook.current.config);
        return [saved.machines, saved.inserters, saved.belts, saved.chests ?? [], saved.drills?.configs ?? []].map(rows => rows.map(row => row.entity_number));
    };
    act(() => hook.current.reorderEntity('machines', 0, 1));
    act(() => hook.current.reorderEntity('inserters', 1, 0));
    act(() => hook.current.reorderEntity('chests', 2, 0));
    act(() => hook.current.reorderEntity('drills', 0, 1));
    expect(numbers()).toEqual([[12, 11], [22, 21], [31, 32], [43, 41, 42], [52, 51]]);
    act(() => hook.current.removeEntity('machines', 0));
    act(() => hook.current.removeEntity('inserters', 0));
    act(() => hook.current.removeEntity('belts', 0));
    act(() => hook.current.removeEntity('chests', 1));
    act(() => hook.current.removeEntity('drills', 0));
    for (const kind of ['machines', 'inserters', 'belts', 'chests', 'drills'] as const) act(() => hook.current.duplicateEntity(kind, 0));
    act(() => hook.current.addMachine());
    act(() => hook.current.addInserter());
    act(() => hook.current.addBelt());
    act(() => hook.current.addChest());
    act(() => hook.current.addDrill());
    const none = undefined;
    expect(numbers()).toEqual([[11, none, none], [21, none, none], [32, none, none], [43, 42, none, none], [51, none, none]]);
});
