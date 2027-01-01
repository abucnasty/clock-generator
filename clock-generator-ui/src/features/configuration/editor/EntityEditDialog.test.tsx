// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import type { SerializableMachineFacts } from 'clock-generator/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '@/utils/configForm/formData';
import { bufferChest, build, drill, inserter, show } from '@/test/fixtures';
import { configurationActions, configured, type ConfigurationMocks } from '@/test/configured';
import type { ConfigurationState } from '../configurationTypes';
import { EntityEditDialog } from './EntityEditDialog';
import { draftLaneFactsOf } from '@/utils/laneFacts';
import type { BeltFormData, ConfigFormData } from '@/utils/configForm/formData';

// the facts of the machine as it was saved, while those of the draft are on their way
const facts = vi.hoisted(() => ({ error: null, updating: true, facts: {
    recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0, type: 'assembling-machine', output_item: { name: "stale-fact", quality: "normal" },
    output_per_craft: 1, output_rate_per_second: 1, output_block_size: 1, overload_multiplier: 1,
    ticks_per_craft: 60, ticks_per_bonus_craft: 60, insertion_duration_ticks: 1, inputs: [],
    outputs: [{ item_name: { name: "stale-fact", quality: "normal" }, amount_per_craft: 1, rate_per_second: 1, rate_ratio: { numerator: 1, denominator: 1 }, output_block_size: 1, stochastic: false }],
} as SerializableMachineFacts }));
vi.mock('@/hooks/useMachineFacts', () => ({ useMachineFacts: () => facts }));

type Props = Parameters<typeof EntityEditDialog>[0];
/** What changes between renders: the opener's props, the page's build and other values, and its changes */
interface Scene { props?: Partial<Props>; config?: Partial<ConfigFormData>; state?: Partial<ConfigurationState>; actions?: ConfigurationMocks }
let props: Props;
let config: ConfigFormData;
let state: Partial<ConfigurationState>;
let actions: ConfigurationMocks;
const apply = (next: Scene) => {
    props = { ...props, ...next.props };
    config = { ...config, ...next.config };
    state = { ...state, ...next.state };
    actions = next.actions ?? actions;
    return configured(<EntityEditDialog {...props} />, { config, state, actions });
};
function Render(scene: Scene = {}) {
    const view = show(apply(scene));
    const rerender = (next: Scene) => view.rerender(apply(next));
    // the parent closes the editor, and its fade-out ends with the exit callback
    const close = async () => {
        rerender({ props: { open: false } });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Machine 1', hidden: true })).toBeNull());
    };
    return { user: view.user, rerender, close, unmount: view.unmount };
}
const saveButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
const discardPrompt = () => screen.queryByRole('dialog', { name: /^Discard changes/, hidden: true });
async function dirtyMachineDraft(user: UserEvent) {
    const speed = screen.getByRole('spinbutton', { name: 'Crafting Speed' });
    await user.clear(speed);
    await user.type(speed, '2');
}
const frames = new Map<number, FrameRequestCallback>();
let next_frame = 0;
const flushFrames = () => {
    const pending = [...frames.values()];
    frames.clear();
    act(() => pending.forEach(callback => callback(0)));
};
const routes = [
    ['Edit Inserter 7', 'editOutputInserter', [7]],
    ['Fix output route', 'fixOutputRoute', [1, fixtureItem('missing-product')]],
] as const;

beforeEach(() => {
    frames.clear();
    next_frame = 0;
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
        frames.set(++next_frame, callback);
        return next_frame;
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn((frame: number) => { frames.delete(frame); }));
    const machine = { ...createDefaultConfig().machines[0], recipe: fixtureItem('iron-gear-wheel'), prototype: 'assembling-machine-1' };
    props = { open: true, onClose: vi.fn(), entity_type: 'machine', entity_id: 1 };
    config = build({ machines: [machine] });
    actions = configurationActions();
    state = {
        recipe_names: ['iron-gear-wheel'], getRecipeInfo: () => ({ ingredients: [], results: [fixtureItem('current-fallback')] }),
        output_transfers: [{ source: { type: 'machine', id: 1 }, physical_target: { type: 'chest', id: 1 }, mechanism: 'result-placement', status: 'known', results: [
            { item_name: { name: "iron-gear-wheel", quality: "normal" }, direct: 'accepted', inserters: [{ inserter_id: 7, target: { type: 'chest', id: 1 } }], coverage: 'covered' },
            { item_name: { name: "missing-product", quality: "normal" }, direct: 'rejected', inserters: [], coverage: 'missing' },
        ] }],
    };
});
afterEach(() => { vi.unstubAllGlobals(); });

