import * as engine from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { cableLayout } from '@/test/layoutBuild';
import { buildPictureOf, keptPictureOf } from './layoutBuildPicture';

const { build: cableBuild, factorio_data } = cableLayout(engine);
const build = cableBuild();
const read = engine.readLayoutBuild(build, factorio_data);
/** The picture as the browser gives it back at a later visit */
const kept = () => structuredClone(keptPictureOf({ build, read })!);

it('keeps where each row of the clock stands', () => {
    const { scene, rows, keys } = buildPictureOf(kept())!;
    if (read.kind !== 'read') throw new Error(read.kind);
    const centreOf = (row: string) => {
        const { min_x, min_y, max_x, max_y } = scene.by_key.get(keys.get(row)![0])!.rect;
        return { x: (min_x + max_x) / 2, y: (min_y + max_y) / 2 };
    };
    const { machines, inserters, chests } = read.build;
    for (const [kind, table] of [['machine', machines], ['inserter', inserters], ['chest', chests]] as const) {
        expect(table.length).toBeGreaterThan(0);
        for (const { id, position } of table) expect({ row: `${kind}:${id}`, ...centreOf(`${kind}:${id}`) }).toEqual({ row: `${kind}:${id}`, ...position });
    }
    for (const [row, of_row] of keys) for (const key of of_row) expect(rows.get(key)).toBe(row);
});

it('keeps nothing while the rows are not read', () => {
    expect(keptPictureOf({ build, read: null })).toBeNull();
    expect(keptPictureOf({ build, read: { kind: 'failed', message: 'The worker stopped.' } })).toBeNull();
});

describe('a kept picture that cannot be drawn', () => {
    it.each<[string, (picture: ReturnType<typeof kept>) => unknown]>([
        ['none', () => undefined],
        ['another shape', picture => ({ ...picture, shape: 2 })],
        ['no list of items', picture => ({ ...picture, items: null })],
        ['an item without its place', picture => ({ ...picture, items: [{ ...picture.items[0], rect: undefined }] })],
        ['an item without what it is', picture => ({ ...picture, items: picture.items.map(({ key, kind, rect }) => ({ key, kind, rect })) })],
        ['no rows', picture => ({ ...picture, rows: null })],
        ['a damaged line', picture => ({ ...picture, lines: [{}] })],
    ])('is no picture: %s', (_fault, damage) => {
        expect(buildPictureOf(kept())).not.toBeNull();
        expect(buildPictureOf(damage(kept()))).toBeNull();
    });
});
