import { expect, it } from 'vitest';
import { recordingContext } from '@/test/routeScenes';
import { lettersLayer, numbersLayer } from './layoutClockLayers';
import type { BuildPicture } from './layoutBuildPicture';
import { entityKey, entitySceneOf } from './layoutEntityScene';
import type { PictureSurface } from './layoutTools';

type Rect = { x: number; y: number; width: number; height: number };

/** Inserters in these tiles, numbered from 7, each with a combinator of its own */
function badgesAt(tiles: readonly [x: number, y: number][], scale: number) {
    const scene = entitySceneOf({ entities: tiles.map(([x, y], index) => ({ entity_number: index + 1, name: 'stack-inserter', position: { x: x + 0.5, y: y + 0.5 } })) });
    const rows = new Map(tiles.map((_, index) => [entityKey(index + 1), `inserter:${index + 7}`]));
    const picture: BuildPicture = { scene, rows, keys: new Map([...rows].map(([key, row]) => [row, [key]])) };
    const combinators = tiles.map((_, index) => ({ key: `inserter:${index + 7}`, kind: 'inserter' as const, ids: [index + 7], letter: { letter: 'ABCDEFGH'[index], colour: index, round: false }, items: [] }));
    const ctx = recordingContext();
    const surface = { ctx, scene, scale, at: ({ x, y }: { x: number; y: number }) => ({ x: x * scale, y: y * scale }), inView: () => scene.items,
        boxOf: ({ min_x, min_y, max_x, max_y }: { min_x: number; min_y: number; max_x: number; max_y: number }) => ({ x: min_x * scale, y: min_y * scale, width: (max_x - min_x) * scale, height: (max_y - min_y) * scale }) } as unknown as PictureSurface;
    for (const layer of [numbersLayer(picture, new Set(rows.values())), lettersLayer(picture, combinators)]) layer.paint(surface);
    return ctx.calls.filter(([name]) => name === 'roundRect').map(([, [x, y, width, height]]) => ({ x, y, width, height }) as Rect);
}

it.each([
    ['side by side', [[0, 0], [1, 0]]],
    ['four in a row', [[0, 0], [1, 0], [2, 0], [3, 0]]],
    ['one above the other', [[0, 0], [0, 1]]],
] as const)('covers no number and no letter with another: inserters %s', (_place, tiles) => {
    for (const scale of [12, 16, 24, 48]) {
        const badges = badgesAt(tiles as unknown as [number, number][], scale);
        expect(badges).toHaveLength(2 * tiles.length);
        const covered = badges.flatMap((a, index) => badges.slice(index + 1).filter(b =>
            Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5).map(b => ({ scale, a, b })));
        expect(covered).toEqual([]);
    }
});