it('offers Delete only for a current row, and tells the opener before the latest delete of its refreshed index', async () => {
    const onDelete = vi.fn();
    const initial = actions;
    const { user, rerender } = Render({ props: { onDelete } });
    const remove = () => screen.queryByRole('button', { name: 'Delete entity' });
    expect(remove()).not.toBeNull();
    const row = config.machines[0];
    rerender({ config: { machines: [] } });
    expect(remove()).toBeNull();
    rerender({ config: { machines: [{ ...row, id: 2, _uuid: 'other' }, row] }, actions: configurationActions() });
    await user.click(remove()!);
    expect(initial.undoable.removeMachine).not.toHaveBeenCalled();
    expect(actions.undoable.removeMachine).toHaveBeenCalledExactlyOnceWith(1);
    expect(onDelete.mock.invocationCallOrder[0]).toBeLessThan(actions.undoable.removeMachine.mock.invocationCallOrder[0]);
    expect(props.onClose).toHaveBeenCalledOnce();
});

function editInserter() {
    const { user, rerender } = Render({ props: { entity_type: 'inserter' }, config: { inserters: [inserter()], chests: [bufferChest()] } });
    const refresh = (fields: Partial<ReturnType<typeof inserter>>) => rerender({ config: { inserters: [inserter(1, fields)] } });
    const override = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Override hand size, Inserter 1' });
    const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>('radio', { name });
    const rules = () => user.click(screen.getByRole('tab', { name: /^Enabled override/ }));
    return { user, refresh, override, radio, rules };
}

it('retires matched edits and saves only the pending setting across refreshes', async () => {
    const { user, refresh, override, radio, rules } = editInserter();
    await user.click(override());
    expect(saveButton().disabled).toBe(false);
    await user.click(override());
    expect(saveButton().disabled).toBe(true);
    await user.click(override());
    refresh({ stack_size: 16 });
    refresh({});
    expect(override().checked).toBe(false);
    await user.click(override());
    refresh({ quality: 'rare', overrides: { enable_control: { mode: 'ALWAYS' } } });
    await rules();
    expect(radio(/^Always on/).checked).toBe(true);
    await user.click(saveButton());
    expect(actions.updateInserter.mock.calls).toStrictEqual([[0, { stack_size: 16 }]]);
});

it('saves both tabs together without copying a refreshed animation', async () => {
    const { user, refresh, override, rules, radio } = editInserter();
    await user.click(override());
    await rules();
    await user.click(radio(/^Always on/));
    refresh({ overrides: { animation: { pickup_duration_ticks: 8 } } });
    expect(actions.updateInserter).not.toHaveBeenCalled();
    await user.click(saveButton());
    expect(actions.updateInserter.mock.calls).toStrictEqual([[0, { stack_size: 16, overrides: { enable_control: { mode: 'ALWAYS' } } }]]);
});

it('keeps an unfinished Clocked rule through a refresh', async () => {
    const { user, refresh, radio, rules } = editInserter();
    await rules();
    await user.click(radio(/^Clocked/));
    refresh({ overrides: { enable_control: { mode: 'ALWAYS' } } });
    expect(radio(/^Clocked/).checked).toBe(true);
});

it('keeps raw Clocked text and focus until a refresh matches the text', async () => {
    const { user, refresh, rules } = editInserter();
    const clocked = (start: number) => refresh({ overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start, end: 10 }] } } });
    const startTick = () => screen.getByLabelText<HTMLInputElement>('Start tick, enable window 1');
    clocked(1);
    await rules();
    const input = startTick();
    await user.clear(input);
    await user.type(input, '00');
    clocked(0);
    expect.soft(saveButton().disabled).toBe(false);
    clocked(2);
    expect(startTick().value).toBe('00');
    expect(document.activeElement).toBe(input);
    await user.keyboard('{Backspace}');
    clocked(0);
    expect(saveButton().disabled).toBe(true);
    clocked(3);
    expect(startTick().value).toBe('3');
});

