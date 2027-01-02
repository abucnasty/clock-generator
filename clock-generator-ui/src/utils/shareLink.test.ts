import type { ItemRef } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import { expect, it } from 'vitest';
import { isShareHash, sharedBuildSummary } from './shareLink';

const build = (more: object = {}): Config => ({
    setpoint: { item: { name: 'iron-gear-wheel', quality: 'normal' }, items_per_second: 2.5, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, productivity: 0, crafting_speed: 1.25 }],
    inserters: [{ source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 16 }],
    belts: [],
    chests: [{ type: 'buffer-chest', id: 1, storage_size: 2, item_filter: { name: 'iron-gear-wheel', quality: 'normal' } }],
    ...more,
} as unknown as Config);
const label = (item: ItemRef) => item.name === 'iron-gear-wheel' ? 'Iron gear wheel' : item.name;

it('takes every #build= for a share link, a broken one too, and nothing else', () => {
    for (const hash of ['#build=', '#build=1.abc', '#build=12.@@@', '#build=abc']) expect(isShareHash(hash), hash).toBe(true);
    for (const hash of ['', '#', '#other=1', '#builds']) expect(isShareHash(hash), hash).toBe(false);
});

it('says the setpoint and what the build holds, leaving out what it has none of', () => {
    expect(sharedBuildSummary(build(), label)).toBe('Iron gear wheel at 2.5/s · 1 copy · 1 machine, 1 inserter, 1 chest');
    const more = build({
        setpoint: { item: { name: 'electronic-circuit', quality: 'normal' }, items_per_second: { numerator: 16, denominator: 7 }, copies: 4 },
        drills: { configs: [{ id: 1 }] }, belts: [{ id: 1 }],
    });
    expect(sharedBuildSummary(more, item => item.name)).toBe('Electronic circuit at 16/7 items/s · 4 copies · 1 machine, 1 drill, 1 inserter, 1 belt, 1 chest');
});
