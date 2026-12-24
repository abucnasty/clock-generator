import { describe, expect, it } from 'vitest';
import { mentionsIn } from './entityMentions';

const inserter = (id: number) => ({ name: `Inserter ${id}`, entity: { entity_number: id + 30 }, listed: id });
const found = (text: string, ...names: Parameters<typeof mentionsIn>[1]) => mentionsIn(text, names).map(({ from, to, name }) => [text.slice(from, to), name, from]);

describe('the entities a message names', () => {
    it('are found as whole names only', () => {
        const machine = { name: 'Machine 1', entity: { entity_number: 73 } };
        expect(found('Machine 12 is not Machine 1.', machine)).toEqual([['Machine 1', 'Machine 1', 18]]);
        expect(found('Machine 12 drops.', machine)).toEqual([]);
    });

    it('are the numbers of a list, each once, with a later full name left as text', () => {
        expect(found('Inserters 2 and 5 take from a belt: Inserter 2 takes from Belt 5.', inserter(2), inserter(5))).toEqual([['2', 'Inserter 2', 10], ['5', 'Inserter 5', 16]]);
        expect(found('Inserters 12, 5 and 7 take from Belt 2; Inserter 2 drops.', inserter(12), inserter(5), inserter(7), inserter(2)))
            .toEqual([['12', 'Inserter 12', 10], ['5', 'Inserter 5', 14], ['7', 'Inserter 7', 20], ['Inserter 2', 'Inserter 2', 40]]);
    });
});
