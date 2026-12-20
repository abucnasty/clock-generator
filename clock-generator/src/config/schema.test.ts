import { describe, expect, it } from 'vitest';
import { ConfigSchema } from './schema';
import { MachineConfigurationSchema } from './schema-entities';
import { itemRef } from '../data/item-ref';

/**
 * Two gear assemblers take plates from belt 1 and drop gears onto belt 2: `output` the lanes of belt 2, `drops` the
 * `drop` of each output inserter (none where it is undefined)
 */
const gears = (output: unknown[], drops: (Record<string, number> | undefined)[] = [undefined, undefined]) => ({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 10, copies: 1 },
    machines: [1, 2].map(id => ({ id, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1000 })),
    belts: [
        { id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 4 }] },
        { id: 2, type: 'turbo-transport-belt', lanes: output },
    ],
    inserters: [1, 2].flatMap(id => [
        { id: 2 * id - 1, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id } },
        { id: 2 * id, source: { type: 'machine', id }, sink: { type: 'belt', id: 2, ...(drops[id - 1] === undefined ? {} : { drop: drops[id - 1] }) } },
    ]),
});

const lane = (name: string) => ({ ingredient: name === '' ? null : itemRef(name), stack_size: 4 });
const itemBuild = (item: unknown, first_lane: object = { ingredient: null }) => ({
    setpoint: { item, items_per_second: 1, copies: 1 },
    machines: [],
    inserters: [],
    belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ stack_size: 4, ...first_lane }, { stack_size: 4, ingredient: null }] }],
});

describe('format 2 items', () => {
    it('defaults missing quality to normal and writes it explicitly', () => {
        const build = ConfigSchema.parse(itemBuild({ name: 'iron-plate' }, { ingredient: { name: 'iron-plate' } }));
        const normal_plate = { name: 'iron-plate', quality: 'normal' };
        expect(build.setpoint.item).toEqual(normal_plate);
        expect(JSON.parse(JSON.stringify(build)).belts[0].lanes[0].ingredient).toEqual(normal_plate);
    });

    it.each(['iron-ore/uncommon', { name: 'iron-ore/uncommon' }])('refuses %j as an item', value => {
        expect(ConfigSchema.safeParse(itemBuild(value)).success).toBe(false);
        expect(ConfigSchema.safeParse(itemBuild({ name: 'iron-plate' }, { ingredient: value })).success).toBe(false);
    });

    it('uses null for an explicitly or implicitly empty lane', () => {
        const item = { name: 'iron-plate' };
        expect(ConfigSchema.parse(itemBuild(item)).belts[0].lanes[0].ingredient).toBeNull();
        expect(ConfigSchema.parse(itemBuild(item, {})).belts[0].lanes[0].ingredient).toBeNull();
        expect(ConfigSchema.safeParse(itemBuild(item, { ingredient: '' })).success).toBe(false);
    });

    it('accepts an item and refuses a non-normal fluid or a recipe-only name', () => {
        expect(ConfigSchema.safeParse(itemBuild({ name: 'jelly', quality: 'normal' })).success).toBe(true);
        expect(messagesOf(itemBuild({ name: 'molten-iron', quality: 'uncommon' })))
            .toContain('Fluid "Molten iron" has no quality; use normal.');
        const recipe = ConfigSchema.safeParse(itemBuild({ name: 'iron-ore-melting', quality: 'normal' }));
        expect(recipe.error?.issues).toContainEqual(expect.objectContaining({
            path: ['setpoint', 'item'],
            params: expect.objectContaining({ reason: { code: 'not-an-item-or-fluid', name: 'iron-ore-melting' } }),
        }));
    });
});

const messagesOf = (input: unknown): string[] => {
    const parsed = ConfigSchema.safeParse(input);
    return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
};

describe('every belt has two lanes', () => {
    it('refuses a belt that lists one lane', () => {
        expect(ConfigSchema.safeParse(gears([lane('iron-gear-wheel')])).success).toBe(false);
        expect(ConfigSchema.safeParse(gears([lane('iron-gear-wheel'), lane('')])).success).toBe(true);
    });
});

describe('a drop that names no lane (an either-lane drop)', () => {
    it('parses on a belt that lists its item on lane 1 and leaves lane 2 empty', () => {
        const parsed = ConfigSchema.parse(gears([lane('iron-gear-wheel'), lane('')], [{ position: 3 }, { position: 6 }]));
        const sink = parsed.inserters[1].sink;
        expect(sink.type === 'belt' && sink.drop).toEqual({ position: 3 });
    });

    it('refuses a belt where one drop names a lane and another does not', () => {
        expect(messagesOf(gears([lane('iron-gear-wheel'), lane('')], [{ lane: 1, position: 3 }, { position: 6 }])))
            .toEqual(['Give every drop onto belt 2 a lane, or none.']);
    });

    it('refuses an either-lane belt that lists an item on lane 2', () => {
        const message = 'A belt whose drops name no lane lists its item on lane 1 and leaves lane 2 empty.';
        expect(messagesOf(gears([lane(''), lane('iron-gear-wheel')], [{ position: 3 }, { position: 6 }]))).toEqual([message]);
        expect(messagesOf(gears([lane('iron-gear-wheel'), lane('iron-gear-wheel')], [{ position: 3 }, { position: 6 }]))).toEqual([message]);
    });

    it('reads the front ends and the drops beyond them on lane 1', () => {
        const end = (position: number) => position + 179 / 256;
        const messages = messagesOf(gears([lane('iron-gear-wheel'), lane('')],
            [{ position: 3, front_end_position: end(3) }, { position: 4, front_end_position: end(4) }]));
        expect(messages).toEqual(['Lane 1 of belt 2 has conflicting front end positions.', 'The drop is beyond the end of lane 1 of belt 2.']);
    });

    it('keeps reading a drop that names its lane on a belt of two items as before', () => {
        expect(messagesOf(gears([lane('iron-gear-wheel'), lane('iron-gear-wheel')], [{ lane: 2, position: 3 }, { lane: 1, position: 6 }]))).toEqual([]);
    });
});

describe("format 2 machine recipes", () => {
    const machine = { id: 1, productivity: 0, crafting_speed: 1 };

    it("reads a qualified recipe and writes the normal default explicitly", () => {
        for (const quality of ["normal", "uncommon"] as const) {
            const recipe = { name: "iron-gear-wheel", ...(quality === "uncommon" && { quality }) };
            expect(MachineConfigurationSchema.parse({ ...machine, recipe }).recipe).toEqual({ name: recipe.name, quality });
        }
    });

    it.each(["iron-gear-wheel", { name: "" }, { name: "iron-gear-wheel/normal" },
        { name: "iron-gear-wheel", quality: "mythic" }, { name: "iron-gear-wheel", extra: true },
    ])("refuses %j as the machine recipe", recipe => {
        expect(MachineConfigurationSchema.safeParse({ ...machine, recipe }).success).toBe(false);
    });

    it.each([{ recipe_quality: "uncommon" }, { use_recipe_quality: true }])("refuses a machine with the removed field %j", legacy => {
        const recipe = { name: "iron-gear-wheel", quality: "uncommon" };
        expect(MachineConfigurationSchema.safeParse({ ...machine, recipe, ...legacy }).success).toBe(false);
    });
});
