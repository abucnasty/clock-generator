import { expect, it } from 'vitest';
import type { BeltFormData } from './configForm/formData';
import { nearLaneItems } from './nearLane';

it('omits the lane choice when the two lanes carry equal item references', () => {
    const item = { name: 'iron-plate', quality: 'normal' };
    const belt = {
        id: 1, type: 'turbo-transport-belt',
        lanes: [{ ingredient: item, stack_size: 4 }, { ingredient: { ...item }, stack_size: 4 }],
    } as unknown as BeltFormData;
    expect(nearLaneItems({ type: 'belt', id: 1 }, [belt])).toBeNull();
});
