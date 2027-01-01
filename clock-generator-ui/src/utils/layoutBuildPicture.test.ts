import * as engine from 'clock-generator/browser';
import automationBlueprint from 'clock-generator/resources/config-samples/science/automation/automation-240-build.blueprint?raw';
import automationAnswers from 'clock-generator/resources/config-samples/science/automation/automation-240-build.answers?raw';
import { describe, expect, it } from 'vitest';
import { cableLayout } from '@/test/layoutBuild';
import { buildExampleLayout, type ExampleAnswers } from '../../scripts/example-layout';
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

it('records outside_section keys on whole and sectioned builds and keeps legacy pictures without the field readable', () => {
    const whole_kept = kept();
    expect(whole_kept.outside_section).toEqual([]);
    expect(buildPictureOf(whole_kept)!.outside_section).toEqual(new Set());

    // Picture saved before `outside_section` existed: readable with `outside_section: null`
    const legacy = { ...whole_kept };
    delete legacy.outside_section;
    expect(buildPictureOf(legacy)!.outside_section).toBeNull();

    // Sectioned multi-unit build: `outside_section` is non-empty and matches `read.build.removed_entities`
    engine.FactorioDataService.initialize(factorio_data);
    const auto = buildExampleLayout('automation-science', automationBlueprint, JSON.parse(automationAnswers) as ExampleAnswers, factorio_data);
    const first_unit_machine = auto.build.entities.find(e => e.kind === 'machine')!.entity_number;
    const sectioned: engine.LayoutBuild = { ...auto.build, section: { entities: [first_unit_machine] } };
    const sectioned_read = engine.readLayoutBuild(sectioned, factorio_data);
    if (sectioned_read.kind !== 'read') throw new Error(sectioned_read.kind);
    const sectioned_picture = buildPictureOf(keptPictureOf({ build: sectioned, read: sectioned_read }))!;
    expect(sectioned_picture.outside_section!.size).toBeGreaterThan(0);
    expect([...sectioned_picture.outside_section!].sort()).toEqual(
        sectioned_read.build.removed_entities.map(n => `entity:${n}`).sort(),
    );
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
        ['a damaged outside_section', picture => ({ ...picture, outside_section: [123] })],
    ])('is no picture: %s', (_fault, damage) => {
        expect(buildPictureOf(kept())).not.toBeNull();
        expect(buildPictureOf(damage(kept()))).toBeNull();
    });
});
