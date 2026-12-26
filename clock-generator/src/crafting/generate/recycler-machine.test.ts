import { PartScenario } from '../../../tests/core/part-scenario';
import { CraftingStatus } from '../../../tests/state/phase-codes';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { Entity } from '../../entities';
import {describe, expect, it} from 'vitest';
import {ConfigSchema, type Config} from '../../config/schema';
import {assertInserterCoverage, validateInserterCoverage} from '../../config/inserter-coverage-validator';
import {directMachineInsertionLimit} from '../../entities/drill/mining-drill-ext';
import {OutputCyclePlan} from '../sequence/cycle/output-cycle';
import {TargetProductionRate} from './target-production-rate';
import {fraction} from '../../data-types/fraction';
import {computeMachineTargetRates} from './machine-target-rates';
import {assertOutputTransferGenerationSupported} from '../../config/output-transfer-generation';
import { itemRef, sameItem } from '../../data/item-ref';

function cell(): Config {
    return ConfigSchema.parse({
        setpoint: {item: { name: "supercapacitor", quality: "normal" }, items_per_second: 0.1, copies: 1},
        machines: [
            {id: 1, recipe: { name: 'processing-unit-recycling', quality: 'normal' as const }, prototype: 'recycler', crafting_speed: 1, productivity: 0, result_target: {type: 'machine', id: 2}},
            {id: 2, recipe: { name: 'supercapacitor', quality: 'normal' as const }, prototype: 'electromagnetic-plant', crafting_speed: 1, productivity: 50},
        ], belts: [],
        chests: [{id: 1, type: 'infinity-chest', item_filter: [{item_name: { name: "processing-unit", quality: "normal" }, request_count: 100}]},
            {id: 2, type: 'infinity-chest', remove_unfiltered_items: true},
            {id: 3, type: 'infinity-chest', item_filter: ['holmium-plate', 'superconductor', 'battery'].map(name => ({item_name: itemRef(name), request_count: 100}))}],
        inserters: [
            {id: 1, source: {type: 'chest', id: 1}, sink: {type: 'machine', id: 1}, filters: [{ name: "processing-unit", quality: "normal" }]},
            {id: 2, source: {type: 'machine', id: 1}, sink: {type: 'chest', id: 2}, filters: [{ name: "advanced-circuit", quality: "normal" }]},
            {id: 3, source: {type: 'chest', id: 3}, sink: {type: 'machine', id: 2}, filters: [{ name: "holmium-plate", quality: "normal" }, { name: "superconductor", quality: "normal" }, { name: "battery", quality: "normal" }]},
            {id: 4, source: {type: 'machine', id: 2}, sink: {type: 'chest', id: 2}, filters: [{ name: "supercapacitor", quality: "normal" }]},
        ],
    }) as Config;
}

