import { itemRef } from 'clock-generator/light';
import { expect, it } from 'vitest';
import { names } from '../test/fixtures';
import { itemName } from './gameNames';
import { inserterDetailLines } from './pasteText';

it.each([
    ['uncommon', 'excludes uncommon copper plate'],
    ['normal', 'excludes copper plate'],
] as const)('names the item of a blacklist of quality %s', (quality, words) => {
    const game_names = names({ 'copper-plate': 'Copper plate', 'stack-inserter': 'Stack inserter' });
    const inserter = { id: 1, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, filter_mode: 'blacklist' } as const;
    expect(inserterDetailLines([{ ...inserter, filters: [itemRef('copper-plate', quality)] }], id => itemName(game_names, id)))
        .toEqual([`Inserter 1: Legendary stack inserter, 16 items at a time, ${words}.`]);
});
