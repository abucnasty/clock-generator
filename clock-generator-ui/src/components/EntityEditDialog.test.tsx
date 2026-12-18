// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { SerializableMachineFacts } from 'clock-generator/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '../utils/configForm/formData';
import { EntityEditDialog } from './EntityEditDialog';
import { draftLaneFactsOf } from '../utils/laneFacts';
import type { BeltFormData } from '../utils/configForm/formData';

// the facts of the machine as it was saved, while those of the draft are on their way
const facts = vi.hoisted(() => ({ error: null, updating: true, facts: {
    recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0, type: 'assembling-machine', output_item: { name: "stale-fact", quality: "normal" },
    output_per_craft: 1, output_rate_per_second: 1, output_block_size: 1, overload_multiplier: 1,
    ticks_per_craft: 60, ticks_per_bonus_craft: 60, insertion_duration_ticks: 1, inputs: [],
    outputs: [{ item_name: { name: "stale-fact", quality: "normal" }, amount_per_craft: 1, rate_per_second: 1, rate_ratio: { numerator: 1, denominator: 1 }, output_block_size: 1, stochastic: false }],
} as SerializableMachineFacts }));
vi.mock('../hooks/useMachineFacts', () => ({ useMachineFacts: () => facts }));

type Props = Parameters<typeof EntityEditDialog>[0];
let props: Props;
function Render(overrides: Partial<Props> = {}) {
    props = { ...props, ...overrides };
    const view = render(<EntityEditDialog {...props} />);
    const rerender = (next: Partial<Props>) => { props = { ...props, ...next }; view.rerender(<EntityEditDialog {...props} />); };
    // the parent closes the editor, and its fade-out ends with the exit callback
    const close = async () => {
        rerender({ open: false });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Machine 1', hidden: true })).toBeNull());
    };
    return { user: userEvent.setup(), rerender, close, unmount: view.unmount };
}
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
    pending.forEach(callback => callback(0));
};
const actions = [
    ['Edit Inserter 7', 'onEditInserter', [7]],
    ['Fix output route', 'onFixOutput', [1, fixtureItem('missing-product')]],
] as const;

beforeEach(() => {
    frames.clear();
    next_frame = 0;
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
        frames.set(++next_frame, callback);
        return next_frame;
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn((frame: number) => { frames.delete(frame); }));
    const config = createDefaultConfig();
    const machine = { ...config.machines[0], recipe: fixtureItem('iron-gear-wheel'), prototype: 'assembling-machine-1' };
    props = {
        open: true, onClose: vi.fn(), entity_type: 'machine', entity_id: 1, machines: [machine], inserters: [], belts: [], chests: [],
        recipe_names: ['iron-gear-wheel'], item_names: [], mined_item_names: [], getRecipeInfo: () => ({ ingredients: [], results: [fixtureItem('current-fallback')] }),
        onPatchMachine: vi.fn(), onUpdateInserter: vi.fn(), onUpdateBelt: vi.fn(), onUpdateChest: vi.fn(), onSwitchChestType: vi.fn(),
        output_transfers: [{ source: { type: 'machine', id: 1 }, physical_target: { type: 'chest', id: 1 }, mechanism: 'result-placement', status: 'known', results: [
            { item_name: { name: "iron-gear-wheel", quality: "normal" }, direct: 'accepted', inserters: [{ inserter_id: 7, target: { type: 'chest', id: 1 } }], coverage: 'covered' },
            { item_name: { name: "missing-product", quality: "normal" }, direct: 'rejected', inserters: [], coverage: 'missing' },
        ] }],
        onFixOutput: vi.fn(), onEditInserter: vi.fn(),
    } as Props;
});
afterEach(() => { vi.unstubAllGlobals(); });