it('saves stack size without replacing captured Clocked metadata for a formatting-only edit', async () => {
    const { user, refresh, override, rules } = editInserter();
    refresh({ overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }], decider_build_order: 0 } } });
    await user.click(override());
    await rules();
    const input = screen.getByLabelText<HTMLInputElement>('Start tick, enable window 1');
    await user.type(input, '0');
    expect(input.value).toBe('00');
    await user.click(saveButton());
    expect(actions.updateInserter.mock.calls).toStrictEqual([[0, { stack_size: 16 }]]);
});

it('retires a matched rule and preserves an explicit return to Auto', async () => {
    const { user, refresh, radio, rules } = editInserter();
    await rules();
    await user.click(radio(/^Always on/));
    refresh({ overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }] } } });
    await user.click(radio(/^Automatic/));
    const auto = radio(/^Automatic/);
    expect(document.activeElement).toBe(auto);
    expect(auto.checked).toBe(true);
    expect(saveButton().disabled).toBe(false);
    await user.click(radio(/^Always on/));
    refresh({ overrides: { enable_control: { mode: 'ALWAYS' } } });
    expect(saveButton().disabled).toBe(true);
    refresh({});
    expect(radio(/^Automatic/).checked).toBe(true);
    expect(saveButton().disabled).toBe(true);
    refresh({ overrides: { enable_control: { mode: 'ALWAYS' } } });
    await user.click(radio(/^Automatic/));
    await user.click(saveButton());
    expect(actions.updateInserter.mock.calls).toStrictEqual([[0, { overrides: { enable_control: undefined } }]]);
});

it('discards pending edits when a replacement reuses the inserter number', async () => {
    const { user, refresh, override } = editInserter();
    await user.click(override());
    await user.keyboard('{Escape}');
    expect(discardPrompt()).not.toBeNull();
    refresh({ _uuid: 'replacement' });
    await waitFor(() => expect(discardPrompt()).toBeNull());
    expect(override().checked).toBe(false);
    expect(saveButton().disabled).toBe(true);
    expect(actions.updateInserter).not.toHaveBeenCalled();
});

it('clears the recipe without restoring an older crafting speed after a refresh', async () => {
    const { user, rerender } = Render();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Recipe' }));
    rerender({ config: { machines: [{ ...config.machines[0], crafting_speed: 3 }] } });
    expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Crafting Speed' }).value).toBe('3');
    await user.click(saveButton());
    expect(actions.patchMachine.mock.calls).toStrictEqual([[0, { recipe: null }]]);
});

it('saves a zero mining bonus without undoing a refreshed drill target', async () => {
    const row = drill(1, { speed_bonus: 0.5 });
    const { user, rerender } = Render({
        props: { entity_type: 'drill' },
        config: { drills: { configs: [row] }, machines: [config.machines[0], { ...config.machines[0], id: 2, _uuid: 'other-machine' }] },
    });
    const speed = screen.getByRole('spinbutton', { name: 'Mining speed bonus (%)' });
    await user.clear(speed);
    await user.type(speed, '0');
    await user.tab();
    rerender({ config: { drills: { configs: [{ ...row, target: { type: 'machine', id: 2, stop_margin: 20 } }] } } });
    expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Drop target, Drill 1' }).value).toContain('Machine 2');
    await user.click(saveButton());
    expect(actions.updateDrill.mock.calls).toStrictEqual([[0, { speed_bonus: 0 }]]);
});

it('clears unsaved changes when a drill returns to its original machine', async () => {
    const { user } = Render({
        props: { entity_type: 'drill' },
        config: {
            machines: [config.machines[0], { ...config.machines[0], id: 2, _uuid: 'other-machine' }],
            drills: { configs: [drill(1, { _uuid: 'drill', mined_item_name: fixtureItem('stone'), target: { type: 'machine', id: 1, stop_margin: 20 } })] },
        },
    });
    const save = saveButton();
    const picker = screen.getByRole('combobox', { name: 'Drop target, Drill 1' });
    expect(save.disabled).toBe(true);
    await user.click(picker);
    await user.click(screen.getByRole('option', { name: /^Machine 2/ }));
    expect(save.disabled).toBe(false);
    await user.click(picker);
    await user.click(screen.getByRole('option', { name: /^Machine 1/ }));
    expect(save.disabled).toBe(true);
});

