// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useState } from 'react';
import { belt, bufferChest, build, drill, inserter, machine, show } from '@/test/fixtures';
import { configurationActions, configured } from '@/test/configured';
import type { SelectorEntityType } from '@/utils/entitySelector';
import { useEntityEditDialog } from './useEntityEditDialog';

const onSelectionChange = vi.fn();
/** Each `open` that the views were given, one per render */
const opens: unknown[] = [];

function View() {
    const editing = useEntityEditDialog(onSelectionChange);
    opens.push(editing.open);
    return <>
        <button onClick={() => editing.open('machine', 1)}>One</button>
        <button onClick={() => editing.open('machine', 9)}>Nine</button>
        {editing.dialog}
    </>;
}
const open = (config = build({ machines: [machine()] })) => show(configured(<View />, { config }));

it('opens on "Entity not found." for an entity that the build does not have, which the page does not select', async () => {
    const { user } = open();
    await user.click(screen.getByText('Nine'));
    expect(onSelectionChange).toHaveBeenLastCalledWith({ kind: 'machine', id: 9 });
    expect(screen.getByRole('dialog').textContent.trim()).toBe('Entity not found.');
});

it('gives a memoised picture the same function while its dialog opens, closes and deletes', async () => {
    opens.length = 0;
    const { user } = open();
    await user.click(screen.getByText('One'));
    await user.click(screen.getByRole('button', { name: 'Close dialog' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByText('One'));
    await user.click(screen.getByRole('button', { name: 'Delete entity' }));
    expect(opens.length).toBeGreaterThan(4);
    expect(new Set(opens).size).toBe(1);
});

/** A page whose Delete takes the row out of the build and gives its number to the next one, as the page's own does */
function DeletingPage({ kind }: { kind: SelectorEntityType }) {
    const [config, setConfig] = useState(() => build({
        machines: [machine(1), machine(2)], belts: [belt(1), belt(2)], chests: [bufferChest(1), bufferChest(2)], inserters: [inserter(1), inserter(2)],
        drills: { configs: [drill(1), drill(2)] },
    }));
    const without = <T extends { id: number }>(rows: T[]) => rows.slice(1).map(row => ({ ...row, id: row.id - 1 }));
    const actions = configurationActions();
    return configured(<Opener kind={kind} />, { config, actions: { ...actions, undoable: {
        ...actions.undoable,
        removeMachine: () => setConfig(form => ({ ...form, machines: without(form.machines) })),
        removeBelt: () => setConfig(form => ({ ...form, belts: without(form.belts) })),
        removeChest: () => setConfig(form => ({ ...form, chests: without(form.chests) })),
        removeInserter: () => setConfig(form => ({ ...form, inserters: without(form.inserters) })),
        removeDrill: () => setConfig(form => ({ ...form, drills: { ...form.drills!, configs: without(form.drills!.configs) } })),
    } } });
}
function Opener({ kind }: { kind: SelectorEntityType }) {
    const editing = useEntityEditDialog(onSelectionChange);
    return <><button onClick={() => editing.open(kind, 1)}>Open</button>{editing.dialog}</>;
}

it.each(['machine', 'belt', 'chest', 'inserter', 'drill'] as const)('keeps the title and the content of a deleted %s until its dialog is gone', async kind => {
    show(<DeletingPage kind={kind} />);
    fireEvent.click(screen.getByText('Open'));
    const dialog = () => screen.queryByRole('dialog', { hidden: true });
    const before = dialog()!.textContent;
    expect(before).not.toContain('Entity not found.');
    fireEvent.click(screen.getByRole('button', { name: 'Delete entity' }));
    expect(dialog()!.textContent).toBe(before);
    await waitFor(() => expect(dialog()).toBeNull());
});
