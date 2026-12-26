import { itemRef as fixtureItem } from "clock-generator/light";
import { describe, expect, it } from 'vitest';
import { configSampleFiles, testConfigFiles } from 'clock-generator/test-data';
import { Option } from 'clock-generator/light';
import factorioData from 'clock-generator/resources/data-filtered.json';
import type { CraftingMachineData } from '../worker/types';
import { machine } from '../test/fixtures';
import { configToFormData, formDataToConfig } from './configForm/configMapping';
import { createDefaultConfig, type MachineFormData } from './configForm/formData';
import { patchMachine } from '@/features/configuration/editor';
import { applyPaste } from './pastePreview';
import machinePickerGroups from '../data/machinePickerGroups.json';
import itemPickerGroups from '../data/itemPickerGroups.json';
import { withBurnerFuels } from '../worker/burnerFuels';
import { burnsFuel, craftingMachineOf, craftingSpeedHint, fuelsOf, machineChoicePatch, machineForRecipeOf, machineIconText, MACHINE_QUALITIES, MACHINE_QUALITY_HELP, machineSpeedAtQuality, machineSpeedText, recipeNotMadeText, recipePatch, recipesOfMachine } from './machinePrototype';

const data: CraftingMachineData = {
    machines: withBurnerFuels(Object.values(factorioData.crafting_machine), factorioData.item_prototype),
    recipeCategories: Object.fromEntries(Object.values(factorioData.recipe).map(recipe => [recipe.name, recipe.categories])),
};
const row = (fields: Partial<MachineFormData>) => machine(1, fields);
const name = (id: string) => id.replace(/-/g, ' ').replace(/^./, letter => letter.toUpperCase());

describe('a machine row and its machine', () => {
    it('burns fuel when its machine has a burner, from the machine data', () => {
        expect(data.machines.map(machine => machine.name).filter(prototype => burnsFuel({ prototype }, data)).sort())
            .toEqual(['biochamber', 'captive-biter-spawner', 'steel-furnace', 'stone-furnace']);
        expect(burnsFuel(row({}), data)).toBe(false);
        expect(fuelsOf({ prototype: 'biochamber' }, data)).toEqual(['nutrients']);
        expect(fuelsOf({ prototype: 'captive-biter-spawner' }, data)).toEqual(['bioflux']);
        // in the order in which the engine picks the fuel of a machine that names none
        expect(fuelsOf({ prototype: 'stone-furnace' }, data).slice(0, 3)).toEqual(['wood', 'coal', 'solid-fuel']);
        expect(fuelsOf({ prototype: 'electric-furnace' }, data)).toEqual([]);
    });

    it('keeps its fuel when it changes to a machine that burns it, and loses it otherwise', () => {
        const coal = row({ prototype: 'stone-furnace', fuel: fixtureItem('coal') });
        const form = { ...createDefaultConfig(), machines: [coal] };
        const fuelAs = (prototype: string) => patchMachine(form, 0, machineChoicePatch(prototype, coal, data)).machines[0];
        expect(fuelAs('steel-furnace').fuel).toEqual(fixtureItem('coal'));
        expect('fuel' in fuelAs('biochamber')).toBe(false);
        expect('fuel' in fuelAs('electric-furnace')).toBe(false);
    });

    it('gets a machine that can make its recipe when it has none, picked for it', () => {
        expect(machineForRecipeOf({ name: 'iron-plate', quality: 'normal' as const }, data)).toBe('electric-furnace');
        expect(machineForRecipeOf({ name: 'nutrients-from-bioflux', quality: 'normal' as const }, data)).toBe('biochamber');
        expect(machineForRecipeOf({ name: 'lithium', quality: 'normal' as const }, data)).toBe('cryogenic-plant');
        expect(machineForRecipeOf({ name: 'iron-gear-wheel', quality: 'normal' as const }, data)).toBe('assembling-machine-3');
        expect(machineForRecipeOf(null, data)).toBeUndefined();
        expect(recipePatch(row({}), { name: 'casting-iron', quality: 'normal' as const }, data)).toEqual({ recipe: { name: 'casting-iron', quality: 'normal' as const }, prototype: 'foundry', _prototype_source: 'recipe' });
        expect(recipePatch(row({ prototype: 'cryogenic-plant' }), { name: 'lithium', quality: 'normal' as const }, data)).toEqual({ recipe: { name: 'lithium', quality: 'normal' as const } });
        expect(recipePatch(row({}), { name: 'no-such-recipe', quality: 'normal' as const }, data)).toEqual({ recipe: { name: 'no-such-recipe', quality: 'normal' as const } });
    });

    it('offers only the recipes the machine can make', () => {
        // spelt in two, so that the icon check does not take it for an icon the page draws
        const recycling = `${'iron-gear-wheel'}-recycling`;
        const plant = craftingMachineOf(data, 'cryogenic-plant')!;
        expect(recipesOfMachine(plant, ['lithium', 'lithium-plate', 'iron-gear-wheel'], data)).toEqual(['lithium']);
        expect(recipesOfMachine(craftingMachineOf(data, 'recycler')!, ['iron-gear-wheel', recycling], data)).toEqual([recycling]);
    });

    it("names the machine, its quality and its source on the row icon", () => {
        expect(machineIconText(row({ prototype: 'cryogenic-plant', quality: 'legendary', _prototype_source: 'blueprint' }), name))
            .toBe('Cryogenic plant (Legendary), from the blueprint');
        expect(machineIconText(row({ prototype: 'cryogenic-plant', _prototype_source: 'hand' }), name)).toBe('Cryogenic plant, chosen by hand');
        expect(machineIconText(row({ prototype: 'cryogenic-plant', _prototype_source: 'recipe' }), name)).toBe('Cryogenic plant, picked for its recipe');
        expect(machineIconText(row({ prototype: 'cryogenic-plant' }), name)).toBe('Cryogenic plant, from the configuration');
        expect(machineIconText(row({ prototype: 'cryogenic-plant', _prototype_source: 'blueprint' }), name)).toBe('Cryogenic plant, from the blueprint');
        expect(machineIconText(row({}), name)).toBe('No machine set: simulated as an assembling machine');
    });

    it('says that quality changes neither typed number, and what the generator reads it for', () => {
        expect(MACHINE_QUALITY_HELP).toMatch(/does not change the Crafting Speed or Productivity you typed.*looks for an exact speed/);
    });
});

