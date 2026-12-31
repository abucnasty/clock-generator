// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { itemRef } from 'clock-generator/light';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExampleBuild } from '@/utils/exampleBuilds';
import { ExamplesDialog } from './ExamplesDialog';

const MANIFEST: ExampleBuild[] = [
    {
        id: 'logistic-science',
        file: 'logistic-science.json',
        item: itemRef('logistic-science-pack'),
        items_per_second: 240,
        copies: 11,
        machines: 1,
        inserters: 2,
        belts: 2,
        chests: 0,
        layout: { file: 'logistic-science-layout.json', copies: 1, machines: 11, inserters: 22, belts: 3, chests: 0 },
    },
    {
        id: 'chemical-science',
        file: 'chemical-science.json',
        item: itemRef('chemical-science-pack'),
        items_per_second: { numerator: 480, denominator: 11 },
        copies: 1,
        machines: 9,
        inserters: 20,
        belts: 6,
        chests: 0,
        layout: { file: 'chemical-science-layout.json', copies: 1, machines: 9, inserters: 20, belts: 6, chests: 0 },
    },
];

function stubManifest(list: ExampleBuild[]) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify(list),
    }));
}

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('ExamplesDialog', () => {
    it('starts with Form selected and focus in the list, updates counts for Layout view, and resets on reopen', async () => {
        const user = userEvent.setup();
        const onPick = vi.fn();
        stubManifest(MANIFEST);

        const first = render(<ExamplesDialog onPick={onPick} onClose={vi.fn()} allow_layout />);
        expect(screen.getByText('Pick a sample build to see how the tool works. Your current build is not lost: Undo brings it back, or the example opens beside it.')).toBeTruthy();
        const logistic_row = await screen.findByRole('button', { name: /Logistic science pack/ });
        await waitFor(() => expect(document.activeElement).toBe(logistic_row));

        const group = screen.getByRole('radiogroup', { name: 'Open in' });
        const form_radio = within(group).getByRole('radio', { name: 'Form' }) as HTMLInputElement;
        const layout_radio = within(group).getByRole('radio', { name: 'Layout view' }) as HTMLInputElement;
        expect(form_radio.checked).toBe(true);
        expect(layout_radio.checked).toBe(false);
        expect(logistic_row.textContent).toContain('240/s · 11 copies · 1 machine, 2 inserters');

        await user.click(layout_radio);
        expect(layout_radio.checked).toBe(true);
        expect(logistic_row.textContent).toContain('240/s · 1 copy · 11 machines, 22 inserters');

        await user.click(logistic_row);
        expect(onPick).toHaveBeenCalledWith(MANIFEST[0], 'layout');

        // Reopening resets the choice to Form with no stored setting
        first.unmount();
        render(<ExamplesDialog onPick={onPick} onClose={vi.fn()} allow_layout />);
        const reopened_row = await screen.findByRole('button', { name: /Logistic science pack/ });
        const reopened_form = within(screen.getByRole('radiogroup', { name: 'Open in' })).getByRole('radio', { name: 'Form' }) as HTMLInputElement;
        expect(reopened_form.checked).toBe(true);
        await user.click(reopened_row);
        expect(onPick).toHaveBeenLastCalledWith(MANIFEST[0], 'form');
    });

    it('hides the mode choice when layout opening is disabled', async () => {
        const user = userEvent.setup();
        const onPick = vi.fn();
        stubManifest(MANIFEST);

        render(<ExamplesDialog onPick={onPick} onClose={vi.fn()} />);
        const logistic_row = await screen.findByRole('button', { name: /Logistic science pack/ });
        expect(screen.queryByRole('radiogroup', { name: 'Open in' })).toBeNull();
        await user.click(logistic_row);
        expect(onPick).toHaveBeenCalledWith(MANIFEST[0], 'form');
    });
});
