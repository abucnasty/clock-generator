import { expect, it } from 'vitest';
import type { FactorioData } from 'clock-generator/browser';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { loadConfigFromFile } from 'clock-generator/testing';
import { buildExampleLayout, exampleAnswersPath, exampleBlueprintPath, type ExampleAnswers } from '../../scripts/example-layout.ts';
import { EXAMPLES } from '../../scripts/examples.ts';
import { configToFormData } from './configForm/configMapping';
import { layoutOf, type LayoutLists, type Point } from './layoutOf';
import { tileSizeOf } from './layoutSizes';

declare const process: { getBuiltinModule(name: 'node:fs'): { readFileSync(file: string, encoding: 'utf8'): string } };
const { readFileSync } = process.getBuiltinModule('node:fs');
const FACTORIO_DATA = JSON.parse(factorioData) as FactorioData;
const samplePath = (relative: string) => new URL(import.meta.resolve(`clock-generator/resources/config-samples/${relative}`)).pathname;

/** Whether a coordinate is on the grid a side of this many tiles sets: a whole tile for an even side, a half tile for an odd one */
const onGrid = (coordinate: number, side: number): boolean => {
    const fraction = Math.abs(coordinate) % 1;
    return Math.round(side) % 2 === 0 ? Math.min(fraction, 1 - fraction) < 1e-9 : Math.abs(fraction - 0.5) < 1e-9;
};

/** A place on the grid of its size; a box of unequal sides may lie either way round */
const placedOnGrid = (place: Point, size: readonly [number, number]): boolean =>
    (onGrid(place.x, size[0]) && onGrid(place.y, size[1])) || (onGrid(place.x, size[1]) && onGrid(place.y, size[0]));

interface KnownMismatch {
    /** The id of the example in the list */
    example: string;
    /** The inserter's number and the end that lies outside its entity */
    inserter: number;
    role: 'pickup' | 'drop';
    reason: string;
}

/**
 * Where the build the example comes from has more chests than the example states, an inserter's end lies on a chest the example does
 * not have. The example keeps what it states, so that end is drawn from the place the inserter has and lies outside the one chest
 * box. Only these ends may; each must still be there, so a mended example takes its line out.
 */
const KNOWN_MISMATCHES: KnownMismatch[] = [
    { example: 'automation-science', inserter: 4, role: 'pickup', reason: 'the build has a chest for each of the four feeders; the example states two, each for two feeders' },
    { example: 'automation-science', inserter: 6, role: 'pickup', reason: 'the build has a chest for each of the four feeders; the example states two, each for two feeders' },
    { example: 'electromagnetic-science', inserter: 3, role: 'drop', reason: 'the build has a chest for each of the two output inserters; the example states one for both' },
];

// every example "Try an example" offers: a tenth one is held to the same, whatever its length
it('opens each shipped example in Layout with its entities placed and inserter ends attached', async () => {
    for (const { id, path } of EXAMPLES) {
        const config = await loadConfigFromFile(new URL(import.meta.resolve(`clock-generator/resources/config-samples/${path}`)).pathname);
        const form = configToFormData(config);
        const lists: LayoutLists = { machines: form.machines, drills: form.drills?.configs ?? [], inserters: form.inserters, belts: form.belts, chests: form.chests };
        const layout = layoutOf(lists, tileSizeOf);

        expect(layout.left_out, `${id}: entities with no position`).toEqual([]);
        expect(layout.inserters, `${id}: inserters drawn`).toHaveLength(lists.inserters.length);
        const without_direction = layout.inserters.filter(inserter => inserter.direction === null).map(inserter => inserter.number);
        expect(without_direction, `${id}: inserters with no cardinal direction`).toEqual([]);
        const ends = layout.inserters.flatMap(inserter => inserter.ends.map(end => ({ inserter: inserter.number, role: end.role, check: end.check })));
        const known = KNOWN_MISMATCHES.filter(mismatch => mismatch.example === id);
        const isKnown = (end: { inserter: number; role: string }) => known.some(mismatch => mismatch.inserter === end.inserter && mismatch.role === end.role);
        // every end is inside its entity or on a belt
        expect(ends.filter(end => end.check !== 'inside' && end.check !== 'belt' && !isKnown(end)),
            `${id}: ends outside their entity or belt`).toEqual([]);
        expect(known.filter(mismatch => !ends.some(end => end.inserter === mismatch.inserter && end.role === mismatch.role && end.check === 'outside')),
            `${id}: known mismatches that are no longer outside their entity`).toEqual([]);

        const boxes = layout.boxes;
        expect(boxes, id).toHaveLength(lists.machines.length + lists.drills.length + lists.chests.length);
        const off = [
            ...boxes.filter(box => !placedOnGrid(box, [box.width, box.height])).map(box => `${box.kind} ${box.id}`),
            ...layout.inserters.filter(inserter => !placedOnGrid(inserter, [1, 1])).map(inserter => `inserter ${inserter.number}`),
        ];
        expect(off, `${id}: entities off the grid of their size`).toEqual([]);
    }
});

it('builds every shipped example for the Layout view with no open question, status ready, and the form setpoint', async () => {
    for (const { id, path } of EXAMPLES) {
        const form = await loadConfigFromFile(samplePath(path));
        const blueprint_text = readFileSync(samplePath(exampleBlueprintPath(path)), 'utf8');
        const answers = JSON.parse(readFileSync(samplePath(exampleAnswersPath(path)), 'utf8')) as ExampleAnswers;
        const { build, read } = buildExampleLayout(id, blueprint_text, answers, FACTORIO_DATA);

        expect(read.status, `${id}: ready status`).toBe('ready');
        expect(read.build.questions, `${id}: open questions`).toEqual([]);
        expect(build.setpoint.item, `${id}: setpoint item`).toEqual(form.setpoint.item);
        expect(build.setpoint.items_per_second, `${id}: setpoint rate`).toEqual(form.setpoint.items_per_second);
        expect(build.setpoint.counts ?? 'made', `${id}: setpoint counts`).toBe(form.setpoint.counts ?? 'made');
        expect(build.setpoint.copies, `${id}: layout copies`).toBe(1);
    }
});

it('stops when an example Layout build is partial or has an open question', () => {
    const { id, path } = EXAMPLES[0];
    const blueprint_text = readFileSync(samplePath(exampleBlueprintPath(path)), 'utf8');
    const answers = JSON.parse(readFileSync(samplePath(exampleAnswersPath(path)), 'utf8')) as ExampleAnswers;
    expect(() => buildExampleLayout(id, blueprint_text, { ...answers, answers: {} }, FACTORIO_DATA)).toThrow(/partial|question/i);
});
