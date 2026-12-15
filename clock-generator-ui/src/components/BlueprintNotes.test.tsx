// @vitest-environment happy-dom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ImportNote } from 'clock-generator/browser';
import type { ComponentProps } from 'react';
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
    belts: [{ id: 2, lanes: [{ ingredient: '', stack_size: 1 }], flow_direction: 4 }],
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
        expect(notes).toHaveLength(8);
    });

    it('omits the list when its only notes have no value the user can check', () => {
        const notes = [...hidden, note('unread:flow-direction', 10), note('unread:copy-offset')];
        render(<BlueprintNotes pasted={{ ...pasted, notes }} />);

        expect(screen.queryByRole('region', { name: 'Notes' })).toBeNull();
        expect(screen.queryByText('please check')).toBeNull();
    });
});