it('clears unsaved changes when a drill returns to its original machine', async () => {
    const { user } = Render({
        entity_type: 'drill',
        onUpdateDrill: vi.fn(),
        machines: [props.machines[0], { ...props.machines[0], id: 2, _uuid: 'other-machine' }],
        drills: [{
            id: 1, _uuid: 'drill', type: 'electric-mining-drill', mined_item_name: { name: "stone", quality: "normal" }, speed_bonus: 0, productivity: 0,
            target: { type: 'machine', id: 1, stop_margin: 20 },
        }],
    });
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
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
    it.each(actions)('runs a clean %s action after the exit commit completes', async (name, callback, args) => {
        const { user, close } = Render();
        await user.click(screen.getByRole('button', { name }));
        expect(props.onClose).toHaveBeenCalledOnce();
        expect(props.onEditInserter).not.toHaveBeenCalled();
        expect(props.onFixOutput).not.toHaveBeenCalled();

        await close();
        expect(props.onEditInserter).not.toHaveBeenCalled();
        expect(props.onFixOutput).not.toHaveBeenCalled();
        flushFrames();
        expect(props[callback]).toHaveBeenCalledExactlyOnceWith(...args);
        expect(props[callback === 'onFixOutput' ? 'onEditInserter' : 'onFixOutput']).not.toHaveBeenCalled();
    });

    it.each(actions)('ignores %s after the parent has started closing the editor', async name => {
        const { user, rerender, close } = Render();
        await dirtyMachineDraft(user);
        // the field commits its draft as it loses the focus, before the parent closes the editor
        act(() => (document.activeElement as HTMLElement).blur());
        rerender({ open: false });
        // at once, inside the fade-out
        fireEvent.click(screen.getByRole('button', { name, hidden: true }));

        expect(discardPrompt()).toBeNull();
        expect(props.onClose).not.toHaveBeenCalled();
        expect(props.onEditInserter).not.toHaveBeenCalled();
        expect(props.onFixOutput).not.toHaveBeenCalled();

        await close();
        expect(frames.size).toBe(0);
        flushFrames();
        expect(props.onEditInserter).not.toHaveBeenCalled();
        expect(props.onFixOutput).not.toHaveBeenCalled();
    });

    it.each(['reopen', 'unmount'])('cancels a route already scheduled by the exit callback on %s', async reason => {
        const { user, rerender, close, unmount } = Render();
        await user.click(screen.getByRole('button', { name: 'Fix output route' }));
        await close();
        expect(frames.size).toBe(1);
        if (reason === 'reopen') rerender({ open: true });
        else unmount();
        expect(frames.size).toBe(0);
        flushFrames();
        expect(props.onFixOutput).not.toHaveBeenCalled();
    });

    it('waits for Discard before routing a dirty draft, and drops the action when Keep editing is chosen', async () => {
        const { user, close } = Render();
        await dirtyMachineDraft(user);
        await user.click(screen.getByRole('button', { name: 'Edit Inserter 7' }));
        const prompt = screen.getByRole('dialog', { name: /^Discard changes/ });
        expect(props.onClose).not.toHaveBeenCalled();
        expect(props.onEditInserter).not.toHaveBeenCalled();

        await user.click(within(prompt).getByRole('button', { name: 'Keep editing' }));
        await waitFor(() => expect(discardPrompt()).toBeNull());
        await user.click(screen.getByRole('button', { name: 'Close dialog' }));
        await user.click(within(screen.getByRole('dialog', { name: /^Discard changes/ })).getByRole('button', { name: 'Discard' }));
        expect(props.onClose).toHaveBeenCalledOnce();

        await close();
        flushFrames();
        expect(props.onEditInserter).not.toHaveBeenCalled();
    });

    it('routes a dirty draft once after Discard and the parent close transition', async () => {
        const { user, close } = Render();
        await dirtyMachineDraft(user);
        await user.click(screen.getByRole('button', { name: 'Fix output route' }));
        await user.click(within(screen.getByRole('dialog', { name: /^Discard changes/ })).getByRole('button', { name: 'Discard' }));
        expect(props.onClose).toHaveBeenCalledOnce();
        expect(props.onFixOutput).not.toHaveBeenCalled();

        await close();
        expect(props.onFixOutput).not.toHaveBeenCalled();
        flushFrames();
        expect(props.onFixOutput).toHaveBeenCalledExactlyOnceWith(1, fixtureItem('missing-product'));
    });

    it('withholds stale machine facts while updating and shows the recipe fallback items', () => {
        Render({ output_transfers: null });
        expect(screen.getByRole('group', { name: 'current-fallback' })).toBeDefined();
        expect(screen.queryByRole('group', { name: 'stale-fact' })).toBeNull();
    });
});

describe('a belt edited from the diagram', () => {
    const belt: BeltFormData = { id: 1, _uuid: 'b1', type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: 'infinite' } }] };
    const roles = [{ belt_id: 1, lane: 1 as const, role: 'input' as const }, { belt_id: 1, lane: 2 as const, role: 'input' as const }];

    it('shows the Lanes fields of the Belts section, with the engine\'s values in grey', () => {
        Render({ entity_type: 'belt', entity_id: 1, belts: [belt], copies: 9, laneFactsOf: draft => draftLaneFactsOf(draft, [belt], roles, undefined) });
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' }).textContent).toBe('Dead end, not stated');
        expect(within(dialog).getByRole('combobox', { name: 'Lane end, Belt 1, lane 2' }).textContent).toBe('Infinite');
        expect(within(dialog).getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' }).getAttribute('placeholder')).toBe('120');
        expect(within(dialog).getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' }).textContent).toBe('Shared, not stated');
        expect(within(dialog).getByRole('combobox', { name: 'Flow direction (the way items pass the copies), Belt 1' })).toBeDefined();
    });

    it('opens on the belt after the dialog showed a machine, never reading the machine\'s draft as the belt', async () => {
        const { close, rerender } = Render({ belts: [belt], laneFactsOf: draft => draftLaneFactsOf(draft, [belt], roles, undefined) });
        await close();
        rerender({ open: true, entity_type: 'belt', entity_id: 1 });
        expect(screen.getByRole('dialog', { name: 'Belt 1' })).toBeDefined();
    });

    it('shows only what the draft states once its items differ from the belt\'s, as the roles are of the items', () => {
        const draft = { ...belt, lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, belt.lanes[1]!] as BeltFormData['lanes'] };
        const facts = draftLaneFactsOf(draft, [belt], roles, undefined)!;
        expect(facts.of(1, 1)).toMatchObject({ role: undefined, end: undefined });
        expect(draftLaneFactsOf(belt, [belt], roles, undefined)!.of(1, 1)).toMatchObject({ role: 'input', end: 'dead_end' });
    });
});

describe('EntityEditDialog of an infinity chest that a belt pickup fills', () => {
    it('offers no Enable removal once removal is turned off', async () => {
        const belt: BeltFormData = { id: 1, _uuid: 'belt-1', type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }] };
        const { user } = Render({
            entity_type: 'chest', entity_id: 1, belts: [belt],
            chests: [{ id: 1, _uuid: 'chest-1', type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
            inserters: [
                { id: 1, _uuid: 'inserter-1', stack_size: 16, source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 1 } },
                { id: 2, _uuid: 'inserter-2', stack_size: 16, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } },
            ],
        } as Partial<Props>);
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
