import { itemRef } from 'clock-generator/light';
import { expect, it } from 'vitest';
import { names } from '../test/fixtures';
import { itemName } from './gameNames';
import { importedAsOneUnitText, inserterDetailLines } from './pasteText';

it.each([
    ['uncommon', 'excludes uncommon copper plate'],
    ['normal', 'excludes copper plate'],
] as const)('names the item of a blacklist of quality %s', (quality, words) => {
    const game_names = names({ 'copper-plate': 'Copper plate', 'stack-inserter': 'Stack inserter' });
    const inserter = { id: 1, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, filter_mode: 'blacklist' } as const;
    expect(inserterDetailLines([{ ...inserter, filters: [itemRef('copper-plate', quality)] }], id => itemName(game_names, id)))
        .toEqual([`Inserter 1: Legendary stack inserter, 16 items at a time, ${words}.`]);
});

it('keeps internal capitals in the repeated-unit refusal text', () => {
    const config = { setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], chests: [] };
    const text = importedAsOneUnitText({
        stage: 'proof',
        repeatedGroups: 4,
        reason: { code: 'copies-not-representable', message: 'The multiplied Copies value cannot be represented exactly.' },
    }, config);
    expect(text.what).toContain('because the multiplied Copies value cannot be represented exactly');
});
