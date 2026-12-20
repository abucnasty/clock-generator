// @vitest-environment happy-dom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { createDefaultConfig } from '../utils/configForm/formData';
import { useUndo } from '../hooks/useUndo';
import { useNotify } from '../hooks/useMessages';
import { MessageHost, MessageProvider, MessageSlot } from './Messages';

function Page({ replace }: { replace: boolean }) {
    const [config, setConfig] = useState(createDefaultConfig);
    const { offerUndo } = useUndo(config, setConfig, true);
    const notify = useNotify();
    return <>
        <MessageHost />
        <MessageSlot active />
        <button onClick={() => {
            offerUndo('Changed copies.');
            setConfig({ ...config, setpoint: { ...config.setpoint, copies: 2 } });
            if (replace) notify({ text: 'Newer warning', severity: 'warning' });
        }}>Change copies</button>
        <span>Copies {config.setpoint.copies}</span>
        <button>Other control</button>
    </>;
}

async function changeCopies({ replace = false } = {}) {
    const user = userEvent.setup();
    render(<MessageProvider><Page replace={replace} /></MessageProvider>);
    const trigger = screen.getByRole('button', { name: 'Change copies' });
    await user.click(trigger);
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 2');
    return { user, trigger };
}

it('does not keep a keyboard Undo behind a replacement message in the same update', async () => {
    const { user } = await changeCopies({ replace: true });
    expect(document.querySelector('[data-message]')?.textContent).toContain('Newer warning');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    await user.keyboard('{Control>}z{/Control}');
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 2');
});

it('accepts both a click and a shortcut while Undo is shown', async () => {
    const { user, trigger } = await changeCopies();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 1');
    await user.click(trigger);
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 2');
    await user.keyboard('{Control>}z{/Control}');
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 1');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

it('returns focus when the shortcut removes a focused Undo button', async () => {
    const { user, trigger } = await changeCopies();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(document.activeElement === screen.getByRole('button', { name: 'Undo' })).toBe(true);
    await user.keyboard('{Control>}z{/Control}');
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 1');
    await waitFor(() => expect(document.activeElement === trigger).toBe(true));
});

it('leaves focus on another control when the shortcut is pressed there', async () => {
    const { user } = await changeCopies();
    const other = screen.getByRole('button', { name: 'Other control' });
    await user.click(other);
    await user.keyboard('{Control>}z{/Control}');
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 1');
    expect(document.activeElement === other).toBe(true);
});
