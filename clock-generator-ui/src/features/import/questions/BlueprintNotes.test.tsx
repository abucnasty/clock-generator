// @vitest-environment happy-dom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ImportNote } from 'clock-generator/browser';
import type { ComponentProps } from 'react';
import { show } from '@/test/fixtures';
import { BlueprintNotes } from './BlueprintImportPanel';

const note = (code: ImportNote['code'], entity_number = 0): ImportNote => ({
    code, entity_number, please_check: code.startsWith('unread:'),
});

const hidden = [
    note('unread:pickup'), note('unread:drop-line'), note('unread:belt-direction'),
    note('unread:side-load-tiles'), note('unread:belt-type'),
];

const pasted = {
    entities: [{ entity_number: 7, name: 'turbo-transport-belt', row: { list: 'belts', id: 2 } }],
    belts: [{ id: 2, lanes: [{ ingredient: null, stack_size: 1, sharing: 'shared', lane_end: { kind: 'unknown' } }, { ingredient: null, stack_size: 1 }], flow_direction: 4 }],
    inserters: [], chests: [], copy_offset: null, layout: { lines: [] },
} satisfies Omit<ComponentProps<typeof BlueprintNotes>['pasted'], 'notes'>;

describe('the import notes list', () => {
    it('shows a real value with its chip and leaves other notes in order', () => {
        const notes = [...hidden, note('unread:flow-direction', 7), note('circuit:enable', 8), note('circuit:enable', 9)];
        render(<BlueprintNotes pasted={{ ...pasted, notes }} />);

        const list = within(screen.getByRole('region', { name: 'Notes' }));
        const rows = list.getAllByRole('listitem');
        expect(rows).toHaveLength(2);
        expect(within(rows[0]).getByText('Belt 2: items flow east. Check Flow direction in the Layout view.')).toBeDefined();
        expect(within(rows[0]).getByText('please check')).toBeDefined();
        expect(rows[1].textContent).toBe('Dropped the circuit conditions from 2 inserters upon import. The generated clock controls them.');
        expect(list.getAllByText('please check')).toHaveLength(1);
    });

    it('omits the list when its only notes have no value the user can check', () => {
        const notes = [...hidden, note('unread:flow-direction', 10), note('unread:copy-offset')];
        render(<BlueprintNotes pasted={{ ...pasted, notes }} />);

        expect(screen.queryByRole('region', { name: 'Notes' })).toBeNull();
        expect(screen.queryByText('please check')).toBeNull();
    });

    it('shows copy spacing and sharing only when the import uses multiple copies', () => {
        const result = {
            ...pasted,
            copy_offset: { x: 1, y: 0 },
            layout: { lines: [{ first: 7, place: 2, belt: 2, lane_lines: [1], pieces: [] }] },
            notes: [note('unread:copy-offset'), { ...note('unread:sharing', 7), lane: 1 }],
        } satisfies ComponentProps<typeof BlueprintNotes>['pasted'];
        const { rerender } = render(<BlueprintNotes pasted={result} copies={2} />);
        expect(screen.getByText(/The next copy stands 1 tile east/)).toBeDefined();
        expect(screen.getByText(/the copies share lane 1/)).toBeDefined();

        rerender(<BlueprintNotes pasted={result} copies={1} />);
        expect(screen.queryByRole('region', { name: 'Notes' })).toBeNull();
        expect(screen.queryByText('please check')).toBeNull();
    });

    it('shows one unknown-end note when physical lanes do not map to editor lanes', () => {
        const result = {
            ...pasted,
            layout: { lines: [{ first: 7, place: 2, belt: 2, lane_lines: null, pieces: [] }] },
            notes: [{ ...note('unread:lane-end', 7), lane: 1 }, { ...note('unread:lane-end', 7), lane: 2 }],
        } satisfies ComponentProps<typeof BlueprintNotes>['pasted'];
        render(<BlueprintNotes pasted={result} />);

        const list = within(screen.getByRole('region', { name: 'Notes' }));
        expect(list.getByText('Belt 2: the lane end is unknown. Set Lane end in the Layout view.')).toBeDefined();
        expect(list.getAllByRole('listitem')).toHaveLength(1);
        expect(list.getByText('please check')).toBeDefined();
    });
});

describe('the blueprint confirmation notes', () => {
    it('draws a kept inserter and an inserter left out with their own qualities', () => {
        const pasted = {
            entities: [{ entity_number: 3, name: 'fast-inserter', quality: 'rare', row: { list: 'inserters', id: 1 } }, { entity_number: 9, name: 'bulk-inserter', quality: 'normal' }],
            notes: [{ code: 'flow:no-pickup', entity_number: 3 }, { code: 'flow:no-pickup', entity_number: 9 }],
        };
        show(<BlueprintNotes pasted={pasted as never} />);
        const lines = within(screen.getByRole('region')).getAllByRole('listitem');
        expect(lines.map(line => [...line.querySelectorAll('img')].map(img => img.getAttribute('src')))).toEqual([
            ['/icons/fast-inserter.png', '/images/inserter-preview/badge-rare.png'],
            ['/icons/bulk-inserter.png', '/images/inserter-preview/badge-normal.png'],
        ]);
    });
});
