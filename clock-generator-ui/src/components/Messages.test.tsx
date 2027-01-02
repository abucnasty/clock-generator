// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '../utils/configForm/formData';
import { useUndo } from '../hooks/useUndo';
import { useNotify } from '../hooks/useMessages';
import { MessageHost, MessageProvider, MessageSlot } from './Messages';

afterEach(() => {
    vi.useRealTimers();
});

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

it('pauses a timed warning on window blur across slot changes and resumes it on window focus', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    function Harness() {
        const notify = useNotify();
        const [overlay, setOverlay] = useState(false);
        return (
            <>
                <MessageHost />
                <div data-header-slot=""><MessageSlot active /></div>
                <div data-overlay-slot=""><MessageSlot active={overlay} in_bar overlay /></div>
                <button onClick={() => notify({ text: 'Storage is full.', severity: 'warning' })}>Warn</button>
                <button onClick={() => setOverlay(true)}>Open overlay</button>
            </>
        );
    }
    render(<MessageProvider><Harness /></MessageProvider>);

    fireEvent.click(screen.getByRole('button', { name: 'Warn' }));
    expect(document.querySelector('[data-header-slot] [data-message]')?.textContent).toContain('Storage is full.');

    // Blur window after 1 s: warning must not expire while window is unfocused, even after moving to overlay slot
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => { window.dispatchEvent(new Event('blur')); });
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(document.querySelector('[data-header-slot] [data-message]')?.textContent).toContain('Storage is full.');

    fireEvent.click(screen.getByRole('button', { name: 'Open overlay' }));
    expect(document.querySelector('[data-header-slot] [data-message]')).toBeNull();
    expect(document.querySelector('[data-overlay-slot] [data-message]')?.textContent).toContain('Storage is full.');
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(document.querySelector('[data-overlay-slot] [data-message]')?.textContent).toContain('Storage is full.');

    // Return focus to window: full 10 s warning duration runs from resume
    act(() => { window.dispatchEvent(new Event('focus')); });
    act(() => { vi.advanceTimersByTime(9999); });
    expect(document.querySelector('[data-overlay-slot] [data-message]')?.textContent).toContain('Storage is full.');
    act(() => { vi.advanceTimersByTime(1); });
    expect(document.querySelector('[data-message]')).toBeNull();
});
