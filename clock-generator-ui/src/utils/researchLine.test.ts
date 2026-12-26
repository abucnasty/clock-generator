import { expect, it } from 'vitest';
import { editText, outsideText } from './researchLine';

it('names a rocket silo as the page does, and every other entity as before', () => {
    expect.soft(editText({ kind: 'silo', id: 3 }, 250)).toBe('rocket silo 3 productivity 250 %');
    expect.soft(outsideText({ kind: 'silo', id: 3, reason: 'its id is not in the base' })).toBe('rocket silo 3');
    expect.soft(editText({ kind: 'drill-stop-margin', id: 2 }, 20)).toBe('drill 2 stop margin 20 items');
    expect.soft(editText({ kind: 'lane', id: 2, lane: 1 }, 4)).toBe('belt 2 lane 1 stack 4');
    expect.soft(outsideText({ kind: 'belt', id: 2, reason: 'its id is not in the base' })).toBe('belt 2');
    expect.soft(outsideText({ kind: 'inserter', reason: 'its id is not in the base' })).toBe('an inserter with no number');
});