describe('EntityEditDialog route actions', () => {
    it.each(routes)('runs a clean %s action after the exit commit completes', async (name, callback, args) => {
        const { user, close } = Render();
        await user.click(screen.getByRole('button', { name }));
        expect(props.onClose).toHaveBeenCalledOnce();
        expect(actions.editOutputInserter).not.toHaveBeenCalled();
        expect(actions.fixOutputRoute).not.toHaveBeenCalled();

        await close();
        expect(actions.editOutputInserter).not.toHaveBeenCalled();
        expect(actions.fixOutputRoute).not.toHaveBeenCalled();
        flushFrames();
        expect(actions[callback]).toHaveBeenCalledExactlyOnceWith(...args);
        expect(actions[callback === 'fixOutputRoute' ? 'editOutputInserter' : 'fixOutputRoute']).not.toHaveBeenCalled();
    });

    it.each(routes)('ignores %s after the parent has started closing the editor', async name => {
        const { user, rerender, close } = Render();
        await dirtyMachineDraft(user);
        // the field commits its draft as it loses the focus, before the parent closes the editor
        act(() => (document.activeElement as HTMLElement).blur());
        rerender({ props: { open: false } });
        // at once, inside the fade-out
        fireEvent.click(screen.getByRole('button', { name, hidden: true }));

        expect(discardPrompt()).toBeNull();
        expect(props.onClose).not.toHaveBeenCalled();
        expect(actions.editOutputInserter).not.toHaveBeenCalled();
        expect(actions.fixOutputRoute).not.toHaveBeenCalled();

        await close();
        expect(frames.size).toBe(0);
        flushFrames();
        expect(actions.editOutputInserter).not.toHaveBeenCalled();
        expect(actions.fixOutputRoute).not.toHaveBeenCalled();
    });

    it.each(['during exit', 'after release'])('a new action %s cancels the pending route', async when => {
        const { user, rerender, close } = Render();
        await user.click(screen.getByRole('button', { name: 'Edit Inserter 7' }));
        rerender({ props: { open: false } });
        if (when === 'after release') await close();
        fireEvent.pointerDown(document.body);
        if (when === 'during exit') await close();
        flushFrames();
        expect(actions.editOutputInserter).not.toHaveBeenCalled();
    });

    it.each(['reopen', 'unmount'])('cancels a route already scheduled by the exit callback on %s', async reason => {
        const { user, rerender, close, unmount } = Render();
        await user.click(screen.getByRole('button', { name: 'Fix output route' }));
        await close();
        expect(frames.size).toBe(1);
        if (reason === 'reopen') rerender({ props: { open: true } });
        else unmount();
        expect(frames.size).toBe(0);
        flushFrames();
        expect(actions.fixOutputRoute).not.toHaveBeenCalled();
    });

    it('waits for Discard before routing a dirty draft, and drops the action when Keep editing is chosen', async () => {
        const { user, close } = Render();
        await dirtyMachineDraft(user);
        await user.click(screen.getByRole('button', { name: 'Edit Inserter 7' }));
        const prompt = screen.getByRole('dialog', { name: /^Discard changes/ });
        expect(props.onClose).not.toHaveBeenCalled();
        expect(actions.editOutputInserter).not.toHaveBeenCalled();

        await user.click(within(prompt).getByRole('button', { name: 'Keep editing' }));
        await waitFor(() => expect(discardPrompt()).toBeNull());
        await user.click(screen.getByRole('button', { name: 'Close dialog' }));
        await user.click(within(screen.getByRole('dialog', { name: /^Discard changes/ })).getByRole('button', { name: 'Discard' }));
        expect(props.onClose).toHaveBeenCalledOnce();

        await close();
        flushFrames();
        expect(actions.editOutputInserter).not.toHaveBeenCalled();
    });

    it('routes a dirty draft once after Discard and the parent close transition', async () => {
        const { user, close } = Render();
        await dirtyMachineDraft(user);
        await user.click(screen.getByRole('button', { name: 'Fix output route' }));
        await user.click(within(screen.getByRole('dialog', { name: /^Discard changes/ })).getByRole('button', { name: 'Discard' }));
        expect(props.onClose).toHaveBeenCalledOnce();
        expect(actions.fixOutputRoute).not.toHaveBeenCalled();

        await close();
        expect(actions.fixOutputRoute).not.toHaveBeenCalled();
        flushFrames();
        expect(actions.fixOutputRoute).toHaveBeenCalledExactlyOnceWith(1, fixtureItem('missing-product'));
    });

    it('withholds stale machine facts while updating and shows the recipe fallback items', () => {
        Render({ state: { output_transfers: null } });
        expect(screen.getByRole('group', { name: 'current-fallback' })).toBeDefined();
        expect(screen.queryByRole('group', { name: 'stale-fact' })).toBeNull();
    });
});

