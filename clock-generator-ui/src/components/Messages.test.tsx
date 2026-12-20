// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { createDefaultConfig } from '../utils/configForm/formData';
import { useUndo } from '../hooks/useUndo';
import { useNotify } from '../hooks/useMessages';
import { MessageHost, MessageProvider, MessageSlot } from './Messages';

function Page({ replace = false }: { replace?: boolean }) {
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
    </>;
}

it('does not keep a keyboard Undo behind a replacement message in the same update', async () => {
    const user = userEvent.setup();
    render(<MessageProvider><Page replace /></MessageProvider>);
    await user.click(screen.getByRole('button', { name: 'Change copies' }));
    expect(document.querySelector('[data-message]')?.textContent).toContain('Newer warning');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    await user.keyboard('{Control>}z{/Control}');
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 2');
});

it('accepts both a click and a shortcut while Undo is shown', async () => {
    const user = userEvent.setup();
    render(<MessageProvider><Page /></MessageProvider>);
    await user.click(screen.getByRole('button', { name: 'Change copies' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 1');
    await user.click(screen.getByRole('button', { name: 'Change copies' }));
    await user.keyboard('{Control>}z{/Control}');
    expect(screen.getByText(/^Copies /).textContent).toBe('Copies 1');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});
