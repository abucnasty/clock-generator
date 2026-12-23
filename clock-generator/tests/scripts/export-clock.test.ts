// scripts/export-clock.js: the clock files and the cells index that tools/place-clocks.js reads, made without a game.
// It runs the script on automation science (a few seconds) and reads what it wrote against the config and the scaffold.
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { spawnSync } from 'child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config_paths } from '../../src/config/config-paths';

const root = path.resolve(__dirname, '../..');
const script = (name: string) => path.join(root, 'scripts', name);
const config = JSON.parse(fs.readFileSync(config_paths.PROCESSING_UNIT_15_CHEST_FED, 'utf-8'));
const scaffold = JSON.parse(zlib.inflateSync(Buffer.from(
    fs.readFileSync(config_paths.PROCESSING_UNIT_15_CHEST_FED.replace(/\.json$/, '.scaffold'), 'utf-8').trim().slice(1), 'base64')).toString('utf-8')).blueprint;
const decode = (text: string) => JSON.parse(zlib.inflateSync(Buffer.from(text.slice(1), 'base64')).toString('utf-8')).blueprint;
const read = (...parts: string[]) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf-8'));
const tagOf = (entity: { tags?: Record<string, number[]> }) => entity.tags?.clock_generator_inserters;

let out: string;
let run: ReturnType<typeof spawnSync>;
beforeAll(() => {
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'export-clock-'));
    run = spawnSync('node', [script('export-clock.js'), 'PROCESSING_UNIT_15_CHEST_FED', `--out=${out}`, '--alternative=selected', '--always-on'], { cwd: root, encoding: 'utf-8' });
}, 240_000);
/**
 * The clock the generator selects for the sample: the one folder the export writes besides the always-on arm. The export is
 * what these tests check; which clock is selected is the generator's, and the record pins it.
 */
const selectedFolder = (): string => {
    const folders = new Set((read(out, 'written.json').files as string[]).filter(file => file.includes(path.sep)).map(file => file.split(path.sep)[0]));
    folders.delete('always-on');
    expect([...folders], 'one clock is exported besides the always-on arm').toHaveLength(1);
    return [...folders][0];
};
afterAll(() => fs.rmSync(out, { recursive: true, force: true }));

describe('export-clock.js on a small sample', () => {
    it('writes the selected clock where place-clocks reads it, with the tag on each schedule combinator', () => {
        expect(run.status, String(run.stderr)).toBe(0);
        const selected = selectedFolder();
        const arm = read(out, selected, 'arm.json');
        expect(arm).toMatchObject({ alternative: { id: selected }, selected: true, always_on: false, verdict: 'stable', holds: true, recovers: true, config: 'PROCESSING_UNIT_15_CHEST_FED' });
        expect(arm.wake_ups_per_minute).toBeGreaterThan(0);
        const clock = read(out, selected, 'processing-unit-15-chest-fed.json');
        expect(clock.selected).toMatchObject({ id: selected, verdict: 'stable' });
        expect(clock.window_cycle_ticks).toBe(arm.window_cycle_ticks);
        expect(clock.counted_ticks).toBeGreaterThan(0);
        const combinators = clock.schedule.inserter_combinators as { entity_number: number; inserter_ids: number[] }[];
        const entities = decode(clock.blueprint).entities;
        for (const combinator of combinators) {
            expect(tagOf(entities.find((entity: { entity_number: number }) => entity.entity_number === combinator.entity_number))).toEqual(combinator.inserter_ids);
        }
        // every inserter the clock names is one of the config
        const ids = combinators.flatMap(it => it.inserter_ids);
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.every(id => id >= 1 && id <= config.inserters.length)).toBe(true);
        expect(entities.filter((entity: object) => tagOf(entity) !== undefined)).toHaveLength(combinators.length);
    });

    it('writes the always-on arm as one combinator wired to the same inserters', () => {
        const clock = read(out, selectedFolder(), 'processing-unit-15-chest-fed.json');
        const on = read(out, 'always-on', 'processing-unit-15-chest-fed.json');
        const ids = clock.schedule.inserter_combinators.flatMap((it: { inserter_ids: number[] }) => it.inserter_ids).sort();
        expect(on.schedule.inserter_combinators).toHaveLength(1);
        expect([...on.schedule.inserter_combinators[0].inserter_ids].sort()).toEqual(ids);
        const entities = decode(on.blueprint).entities;
        expect(entities).toHaveLength(1);
        expect(entities[0].name).toBe('arithmetic-combinator');
        expect(tagOf(entities[0])).toEqual(on.schedule.inserter_combinators[0].inserter_ids);
        expect(read(out, 'always-on', 'arm.json')).toMatchObject({ always_on: true, selected: false, inserters_wired: ids.length });
    });

    it('writes cells.json with the scaffold inserter behind each id of the config', () => {
        const { cells } = read(out, 'cells.json');
        expect(cells).toHaveLength(1);
        const [cell] = cells;
        expect(cell).toMatchObject({ name: 'processing-unit-15-chest-fed', config: 'processing-unit-15-chest-fed.json', problems: [], instances: [[0, 0]] });
        expect(Object.keys(cell.inserters).map(Number).sort()).toEqual([1, 2]);
        const at = new Set<string>();
        for (const [id, inserter] of Object.entries<{ name: string; offset: number[]; wired: boolean; has_wire: boolean }>(cell.inserters)) {
            // it stands where the scaffold has an inserter of that name, each once
            const [x, y] = inserter.offset;
            expect(scaffold.entities.some((entity: { name: string; position: { x: number; y: number } }) =>
                entity.name === inserter.name && entity.position.x === x && entity.position.y === y), `inserter ${id}`).toBe(true);
            at.add(`${x},${y}`);
            expect(inserter).toMatchObject({ wired: false, has_wire: false });
        }
        expect(at.size).toBe(2);
    });

    it('matches automation science scaffold inserters while skipping outside-supply feeders', () => {
        const auto_out = path.join(out, 'automation-cells');
        const windows_file = path.join(out, 'automation-windows.json');
        const full = [{ start: 1, end: 144 }];
        fs.writeFileSync(windows_file, JSON.stringify({ period: 144, output_swings: 2, windows: {
            'inserter:1': [{ start: 28, end: 51 }], 'inserter:2': [{ start: 1, end: 12 }, { start: 37, end: 48 }],
            'inserter:3': full, 'inserter:4': full, 'inserter:5': full, 'inserter:6': full,
        } }));
        const auto_run = spawnSync('node', [script('export-clock.js'), 'AUTOMATION_SCIENCE_240', `--out=${auto_out}`, `--windows=${windows_file}`], { cwd: root, encoding: 'utf-8' });
        expect(auto_run.status, String(auto_run.stderr)).toBe(0);
        const { cells } = read(auto_out, 'cells.json');
        expect(cells).toHaveLength(1);
        const [cell] = cells;
        expect(cell).toMatchObject({ name: 'automation-240', config: 'automation-240.json', problems: [], instances: [[0, 0]] });
        expect(Object.keys(cell.inserters).map(Number).sort()).toEqual([1, 2]);
    });

    // The refusal does not depend on the build, so it is tested on a small one: a second generation of automation science would be slow.
    it('refuses an alternative the generator does not have, and says which there are', () => {
        const refused = spawnSync('node', [script('export-clock.js'), 'STONE_BRICK_120_DRILL_DIRECT_INSERT', `--out=${path.join(out, 'refused')}`, '--alternative=nothing', '--no-cells'], { cwd: root, encoding: 'utf-8' });
        expect(refused.status).toBe(1);
        expect(String(refused.stderr)).toContain('No potential clock nothing');
        expect(read(out, 'refused', 'error.json').error).toContain('takt_batches_observed_swings_2');
    });
});