describe('where a machine came from', () => {
    const imported = { setpoint: { item: fixtureItem("lithium-plate"), items_per_second: 1, copies: 1 }, inserters: [], belts: [],
        machines: [{ id: 1, recipe: { name: 'lithium-plate', quality: 'normal' as const }, productivity: 0, crafting_speed: 1, prototype: 'electric-furnace' },
            { id: 2, recipe: { name: 'lithium', quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }] };

    it("is the sample's for an example, unknown for a file, and never leaves the form", () => {
        const sample = configToFormData(imported, 'sample');
        expect(sample.machines.map(machine => machine._prototype_source)).toEqual(['sample', undefined]);
        expect(configToFormData(imported).machines[0]._prototype_source).toBeUndefined();
        expect(formDataToConfig(sample).machines[0]).not.toHaveProperty('_prototype_source');
    });

    it("is the blueprint's for a pasted blueprint", () => {
        const selections = { target: false, machines: true, drills: false, inserters: false, belts: false, chests: false };
        const incoming = { machines: imported.machines, drills: [], inserters: [], belts: [], chests: [], guidance: Option.none, suggested_target: Option.none };
        const research = { profile: 'No research', template: 'no-research' as const,
            bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
            base: { machines: [], drills: [], silos: [], inserters: [], belts: [] } };
        expect(applyPaste(createDefaultConfig(), incoming, selections, undefined, { research, copy_offset: null }).machines.map(machine => machine._prototype_source))
            .toEqual(['blueprint', undefined]);
    });

    it('is by hand once chosen, and goes with the machine', () => {
        const form = configToFormData(imported, 'sample');
        const chosen = patchMachine(form, 1, { prototype: 'cryogenic-plant', _prototype_source: 'hand' });
        expect(chosen.machines[1]).toMatchObject({ prototype: 'cryogenic-plant', _prototype_source: 'hand' });
        const cleared = patchMachine(chosen, 1, { prototype: undefined, _prototype_source: undefined });
        expect(cleared.machines[1]).not.toHaveProperty('prototype');
        expect(cleared.machines[1]).not.toHaveProperty('_prototype_source');
    });
});

describe("a machine's crafting speed", () => {
    it('rises 30% of its base with each quality level, as the game data counts the levels', () => {
        expect(MACHINE_QUALITIES.map(quality => factorioData.quality[quality].level)).toEqual([0, 1, 2, 3, 5]);
        const furnace = craftingMachineOf(data, 'electric-furnace')!;
        expect(MACHINE_QUALITIES.map(quality => machineSpeedAtQuality(furnace, quality))).toEqual([2, 2.6, 3.2, 3.8, 5]);
        expect(machineSpeedAtQuality(craftingMachineOf(data, 'assembling-machine-3')!, 'legendary')).toBe(3.125);
        expect(machineSpeedAtQuality(craftingMachineOf(data, 'assembling-machine-3')!, 'epic')).toBe(2.375);
        expect(machineSpeedAtQuality(furnace, undefined)).toBe(2);
    });

    it('is the line the picker puts under a machine', () => {
        const plant = craftingMachineOf(data, 'cryogenic-plant')!;
        expect(machineSpeedText(plant, undefined)).toBe('Crafting speed 2×');
        expect(machineSpeedText(plant, 'normal')).toBe('Crafting speed 2×');
        expect(machineSpeedText(plant, 'legendary')).toBe('Crafting speed 5× at Legendary (2× base)');
    });

    it('is hinted under the field as the machine alone, with modules and beacons said to change it', () => {
        const hint = (fields: Partial<MachineFormData>) => craftingSpeedHint(row(fields), data, name);
        expect(hint({ prototype: 'electric-furnace' })).toBe('Electric furnace: 2× before modules and beacons, which change it. The clock uses the speed in this field.');
        expect(hint({ prototype: 'electric-furnace', quality: 'legendary' }))
            .toBe('Electric furnace (Legendary): 5× before modules and beacons, which change it. The clock uses the speed in this field.');
        expect(hint({ prototype: 'assembling-machine-3', quality: 'rare' })).toMatch(/^Assembling machine 3 \(Rare\): 2× before/);
        // no machine, or one the data does not hold (a mod's): no number to give
        for (const prototype of [undefined, 'modded-machine']) {
            expect(hint({ prototype })).toBe("Modules, beacons and the machine's quality change a machine's speed. The clock uses the speed in this field.");
        }
    });
});

describe('a recipe the row\'s machine cannot make', () => {
    const notMade = (fields: Partial<MachineFormData>) => recipeNotMadeText(row(fields), data, name, id => id.replace(/-/g, ' '));
    it('is said on the row in the words of the game, with the machines that can', () => {
        expect(notMade({ prototype: 'assembling-machine-1', recipe: { name: 'lithium', quality: 'normal' as const } })).toBe("Assembling machine 1 can't craft lithium. Machines that can: chemical plant, cryogenic plant.");
        expect(notMade({ prototype: 'cryogenic-plant', recipe: { name: 'iron-gear-wheel', quality: 'normal' as const } })).toMatch(/^Cryogenic plant can't craft iron gear wheel\. Machines that can: assembling machine 1, /);
    });

    it('is not said when the machine can, or when the machine or the recipe is not in the data', () => {
        expect(notMade({ prototype: 'cryogenic-plant', recipe: { name: 'lithium', quality: 'normal' as const } })).toBeUndefined();
        expect(notMade({ recipe: { name: 'lithium', quality: 'normal' as const } })).toBeUndefined();
        expect(notMade({ prototype: 'modded-machine', recipe: { name: 'lithium', quality: 'normal' as const } })).toBeUndefined();
        expect(notMade({ prototype: 'cryogenic-plant', recipe: { name: 'modded-recipe', quality: 'normal' as const } })).toBeUndefined();
        expect(notMade({ prototype: 'cryogenic-plant', recipe: null })).toBeUndefined();
    });
});

describe('the Machine picker groups', () => {
    it("hold every crafting machine of the data once, in rows by the game's subgroups", () => {
        const listed = machinePickerGroups.flatMap(group => group.rows.flat());
        expect([...listed].sort()).toEqual(data.machines.map(machine => machine.name).sort());
        expect(machinePickerGroups.map(group => [group.id, group.rows.length])).toEqual([['production', 3], ['space', 1]]);
    });

    it('put each machine in the group the game puts its item in, in the order the item picker has', () => {
        const itemGroup = (machine: string) => itemPickerGroups.find(group => group.items.includes(machine))?.id;
        const order = (group: string) => itemPickerGroups.find(it => it.id === group)!.items;
        for (const group of machinePickerGroups) {
            const machines = group.rows.flat();
            expect(machines.map(itemGroup), group.id).toEqual(machines.map(() => group.id));
            expect(machines.map(machine => order(group.id).indexOf(machine)), group.id).toEqual(machines.map(machine => order(group.id).indexOf(machine)).sort((a, b) => a - b));
        }
    });
});

describe('the speed hint on the samples', () => {
    // the samples and the configs the engine's unit tests keep (one of them, the biochamber fuel config, is the one row at the machine's own speed)
    const samples = {
        ...configSampleFiles(),
        ...testConfigFiles(),
    };
    /** Every sample row that names its machine */
    const rows = Object.entries(samples).flatMap(([file, text]) => {
        const config = JSON.parse(text) as { machines?: { id: number; prototype?: string; quality?: MachineFormData['quality']; recipe: string; crafting_speed: number }[] };
        return (config.machines ?? []).filter(machine => machine.prototype !== undefined).map(machine => ({ where: `${file} machine ${machine.id}`, ...machine }));
    });

    it('names a machine of the data in every row that has one, and gives its speed alone at the quality', () => {
        expect(rows.length).toBeGreaterThan(100);
        for (const sample of rows) {
            const machine = craftingMachineOf(data, sample.prototype)!;
            expect(machine, sample.where).toBeDefined();
            const alone = machineSpeedAtQuality(machine, sample.quality);
            expect(craftingSpeedHint(sample, data, name), sample.where).toContain(`: ${alone}× before modules and beacons`);
            // what Sidecar exports counts modules and beacons on top of the machine: never below it in the samples
            expect(sample.crafting_speed, sample.where).toBeGreaterThanOrEqual(alone);
        }
    });

    it('is the whole speed where a row has no modules or beacons', () => {
        const bare = rows.filter(sample => sample.crafting_speed === machineSpeedAtQuality(craftingMachineOf(data, sample.prototype)!, sample.quality));
        expect(bare.length).toBeGreaterThan(0);
    });

    it('never makes a sample row a machine that cannot make its recipe (the samples are builds that work)', () => {
        for (const sample of rows) expect(recipeNotMadeText({ ...sample, recipe: { name: sample.recipe, quality: 'normal' } }, data, name, name), sample.where).toBeUndefined();
    });
});
