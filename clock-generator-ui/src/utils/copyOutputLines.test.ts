import { describe, expect, it } from 'vitest';
import { encodeBlueprintFileBrowser, FactorioDataService, importBlueprint, planRepeatedUnitConversion, type FactorioData } from 'clock-generator/browser';
import { Option } from 'clock-generator/light';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { createDefaultConfig } from './configForm/formData';
import { applyPaste } from './pastePreview';
import mock from './test-fixtures/copy-output-stub.json';

const data: FactorioData = JSON.parse(factorioData);
FactorioDataService.initialize(data);
const item = { name: 'iron-gear-wheel', quality: 'normal' as const };
const research = {
    profile: 'Mock', template: 'no-research' as const,
    bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 3, recipes: {} },
};
const selections = { target: true, machines: true, inserters: true, belts: true, chests: true, drills: true };
const setpoint = { item, copies: 1, items_per_second: 1 };

function walk(copies: number, shared = false) {
    const entities = Array.from({ length: copies }, (_, index) => mock.blueprint.entities.map(entity => ({
        ...entity, entity_number: entity.entity_number + index * 9, position: { ...entity.position, x: entity.position.x + index * 10 },
    }))).flat();
    if (shared) {
        for (let i = 0; i < copies - 1; i++) {
            for (let x = 2.5; x < 9.5; x++) {
                entities.push({ ...mock.blueprint.entities[8], entity_number: entities.length + 1, position: { x: x + i * 10, y: 4.5 } });
            }
        }
    }
    const blueprint = { ...mock.blueprint, item: 'blueprint' as const, icons: [], wires: [], entities };
    const text = encodeBlueprintFileBrowser({ blueprint } as Parameters<typeof encodeBlueprintFileBrowser>[0]);
    const build = importBlueprint(text, { research, answers: {}, setpoint }, data);
    if (build.kind !== 'build' || build.output_lines == null || !('drops' in build.output_lines)) throw new Error('The mock must import a graph.');
    return { build, lines: build.output_lines };
}

describe('pasted side loads into separate outlets', () => {
    it('keeps the walked four-tile stub on Apply', () => {
        const { build, lines } = walk(1);
        expect(build.inserters[0].sink).toMatchObject({ drop_capture: { status: 'side-loaded', tiles: 4 } });
        expect(lines).toMatchObject({
            drops: [{ entity: 2, inserter: 1, copy: 1, line: '3/1', spot: 128 }],
            side_loads: [{ sender: '6/2', receiver: '8/1', side: 'upstream' }, { sender: '6/1', receiver: '8/1', side: 'downstream' }],
            fallbacks: [],
        });
        const form = applyPaste(createDefaultConfig(), { ...build, guidance: Option.none, suggested_target: Option.none },
            selections, setpoint, { research: build.research, copy_offset: null });
        expect(form.output_lines).toEqual(lines);
    });

    it.each([
        [3, 3, [1, 1, 1], [1, 2, 3]],
        [4, 2, [1, 2, 1, 2], [1, 1, 2, 2]],
    ])('maps %i walked stubs to a split of %i and keeps all physical lines on Apply', (count, split, inserters, copies) => {
        const { build, lines } = walk(count);
        const plan = planRepeatedUnitConversion({
            machines: build.machines, inserters: build.inserters, belts: build.belts, chests: build.chests,
            setpoint, output_lines: lines,
        }, { split });
        if (plan.kind !== 'available') throw new Error(plan.reason.message);
        const { candidate } = plan;
        const form = applyPaste(createDefaultConfig(), {
            ...build, ...candidate, guidance: Option.none, suggested_target: Option.none, chests: candidate.chests ?? [], drills: candidate.drills?.configs ?? [],
            output_lines: candidate.output_lines ?? null,
        }, selections, candidate.setpoint, { research: build.research, copy_offset: candidate.setpoint.copy_offset ?? null }, 'complete-candidate');
        expect(form.output_lines).toEqual({
            ...lines, copies: split,
            drops: lines.drops.map((drop, i) => ({ ...drop, inserter: inserters[i], copy: copies[i] })),
            terminal_lanes: lines.terminal_lanes.map(lane => ({ ...lane, belt: inserters[lane.belt - 1] })),
        });
    });
});

it('keeps the whole walked graph when the stubs feed one outlet', () => {
    const { build, lines } = walk(3, true);
    expect(lines.drops).toHaveLength(3);
    expect(lines.terminal_lanes.map(lane => lane.line)).toEqual(['drain/27/1', 'drain/27/2']);
    expect(planRepeatedUnitConversion({
        machines: build.machines, inserters: build.inserters, belts: build.belts, chests: build.chests,
        setpoint, output_lines: lines,
    })).toMatchObject({ kind: 'unavailable', reason: { code: 'output-lines-not-splittable' } });
    const form = applyPaste(createDefaultConfig(), { ...build, guidance: Option.none, suggested_target: Option.none }, selections, setpoint,
        { research: build.research, copy_offset: null });
    expect(form.output_lines).toEqual(lines);
});