describe('a recycler placing results into a machine', () => {
    it('covers direct supplies and still needs its rejected result removed', () => {
        const config = cell();
        expect(() => assertInserterCoverage(config)).not.toThrow();
        config.inserters = config.inserters.filter(inserter => inserter.id !== 2);
        expect(validateInserterCoverage(config)).toMatchObject([{kind: 'missing_output_inserter', machine_id: 1, item_name: { name: "advanced-circuit", quality: "normal" }}]);
    });
    it('fills to the shared drill stop, keeps rejected results, and resumes once room returns', () => {
        const config = cell(); config.inserters = config.inserters.filter(inserter => inserter.id === 1);
        const [source, target] = createEntityRegistryFromConfig(config).getAll().filter(Entity.isMachine);
        const item = source.outputs[0].ingredient.item, limit = directMachineInsertionLimit(item, target);
        const probe = new PartScenario(config);
        probe.advance(10_000);
        const first = probe.machine('machine:1', [itemRef('advanced-circuit')]);
        const stock = probe.machine('machine:2', [item.name, itemRef('advanced-circuit')]);
        probe.advance(100);
        const stopped = probe.machine('machine:1');
        probe.write({remove: {machine:'machine:2', item: item.name, quantity: 20}});
        probe.advance(120);
        const resumed = probe.machine('machine:1'), after = probe.machine('machine:2', [item.name]);
        probe.run();
        expect(stock().inventory.get(item.name)).toBe(limit);
        expect(limit).toBeGreaterThan(target.inputs.getOrThrow(item.name).automated_insertion_limit.quantity);
        expect(stock().inventory.get(itemRef('advanced-circuit'))).toBe(0);
        expect(first().inventory.get(itemRef('advanced-circuit'))).toBeGreaterThan(0);
        expect(first().status).toBe(CraftingStatus.FULL_OUTPUT);
        expect(stopped().crafts).toBe(first().crafts);
        expect(resumed().crafts).toBeGreaterThan(first().crafts);
        expect(after().inventory.get(item.name)).toBe(limit);
    });
    it('plans the recycler feed and target rate from the circuits its target needs', () => {
        const config = cell(), registry = createEntityRegistryFromConfig(config);
        const cycle = OutputCyclePlan.create(TargetProductionRate.fromConfig(config.setpoint), registry, config, fraction(1));
        const feed = [...cycle.entity_transfer_map.values()].find(entry => entry.entity.entity_id.number === 1)!;
        const output = [...cycle.entity_transfer_map.values()].find(entry => entry.entity.entity_id.number === 4)!;
        expect(feed.total_transfer_count.toDecimal() / output.total_transfer_count.toDecimal()).toBeCloseTo(4 / 5 / 1.5);
        const rates = computeMachineTargetRates(config).find(rate => rate.machine_id === 1)!;
        expect(rates.output_rate_per_second).toBeCloseTo(0.1 / 1.5 * 4);
        expect(rates.outputs.map(output => output.item_name)).toEqual([{ name: "electronic-circuit", quality: "normal" }, { name: "advanced-circuit", quality: "normal" }]);
        expect(rates.outputs[0].rate_per_second).toBe(rates.output_rate_per_second);
        expect(rates.outputs[1].rate_per_second).toBeCloseTo(rates.output_rate_per_second / 10);
    });
    it('prepares the downstream build without trapping an unused result in the recycler', () => {
        const probe = new PartScenario(cell());
        probe.write({prepare:{}});
        const source = probe.machine('machine:1'), target = probe.machine('machine:2');
        probe.run();
        expect([source().status, target().status]).toEqual([CraftingStatus.FULL_OUTPUT, CraftingStatus.FULL_OUTPUT]);
    });
    it('refuses missing and self targets while preserving a physical target accepting no results', () => {
        const config = cell();
        const withTarget = (id: number) => ({...config, machines: config.machines.map(machine => machine.id === 1 ? {...machine, result_target: {type: 'machine', id}} : machine)});
        expect(() => ConfigSchema.parse(withTarget(99))).toThrow('which is not in the config');
        expect(() => ConfigSchema.parse(withTarget(1))).toThrow('cannot place its results into itself');
        const rejected = ConfigSchema.parse({...config, machines: config.machines.map(machine => machine.id === 2 ? {...machine, recipe: { name: 'iron-plate', quality: "normal" }} : machine)}) as Config;
        expect(() => assertOutputTransferGenerationSupported(rejected)).toThrow('takes none');
    });
    it('refuses a target that needs several of the results until their demands can be planned together', () => {
        const config = cell();
        config.machines[1] = {...config.machines[1], recipe: { name: 'processing-unit', quality: 'normal' as const }};
        expect(() => ConfigSchema.parse(config)).not.toThrow();
        expect(() => assertOutputTransferGenerationSupported(config)).toThrow('takes more than one of those results');
    });
    it('refuses competing input sources rather than counting their supplies twice', () => {
        const config = cell();
        config.inserters.push({id: 5, source: {type: 'chest', id: 1}, sink: {type: 'machine', id: 2}, filters: [{ name: "electronic-circuit", quality: "normal" }]});
        config.chests![0] = {...config.chests![0], item_filter: [{item_name: { name: "electronic-circuit", quality: "normal" }, request_count: 100}]} as never;
        expect(() => createEntityRegistryFromConfig(config)).toThrow('and another source');
    });
    it('keeps zero-accepted placement idle while real inserters remove every result and resume after a full chest', () => {
        // A simulator conservation check, not a claim that this layout can be planned or is verified in the game.
        const config = cell();
        config.machines[1] = {...config.machines[1], recipe: { name: 'iron-plate', quality: 'normal' as const }, prototype: 'electric-furnace', productivity: 0};
        config.chests!.push({id: 4, type: 'car', slot_filters: Array.from({length: 80}, (_, index) =>
            index === 0 ? {slot: 1, item: itemRef('electronic-circuit')} : index === 1 ? {slot: 2, item: itemRef('advanced-circuit')} : {slot: index + 1, blocked: true})});
        config.inserters = [config.inserters[0],
            {id: 2, source: {type: 'machine', id: 1}, sink: {type: 'chest', id: 4}, filters: [{ name: "advanced-circuit", quality: "normal" }]},
            {id: 5, source: {type: 'machine', id: 1}, sink: {type: 'chest', id: 4}, filters: [{ name: "electronic-circuit", quality: "normal" }]}];
        expect(() => assertOutputTransferGenerationSupported(config)).toThrow('takes none');
        const outputs = createEntityRegistryFromConfig(config).getAll().filter(Entity.isMachine)[0].outputs;
        const items = outputs.map(o => o.item_name);
        const probe = new PartScenario(config);
        probe.advance(10_000);
        const source = probe.machine('machine:1', items), target = probe.machine('machine:2', items);
        const chest = items.map(item => probe.quantity('chest:4', item));
        const hands = config.inserters.map((ins, i) => probe.hand(`inserter:${ins.id ?? i+1}`));
        probe.advance(100);
        const stopped = probe.machine('machine:1');
        probe.write({container_take:{container:'chest:4',item:{ name: "electronic-circuit", quality: "normal" },quantity:100}});
        probe.advance(500);
        const resumed = probe.machine('machine:1');
        probe.run();
        expect(source().status).toBe(CraftingStatus.FULL_OUTPUT);
        expect(target().inventory.get(itemRef('electronic-circuit'))).toBe(0);
        expect(target().inventory.get(itemRef('advanced-circuit'))).toBe(0);
        // the last craft waits finished, with its bar full, and counts when its results have room
        expect(source().progress).toBe(1);
        expect(source().finished).toBe(source().crafts);
        expect(source().started).toBe(source().finished + 1);
        outputs.forEach((output, i) => {
            const held = hands.reduce((sum, read) => sum + (sameItem(read().item, output.item_name) ? read().quantity : 0), 0);
            expect(source().inventory.get(output.item_name)! + chest[i]() + held).toBe(Math.floor(source().finished * output.amount_per_craft.toDecimal()));
        });
        expect(stopped().crafts).toBe(source().crafts);
        expect(resumed().crafts).toBeGreaterThan(source().crafts);
    });
    it('conserves both correlated results in the simulator when one target consumes both, while planning stays refused', () => {
        const config = cell(); config.machines[1] = {...config.machines[1], recipe: { name: 'processing-unit', quality: 'normal' as const }};
        config.inserters = [config.inserters[0]];
        expect(() => assertOutputTransferGenerationSupported(config)).toThrow('takes more than one');
        const [placer, sink] = createEntityRegistryFromConfig(config).getAll().filter(Entity.isMachine);
        const items = placer.outputs.map(o => o.item_name);
        const probe = new PartScenario(config);
        probe.advance(10_000);
        const source = probe.machine('machine:1', items), target = probe.machine('machine:2', items);
        probe.advance(100);
        const stopped = probe.machine('machine:1');
        probe.write({remove: {machine:'machine:2',item:{ name: "processing-unit", quality: "normal" },quantity: 20}});
        probe.advance(1_000);
        const resumed = probe.machine('machine:1');
        probe.run();
        expect(target().crafts).toBeGreaterThan(0);
        expect(source().status).toBe(CraftingStatus.FULL_OUTPUT);
        // the last craft waits finished, with its bar full, and counts when its results have room
        expect(source().progress).toBe(1);
        expect(source().finished).toBe(source().crafts);
        expect(source().started).toBe(source().finished + 1);
        for (const output of placer.outputs) {
            const item = output.item_name;
            const consumed = target().started * sink.inputs.getOrThrow(item).ingredient.amount;
            expect(source().inventory.get(item)! + target().inventory.get(item)! + consumed).toBe(Math.floor(source().finished * output.amount_per_craft.toDecimal()));
            expect(target().inventory.get(item)!).toBeLessThanOrEqual(directMachineInsertionLimit(output.ingredient.item, sink));
        }
        expect(stopped().crafts).toBe(source().crafts);
        expect(resumed().crafts).toBeGreaterThan(source().crafts);
    });
});
