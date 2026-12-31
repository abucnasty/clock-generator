import { expect, it } from 'vitest';
import { MISSED_SWINGS_COPY } from './missedSwings';

it('lists copies and lanes with commas and a last "and"', () => {
    expect([[8], [4, 8], [1, 2, 3]].map(copies => MISSED_SWINGS_COPY.laneCaption(copies, 1))).toEqual([
        'Only copy 8, the eighth copy from the entry, misses swings.',
        'Copies 4 and 8, the fourth and eighth copies from the entry, miss swings.',
        'Copies 1, 2 and 3, the first, second and third copies from the entry, miss swings.',
    ]);
    const items = ['copper plate', 'iron gear wheel', 'coal'];
    expect([1, 2, 3].map(count => MISSED_SWINGS_COPY.entryOfLanes(items.slice(0, count)))).toEqual([
        'Entry of the copper plate lane',
        'Entry of the copper plate and iron gear wheel lanes',
        'Entry of the copper plate, iron gear wheel and coal lanes',
    ]);
});