describe('the cells index of a scaffold with a car', () => {
    it('finds the inserters that take from a car and fill a furnace', () => {
        const code = `const { dist, loadSample } = require('./lib'); const { config_paths } = dist('config/config-paths.js');
            const zlib = require('zlib'), fs = require('fs'); const { cellOf } = require('./scaffold-cells');
            loadSample('IRON_PLATE_80_CAR_CHEST').then(config => {
                const text = fs.readFileSync(config_paths.IRON_PLATE_80_CAR_CHEST.replace(/\\.json$/, '.scaffold'), 'utf-8').trim();
                const blueprint = JSON.parse(zlib.inflateSync(Buffer.from(text.slice(1), 'base64')).toString('utf-8'));
                const { cell, matched } = cellOf({ blueprint, config, name: 'car', clock_file: 'car.json' });
                console.log(JSON.stringify({ matched, count: config.inserters.length, problems: cell.problems, ids: Object.keys(cell.inserters) }));
            });`;
        const result = spawnSync('node', ['-e', code], { cwd: path.join(root, 'scripts'), encoding: 'utf-8' });
        expect(result.status, String(result.stderr)).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ matched: 4, count: 4, problems: [], ids: ['1', '2', '3', '4'] });
    });
});

describe('the cells index of a scaffold with a turbo splitter', () => {
    it('follows the belt past the splitter, so the logistic science build (22 assemblers) gives both inserters of its config', () => {
        const code = `const { dist, loadSample } = require('./lib'); const { config_paths } = dist('config/config-paths.js');
            const zlib = require('zlib'), fs = require('fs'); const { cellOf } = require('./scaffold-cells');
            loadSample('LOGISTIC_SCIENCE_240').then(config => {
                const text = fs.readFileSync(config_paths.LOGISTIC_SCIENCE_240.replace(/\\.json$/, '.scaffold'), 'utf-8').trim();
                const blueprint = JSON.parse(zlib.inflateSync(Buffer.from(text.slice(1), 'base64')).toString('utf-8'));
                const { cell, matched } = cellOf({ blueprint, config, name: 'logistic', clock_file: 'logistic.json' });
                console.log(JSON.stringify({ matched, count: config.inserters.length, problems: cell.problems, ids: Object.keys(cell.inserters) }));
            });`;
        const result = spawnSync('node', ['-e', code], { cwd: path.join(root, 'scripts'), encoding: 'utf-8' });
        expect(result.status, String(result.stderr)).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ matched: 2, count: 2, problems: [], ids: ['1', '2'] });
    });
});
