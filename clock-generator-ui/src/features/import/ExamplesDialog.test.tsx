// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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
        copies: 1,
        machines: 11,
        inserters: 22,
        belts: 3,
        chests: 0,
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
    it('opens the example directly on the first click without a Form/Layout choice and focuses the first item', async () => {
        const user = userEvent.setup();
        const onPick = vi.fn();
        stubManifest(MANIFEST);

        render(<ExamplesDialog onPick={onPick} onClose={vi.fn()} />);
        expect(screen.getByText('Pick a sample build to see how the tool works. Your current build is not lost: Undo brings it back, or the example opens beside it.')).toBeTruthy();
        const logistic_row = await screen.findByRole('button', { name: /Logistic science pack/ });
        await waitFor(() => expect(document.activeElement).toBe(logistic_row));
        expect(screen.queryByRole('radiogroup', { name: 'Open in' })).toBeNull();
        expect(logistic_row.textContent).toContain('240/s · 1 copy · 11 machines, 22 inserters');

        await user.click(logistic_row);
        expect(onPick).toHaveBeenCalledWith(MANIFEST[0]);
    });
});
