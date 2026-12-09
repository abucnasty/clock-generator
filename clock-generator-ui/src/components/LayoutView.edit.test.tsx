// @vitest-environment happy-dom
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SerializableMachineFacts } from 'clock-generator/browser';
import { belt, bufferChest, build, drill, inserter, machine, show } from '../test/fixtures';
import { installOf } from '../test/utilityWiring';
import type { EntityDialogProps } from '../hooks/useEntityEditDialog';
import { LayoutView } from './LayoutView';

// the machine's facts come from the worker; the dialog's fields only need them to be there
const facts = vi.hoisted(() => ({ error: null, updating: false, facts: {
    recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0, type: 'assembling-machine', output_item: 'iron-gear-wheel',
    output_per_craft: 1, output_rate_per_second: 1, output_block_size: 1, overload_multiplier: 1,
    ticks_per_craft: 60, ticks_per_bonus_craft: 60, insertion_duration_ticks: 1, inputs: [],
    outputs: [{ item_name: 'iron-gear-wheel', amount_per_craft: 1, rate_per_second: 1, rate_ratio: { numerator: 1, denominator: 1 }, output_block_size: 1, stochastic: false }],
} as SerializableMachineFacts }));
vi.mock('../hooks/useMachineFacts', () => ({ useMachineFacts: () => facts }));

/**
 * The least build that draws one of each kind: belt 1 at (0.5, 0.5), inserter 1 from it into machine 1, inserter 2 from
 * machine 1 into chest 1, and drill 1 mining into machine 1
 */
const form = build({
    machines: [machine(1, { prototype: 'assembling-machine-3', position: { x: 3.5, y: 0.5 } })],
    inserters: [
        inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, position: { x: 1.5, y: 0.5 }, direction: 12 }),
        inserter(2, { source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, position: { x: 5.5, y: 0.5 }, direction: 12 }),
    ],
    belts: [belt(1)],
    chests: [bufferChest(1, { position: { x: 6.5, y: 0.5 } })],
    drills: { configs: [drill(1, { position: { x: 3.5, y: 4.5 } })] },
});

/** What the page gives the Diagram's dialog, each change a mock to check */
const dialogProps = (): EntityDialogProps => ({
    machines: form.machines, inserters: form.inserters, belts: form.belts, chests: form.chests, drills: form.drills!.configs,
    recipeNames: ['iron-gear-wheel'], itemNames: ['iron-plate'], getRecipeInfo: () => ({ ingredients: [], results: ['iron-gear-wheel'] }),
    onPatchMachine: vi.fn(), onUpdateInserter: vi.fn(), onUpdateBelt: vi.fn(), onUpdateChest: vi.fn(), onSwitchChestType: vi.fn(), onUpdateDrill: vi.fn(),
    onDeleteMachine: vi.fn(), onDeleteInserter: vi.fn(), onDeleteBelt: vi.fn(), onDeleteChest: vi.fn(), onDeleteDrill: vi.fn(),
});

function draw(props: Partial<Parameters<typeof LayoutView>[0]> = {}) {
    const onSelectionChange = vi.fn();
    const edit = dialogProps();
    const view = show(<LayoutView machines={form.machines} inserters={form.inserters} belts={form.belts} chests={form.chests} drills={form.drills!.configs}
        orbits={null} selection={null} onSelectionChange={onSelectionChange} edit={edit} {...props} />);
    // hidden: an open dialog hides the page behind it from the accessibility tree
    const entity = (name: string) => within(view.container).getByRole('button', { name, hidden: true });
    return { ...view, onSelectionChange, edit, entity };
}
const dialog = (name: string) => screen.queryByRole('dialog', { name });

