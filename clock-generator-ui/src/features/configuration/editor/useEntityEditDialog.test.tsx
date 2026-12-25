// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { build, machine, show } from '@/test/fixtures';
import { configured } from '@/test/configured';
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
