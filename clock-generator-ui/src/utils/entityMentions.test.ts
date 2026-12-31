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

    it('matches entity names case-insensitively and handles plural lists of any entity kind and chest aliases', () => {
        const machine1 = { name: 'Machine 1', entity: { entity_number: 1 }, listed: 1 };
        const machine3 = { name: 'Machine 3', entity: { entity_number: 3 }, listed: 3 };
        const belt1 = { name: 'Belt 1', entity: { entity_number: 10 }, listed: 1 };
        const chest1 = { name: 'Steel chest 1', entity: { entity_number: 20 }, listed: 1, aliases: ['Chest 1'] };
        const chest2 = { name: 'Chest 2', entity: { entity_number: 21 }, listed: 2 };

        expect(found(
            'At most 120 a second of iron plate reaches the machines that need it (lane 1 of belt 1 brings at most 120 a second), and machine 1 must take 122 a second.',
            belt1, machine1,
        )).toEqual([['belt 1', 'Belt 1', 80], ['machine 1', 'Machine 1', 121]]);

        expect(found(
            'Machines 1 and 3 can make at most 15 crafts a second: inserters 6 and 7 bring jelly into machines 1 and 3.',
            machine1, machine3, inserter(6), inserter(7),
        )).toEqual([['1', 'Machine 1', 9], ['3', 'Machine 3', 15], ['6', 'Inserter 6', 64], ['7', 'Inserter 7', 70]]);

        expect(found('Chests 1 and 2 hold iron plates.', chest1, chest2))
            .toEqual([['1', 'Steel chest 1', 7], ['2', 'Chest 2', 13]]);
        expect(found('Steel chest 1 is full, and chest 1 stops.', chest1))
            .toEqual([['Steel chest 1', 'Steel chest 1', 0]]);
    });

    it('matches an extra mention without copying the shared names array', () => {
        const machine1 = { name: 'Machine 1', entity: { entity_number: 1 }, listed: 1 };
        const extra = { name: 'assembling-machine-3', entity: { entity_number: 99 } };
        const shared = Object.freeze([machine1]);
        expect(mentionsIn('assembling-machine-3 feeds Machine 1.', shared, extra).map(({ from, to, name, entity }) => [from, to, name, entity]))
            .toEqual([
                [0, 20, 'assembling-machine-3', { entity_number: 99 }],
                [27, 36, 'Machine 1', { entity_number: 1 }],
            ]);
    });
});