describe('choosing an entity in the Layout view opens the Diagram\'s edit dialog', () => {
    it('opens the dialog of a machine on a click, and selects it as the Diagram does', async () => {
        const { user, entity, onSelectionChange } = draw();
        expect(dialog('Machine 1')).toBeNull();
        await user.click(entity('Machine 1'));
        expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ kind: 'machine', id: 1 });
        expect(dialog('Machine 1')).not.toBeNull();
    });

    it('opens the dialog of an inserter with Enter, the Diagram\'s key', async () => {
        const { user, entity, onSelectionChange } = draw();
        entity('Inserter 2').focus();
        await user.keyboard('{Enter}');
        expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ kind: 'inserter', id: 2 });
        expect(dialog('Inserter 2')).not.toBeNull();
    });

    it.each([['Belt 1', 'belt'], ['Chest 1', 'chest'], ['Drill 1', 'drill']])('opens the dialog of %s, as the Diagram does for a %s', async (name, kind) => {
        const { user, entity, onSelectionChange } = draw();
        await user.click(entity(name));
        expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ kind, id: 1 });
        expect(dialog(name)).not.toBeNull();
    });

    it('saves an edit to the build through the page\'s change, as from the Diagram, and closes', async () => {
        const { user, entity, edit } = draw();
        await user.click(entity('Machine 1'));
        const speed = within(dialog('Machine 1')!).getByRole('textbox', { name: 'Crafting Speed' });
        await user.clear(speed);
        await user.type(speed, '2');
        await user.click(within(dialog('Machine 1')!).getByRole('button', { name: 'Save' }));
        expect(edit.onPatchMachine).toHaveBeenCalledExactlyOnceWith(0, expect.objectContaining({ crafting_speed: 2 }));
        await vi.waitFor(() => expect(dialog('Machine 1')).toBeNull());
    });

    it('clears the selection before a delete, as the Diagram does, so the next entity of the kind is not named', async () => {
        const { user, entity, edit, onSelectionChange } = draw();
        await user.click(entity('Inserter 1'));
        onSelectionChange.mockClear();
        await user.click(within(dialog('Inserter 1')!).getByRole('button', { name: 'Delete entity' }));
        expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(null);
        expect(edit.onDeleteInserter).toHaveBeenCalledExactlyOnceWith(0);
        expect(onSelectionChange.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(edit.onDeleteInserter!).mock.invocationCallOrder[0]);
    });

    it('only selects from a combinator\'s line in the legend: the Diagram has no combinator to open', async () => {
        const { user, container, onSelectionChange } = draw({ install: installOf([[1, 2]]) });
        await user.click(container.querySelector<HTMLElement>('[data-layout-combinator]')!);
        expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ kind: 'inserter', id: 1 });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens nothing after a drag that panned and ended on an entity', () => {
        const { container, entity, onSelectionChange } = draw();
        const svg = container.querySelector('svg[aria-label="The layout of the build"]')!;
        fireEvent.pointerDown(svg, { clientX: 100, clientY: 100, pointerId: 1, button: 0 });
        fireEvent.pointerMove(svg, { clientX: 160, clientY: 140, pointerId: 1 });
        fireEvent.pointerUp(svg, { clientX: 160, clientY: 140, pointerId: 1 });
        fireEvent.click(entity('Machine 1'));
        expect(onSelectionChange).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('says how to open it, in the Diagram\'s words: after the selected entity, in the help and on each entity', () => {
        const { container, entity } = draw({ selection: { kind: 'machine', id: 1 } });
        expect(container.textContent).toContain('Selected: Machine 1. Open it to edit.');
        expect(container.querySelector('[data-layout-legend]')!.textContent).toContain('Click an entity, or press Enter on it, to edit it.');
        for (const name of ['Machine 1', 'Inserter 1', 'Belt 1', 'Chest 1', 'Drill 1']) expect(entity(name).getAttribute('aria-description'), name).toBe('Press Enter to edit it.');
    });
});

describe('the Layout view without the dialog (the paste\'s picture)', () => {
    it('selects only, and says nothing of editing', async () => {
        const { user, container, entity, onSelectionChange } = draw({ edit: undefined, selection: { kind: 'machine', id: 1 } });
        await user.click(entity('Machine 1'));
        expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({ kind: 'machine', id: 1 });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(container.textContent).toContain('Selected: Machine 1.');
        expect(container.textContent).not.toContain('Open it to edit');
        expect(container.textContent).not.toContain('to edit it');
        expect(entity('Machine 1').hasAttribute('aria-description')).toBe(false);
    });
});