describe('a belt edited from the diagram', () => {
    const belt: BeltFormData = { id: 1, _uuid: 'b1', type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: 'infinite' } }] };
    const roles = [{ belt_id: 1, lane: 1 as const, role: 'input' as const }, { belt_id: 1, lane: 2 as const, role: 'input' as const }];

    it('drops a refreshed export rate while keeping the other lane when switching to Normal', async () => {
        const row = { ...belt, strategy: 'export' as const };
        const { user, rerender } = Render({ props: { entity_type: 'belt' }, config: { belts: [row] } });
        await user.click(screen.getByRole('combobox', { name: /strategy/i }));
        await user.click(screen.getByRole('option', { name: /^Normal/ }));
        const second = { ...belt.lanes[1], supply_rate: 15 };
        rerender({ config: { belts: [{ ...row, lanes: [{ ...belt.lanes[0], consumption_per_second: 27 }, second] }] } });
        await user.click(saveButton());
        expect(actions.updateBelt.mock.calls).toStrictEqual([[0, { strategy: undefined, lanes: [belt.lanes[0], second] }]]);
    });

    it.each([['North', 0], ['Not set', undefined]] as const)('saves a flow direction of %s on its own', async (name, direction) => {
        const { user } = Render({ props: { entity_type: 'belt' }, config: { belts: [{ ...belt, flow_direction: 4 }] } });
        await user.click(screen.getByRole('combobox', { name: /^Flow direction/ }));
        await user.click(screen.getByRole('option', { name }));
        await user.click(saveButton());
        expect(actions.updateBelt.mock.calls).toStrictEqual([[0, { flow_direction: direction }]]);
    });

    it('shows the Lanes fields of the Belts section, with the engine\'s values in grey', () => {
        Render({
            props: { entity_type: 'belt', entity_id: 1 }, config: { belts: [belt], setpoint: { ...config.setpoint, copies: 9 } },
            state: { laneFactsOf: draft => draftLaneFactsOf(draft, [belt], roles, undefined) },
        });
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe('Dead end, not set');
        expect(within(dialog).getByRole('combobox', { name: 'Lane end, Belt 1, lane 2' }).textContent).toBe('Infinite');
        expect(within(dialog).getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' }).getAttribute('placeholder')).toBe('120');
        expect(within(dialog).getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe('Shared, not set');
        expect(within(dialog).getByRole('combobox', { name: 'Flow direction (the way items pass the copies), Belt 1' })).toBeDefined();
    });

    it.each(['reopen', 'switch'])('starts a fresh belt draft after a machine (%s)', async route => {
        const { close, rerender } = Render({ config: { belts: [belt] }, state: { laneFactsOf: draft => draftLaneFactsOf(draft, [belt], roles, undefined) } });
        if (route === 'reopen') await close();
        rerender({ props: { open: true, entity_type: 'belt', entity_id: 1 } });
        expect(screen.getByRole('dialog', { name: 'Belt 1' })).toBeDefined();
    });

    it('shows only what the draft states once its items differ from the belt\'s, as the roles are of the items', () => {
        const draft = { ...belt, lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, belt.lanes[1]!] as BeltFormData['lanes'] };
        const facts = draftLaneFactsOf(draft, [belt], roles, undefined)!;
        expect(facts.of(1, 1)).toMatchObject({ role: undefined, end: undefined });
        expect(draftLaneFactsOf(belt, [belt], roles, undefined)!.of(1, 1)).toMatchObject({ role: 'input', end: 'dead_end' });
    });
});

const storageSize = () => screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Storage Size' });

async function editStorageSize(value: string) {
    const editor = Render({ props: { entity_type: 'chest' }, config: { chests: [bufferChest()] } });
    await editor.user.clear(storageSize());
    await editor.user.type(storageSize(), value);
    return editor;
}

async function chooseChest(user: UserEvent, name: string) {
    await user.click(screen.getByRole('combobox', { name: 'Chest type' }));
    await user.click(screen.getByRole('option', { name }));
}

