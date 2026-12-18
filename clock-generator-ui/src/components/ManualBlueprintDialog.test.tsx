// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SETPOINT_HEADING_ID } from '../utils/introCard';
import { ManualBlueprintDialog } from './ManualBlueprintDialog';

let trigger: HTMLElement, toggle: HTMLElement, heading: HTMLElement;
/** Opens the dialog from what has focus, spoils what it hands focus back to, closes it and lets its recovery run */
async function close(spoil: () => void = () => {}) {
    const { unmount } = render(<ManualBlueprintDialog failure={{ blueprint_string: '0actual-snapshot', rate_warning: null, stale_for: null, running: false }} onClose={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Blueprint string' })).toBe(document.activeElement);
    spoil();
    unmount();
    await Promise.resolve();
}
beforeEach(() => {
    // a browser computes the initial visibility as visible; happy-dom leaves it empty unless it is set
    document.documentElement.style.visibility = 'visible';
    document.body.innerHTML = `<h2 id="${SETPOINT_HEADING_ID}" tabindex="-1">Target output</h2>
        <div data-focus-fallback><button aria-pressed="true">Generate</button><button aria-pressed="false">Check only</button></div>
        <button>Copy blueprint</button>`;
    trigger = screen.getByRole('button', { name: 'Copy blueprint' });
    toggle = screen.getByRole('button', { name: 'Generate' });
    heading = screen.getByRole('heading', { name: 'Target output' });
});

describe('returning focus after closing the manual blueprint dialog', () => {
    it.each([
        {
            when: 'the trigger stays visible',
            arrange: () => trigger.focus(),
            spoil: () => {},
            focused: () => trigger,
        },
        {
            when: 'the trigger was removed',
            arrange: () => trigger.focus(),
            spoil: () => trigger.remove(),
            focused: () => toggle,
        },
        {
            when: 'the selected toggle is disabled',
            arrange: () => toggle.setAttribute('disabled', ''),
            spoil: () => {},
            focused: () => heading,
        },
        {
            when: 'another dialog is opening',
            arrange: () => {},
            spoil: () => document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>'),
            focused: () => document.body,
        },
    ])('restores focus appropriately when $when', async ({ arrange, spoil, focused }) => {
        arrange();
        await close(spoil);
        expect(document.activeElement).toBe(focused());
    });
});
