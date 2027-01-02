import { itemRef as fixtureItem } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { NO_TARGET_NOTE, targetRowCaption, targetToFill } from './pasteTarget';

const suggestion = (items_per_second: number, source: 'mod' | 'inferred' = 'inferred') => ({
    target: { item: fixtureItem('iron-gear-wheel'), items_per_second, copies: 1 },
    source,
});

describe('targetToFill', () => {
    it('rounds the ceiling by the rule of the highest rounded setpoint, and keeps an exact boundary', () => {
        for (const [most, filled] of [[121.333, 121], [22.96875, 22], [240, 240], [1.8000000000000003, 1.8], [2.0749999999999997, 2], [0.29, 0.29], [0.001239, 0.0012]]) {
            expect(targetToFill(suggestion(most)).items_per_second).toBe(filled);
        }
        // a billionth under a round value is that value, as the check of the target allows it; more is not
        expect(targetToFill(suggestion(23 * (1 - 0.9e-9))).items_per_second).toBe(23);
        expect(targetToFill(suggestion(23 * (1 - 1.1e-9))).items_per_second).toBe(22);
    });

    it('rounds the total of several copies as it is', () => {
        const { target, source } = suggestion(121.333);
        expect(targetToFill({ target: { ...target, copies: 3 }, source })).toMatchObject({ items_per_second: 121, copies: 3 });
    });

    it('keeps the target recipe, copy count and any export spacing', () => {
        expect(targetToFill({ target: { item: fixtureItem('iron-gear-wheel'), items_per_second: 2, copies: 3 }, source: 'mod' }))
            .toEqual({ item: fixtureItem('iron-gear-wheel'), items_per_second: 2, copies: 3 });

        expect(targetToFill({ target: { item: fixtureItem('iron-gear-wheel'), items_per_second: 2, copies: 1, copy_offset: { x: 0, y: -7 } }, source: 'mod' }))
            .toEqual({ item: fixtureItem('iron-gear-wheel'), items_per_second: 2, copies: 1, copy_offset: { x: 0, y: -7 } });
    });
});

describe('the words of the Setpoint caption', () => {
    it('explains the maximum rate and that it can be lowered in Setpoint', () => {
        expect(targetRowCaption('mod')).toBe('From the Factorio export. This is the maximum output; you can lower the rate in Setpoint.');
        expect(targetRowCaption('inferred')).toBe('Estimated maximum output of the machines, rounded down. You can lower the rate in Setpoint.');
    });

    it('says when the rate is lowered to what the output belt carries, and what the machines make', () => {
        const limit = { belt_id: 2, machines_per_second: 248.00625000000002 };
        expect(targetRowCaption('mod', limit)).toBe('From the Factorio export, lowered to what Belt 2 carries. '
            + 'The machines make up to 248.006/s. You can lower the rate in Setpoint.');
        expect(targetRowCaption('inferred', limit)).toBe('Estimated from the machines, lowered to what Belt 2 carries. '
            + 'The machines make up to 248.006/s. You can lower the rate in Setpoint.');
        const lanes_limit = {
            belt_id: 2,
            machines_per_second: 248.00625000000002,
            lanes: [{ belt: 2, lane: 1 as const, capacity: 60 }, { belt: 2, lane: 2 as const, capacity: 60 }],
        };
        expect(targetRowCaption('inferred', lanes_limit)).toBe(
            'Estimated from the machines, lowered to what the output lanes carry. '
            + 'Lane 1 of belt 2 carries at most 60 a second. Lane 2 of belt 2 carries at most 60 a second. '
            + 'The machines make up to 248.006/s. You can lower the rate in Setpoint.',
        );
    });

    it('names the limit of the build that lowered the rate, in the engine\'s words', () => {
        const limit = { machines_per_second: 248.00625000000002, text: 'At most 60 a second of copper plate reaches the machines that need it.' };
        expect(targetRowCaption('mod', undefined, limit)).toBe('From the Factorio export, lowered to the most the build can hold. '
            + 'At most 60 a second of copper plate reaches the machines that need it.');
        expect(targetRowCaption('inferred', undefined, { ...limit, text: null })).toBe('Estimated from the machines, lowered to the most '
            + 'the build can hold. The machines make up to 248.006/s. You can lower the rate in Setpoint.');
    });

    it('says what to do when it could not tell', () => {
        expect(NO_TARGET_NOTE).toBe('Could not tell what the build makes. Choose an item in Setpoint.');
    });
});