it('drops focused input text when another chest takes the same number', async () => {
    const { user, rerender } = await editStorageSize('12');
    rerender({ config: { chests: [bufferChest(1, { _uuid: 'new', storage_size: 27 })] } });
    await user.tab();
    expect(storageSize().value).toBe('27');
    expect(saveButton().disabled).toBe(true);
});

it.each(['Infinity chest', 'Cargo wagon'])('follows a storage refresh while editing another chest type (%s)', async name => {
    const { user, rerender } = Render({ props: { entity_type: 'chest' }, config: { chests: [bufferChest()] } });
    await chooseChest(user, name);
    rerender({ config: { chests: [bufferChest(1, { storage_size: 27 })] } });
    await chooseChest(user, 'Buffer chest');
    expect(storageSize().value).toBe('27');
    expect(saveButton().disabled).toBe(true);
});

it.each(['directly', 'after switching back'])('saves storage size without replacing a refreshed chest filter (%s)', async route => {
    const { user, rerender } = await editStorageSize('12');
    await user.tab();
    if (route === 'after switching back') {
        await chooseChest(user, 'Infinity chest');
        await chooseChest(user, 'Buffer chest');
    }
    rerender({ config: { chests: [bufferChest(1, { item_filter: fixtureItem('iron-plate') })] } });
    expect(screen.getByRole('button', { name: 'Filter 1: iron-plate' })).toBeDefined();
    await user.click(saveButton());
    expect(actions.undoable.switchChestType).not.toHaveBeenCalled();
    expect(actions.updateChest.mock.calls).toStrictEqual([[0, { storage_size: 12 }]]);
});

it('remembers a pending storage size when saving a switch to an infinity chest', async () => {
    const { user } = await editStorageSize('12');
    await chooseChest(user, 'Infinity chest');
    await user.click(saveButton());
    expect(actions.undoable.switchChestType).toHaveBeenCalledExactlyOnceWith(0, 'infinity-chest');
    expect(actions.updateChest).toHaveBeenCalledExactlyOnceWith(0, { _chest_settings: expect.objectContaining({ storage_size: 12 }) });
});

it.each([false, true])('switches to an infinity chest and patches only explicit settings (enable removal: %s)', async enable => {
    const { user } = Render({ props: { entity_type: 'chest' }, config: { chests: [bufferChest(1, { item_filter: fixtureItem('iron-plate') })] } });
    await chooseChest(user, 'Infinity chest');
    if (enable) await user.click(screen.getByRole('checkbox', { name: 'Also remove unfiltered items' }));
    await user.click(saveButton());
    expect(actions.undoable.switchChestType).toHaveBeenCalledExactlyOnceWith(0, 'infinity-chest');
    expect(actions.updateChest.mock.calls).toStrictEqual(enable ? [[0, { remove_unfiltered_items: true }]] : []);
});

describe('EntityEditDialog of an infinity chest that a belt pickup fills', () => {
    it('offers no Enable removal once removal is turned off', async () => {
        const belt: BeltFormData = { id: 1, _uuid: 'belt-1', type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }] };
        const { user } = Render({
            props: { entity_type: 'chest', entity_id: 1 },
            config: {
                belts: [belt],
                chests: [{ id: 1, _uuid: 'chest-1', type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
                inserters: [
                    { id: 1, _uuid: 'inserter-1', stack_size: 16, source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 1 } },
                    { id: 2, _uuid: 'inserter-2', stack_size: 16, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } },
                ],
            } as Partial<ConfigFormData>,
        });
        await user.click(screen.getByRole('checkbox', { name: 'Also remove unfiltered items' }));
        expect((screen.getByRole('checkbox', { name: 'Also remove unfiltered items' }) as HTMLInputElement).checked).toBe(false);
        expect(screen.queryByRole('button', { name: /Enable Remove unfiltered items/ })).toBeNull();
        expect(screen.queryByRole('group', { name: /needs output removal enabled/ })).toBeNull();
    });
});

it('opens the machine Recipe picker with the shared quality control', async () => {
    const { user } = Render();
    await user.click(screen.getByRole('button', { name: 'Recipe' }));
    const picker = within(screen.getByRole('dialog', { name: 'Choose a recipe for Recipe' }));
    expect(picker.getByRole('radiogroup', { name: 'Quality' })).toBeDefined();
    await user.click(picker.getByRole('radio', { name: 'Uncommon' }));
    expect(picker.getByText('Uncommon iron-gear-wheel')).toBeDefined();
});
