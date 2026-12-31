import { describe, expect, it } from 'vitest';
import { itemRef } from 'clock-generator/light';
import type { ImportSpeed } from 'clock-generator/browser';
import type { CraftingMachineData } from '@/worker/types';
import type { EditorEntity, EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { whySlowerThanPeers } from './whySlower';

const names = {
    iconLabel: (name: string) => ({
        'stone-furnace': 'Stone furnace',
        'electric-furnace': 'Electric furnace',
        'assembling-machine-3': 'Assembling machine 3',
        foundry: 'Foundry',
        'electric-mining-drill': 'Electric mining drill',
        'big-mining-drill': 'Big mining drill',
    }[name] ?? name),
};

const crafting_machines = {
    machines: [
        { name: 'stone-furnace', crafting_speed: 1 },
        { name: 'electric-furnace', crafting_speed: 2 },
        { name: 'assembling-machine-3', crafting_speed: 1.25 },
        { name: 'foundry', crafting_speed: 4 },
    ],
    recipeCategories: {},
} as unknown as CraftingMachineData;

interface MachineSpec {
    prototype?: string;
    quality?: string;
    crafting_speed: number;
    productivity?: number;
    stated_speed?: boolean;
    stated_prod?: boolean;
    parts?: Partial<Omit<ImportSpeed, 'list' | 'id'>>;
}

interface DrillSpec {
    prototype?: string;
    quality?: string;
    speed_bonus: number;
    productivity?: number;
    stated_bonus?: boolean;
    stated_prod?: boolean;
    parts?: Partial<Omit<ImportSpeed, 'list' | 'id'>>;
}

function makeMachine(entity_number: number, id: number, spec: MachineSpec): EntityOf<'machine'> {
    return {
        kind: 'machine',
        key: `e:${entity_number}`,
        entity_number,
        id,
        label: `Machine ${id}`,
        prototype: spec.prototype ?? 'electric-furnace',
        quality: spec.quality ?? 'normal',
        placed: { entity_number, name: spec.prototype ?? 'electric-furnace', position: { x: entity_number * 4, y: 0 } },
        stated: {
            ...(spec.stated_speed && { crafting_speed: spec.crafting_speed }),
            ...(spec.stated_prod && { productivity: spec.productivity ?? 0 }),
        },
        row: {
            id,
            _uuid: `m-${id}`,
            prototype: spec.prototype ?? 'electric-furnace',
            quality: (spec.quality ?? 'normal') as 'normal',
            recipe: itemRef('iron-plate'),
            crafting_speed: spec.crafting_speed,
            productivity: spec.productivity ?? 0,
        },
    };
}

function makeDrill(entity_number: number, id: number, spec: DrillSpec): EntityOf<'drill'> {
    return {
        kind: 'drill',
        key: `e:${entity_number}`,
        entity_number,
        id,
        label: `Drill ${id}`,
        prototype: spec.prototype ?? 'big-mining-drill',
        quality: spec.quality ?? 'normal',
        placed: { entity_number, name: spec.prototype ?? 'big-mining-drill', position: { x: entity_number * 4, y: 0 } },
        stated: {
            ...(spec.stated_bonus && { speed_bonus: spec.speed_bonus }),
            ...(spec.stated_prod && { productivity: spec.productivity ?? 0 }),
        },
        row: {
            id,
            _uuid: `d-${id}`,
            type: (spec.prototype ?? 'big-mining-drill') as 'big-mining-drill',
            mined_item_name: itemRef('iron-ore'),
            speed_bonus: spec.speed_bonus,
            productivity: spec.productivity ?? 0,
            target: { type: 'machine', id: 1 },
        },
    };
}

function makeParts(overrides: {
    base_speed?: number;
    speed_modules?: number;
    speed_beacons?: number;
    beacons?: number;
    prod_base?: number;
    prod_own_modules?: number;
    own_modules?: ImportSpeed['own_modules'];
    drill?: boolean;
}): Omit<ImportSpeed, 'list' | 'id'> {
    const speed_mod = overrides.speed_modules ?? 0;
    const speed_b = overrides.speed_beacons ?? 0;
    const prod_base = overrides.prod_base ?? 0;
    const prod_mod = overrides.prod_own_modules ?? 0;
    const bonus = { base: 0, modules: speed_mod, beacons: speed_b, min: -80, total: speed_mod + speed_b };
    return {
        beacons: overrides.beacons ?? 0,
        modules: (overrides.own_modules ?? []).reduce((s, m) => s + m.count, 0),
        productivity: { base: prod_base, modules: prod_mod, own_modules: prod_mod, beacons: 0, research: 0, cap: null },
        ...(overrides.drill
            ? { speed_bonus: bonus }
            : { speed: { ...bonus, base_speed: overrides.base_speed ?? 2, quality_multiplier: 1, quality_speed: overrides.base_speed ?? 2, crafting_speed: overrides.base_speed ?? 2 } }),
        own_modules: overrides.own_modules ?? [],
    };
}

function makeFacts(speed_parts: Record<number, Partial<Omit<ImportSpeed, 'list' | 'id'>>> = {}): BuildFacts {
    return {
        reached_by: new Map(),
        stated_map: new Map(),
        speedPartsOf: (entity: EditorEntity) => (speed_parts[entity.entity_number] as Omit<ImportSpeed, 'list' | 'id'> | undefined) ?? null,
    } as unknown as BuildFacts;
}

const speedMod3 = (count: number) => [{ item: itemRef('speed-module-3'), count, speed: 50, productivity: 0, energy: 70 }];
const prodMod3 = (count: number) => [{ item: itemRef('productivity-module-3'), count, speed: -15, productivity: 10, energy: 80 }];

describe('whySlowerThanPeers', () => {
    // Table: machine and drill x number stated or calculated on one or both x each cause alone and two against each other
    it.each<{
        label: string;
        build: () => { own: EntityOf<'machine' | 'drill'>; peer: EntityOf<'machine' | 'drill'>; facts: BuildFacts };
        expected: string;
    }>([
        {
            label: 'machine: calculated speed, lower base-speed prototype alone',
            build: () => ({
                own: makeMachine(1, 1, { prototype: 'stone-furnace', crafting_speed: 1 }),
                peer: makeMachine(2, 2, { prototype: 'electric-furnace', crafting_speed: 2 }),
                facts: makeFacts({ 1: makeParts({ base_speed: 1 }), 2: makeParts({ base_speed: 2 }) }),
            }),
            expected: 'crafting speed 1× instead of 2× (uses Stone furnace instead of Electric furnace)',
        },
        {
            label: 'machine: calculated speed, lower quality alone',
            build: () => ({
                own: makeMachine(1, 1, { quality: 'normal', crafting_speed: 2 }),
                peer: makeMachine(2, 2, { quality: 'legendary', crafting_speed: 5 }),
                facts: makeFacts({ 1: makeParts({}), 2: makeParts({}) }),
            }),
            expected: 'crafting speed 2× instead of 5× (Normal quality instead of Legendary)',
        },
        {
            label: 'machine: calculated speed, fewer speed modules alone',
            build: () => ({
                own: makeMachine(1, 1, { crafting_speed: 3 }),
                peer: makeMachine(2, 2, { crafting_speed: 4 }),
                facts: makeFacts({
                    1: makeParts({ speed_modules: 50, own_modules: speedMod3(1) }),
                    2: makeParts({ speed_modules: 100, own_modules: speedMod3(2) }),
                }),
            }),
            expected: 'crafting speed 3× instead of 4× (1 speed module instead of 2)',
        },
        {
            label: 'machine: calculated speed, fewer beacons alone',
            build: () => ({
                own: makeMachine(1, 1, { crafting_speed: 57.622 }),
                peer: makeMachine(2, 2, { crafting_speed: 66 }),
                facts: makeFacts({
                    1: makeParts({ beacons: 3, speed_beacons: 2781.1 }),
                    2: makeParts({ beacons: 4, speed_beacons: 3200 }),
                }),
            }),
            expected: 'crafting speed 57.62× instead of 66× (3 beacons instead of 4)',
        },
        {
            label: 'machine: calculated speed, higher quality against missing beacons (only beacons named)',
            build: () => ({
                own: makeMachine(1, 1, { quality: 'rare', crafting_speed: 3.2 }),
                peer: makeMachine(2, 2, { quality: 'normal', crafting_speed: 10 }),
                facts: makeFacts({
                    1: makeParts({ beacons: 0, speed_beacons: 0 }),
                    2: makeParts({ beacons: 4, speed_beacons: 400 }),
                }),
            }),
            expected: 'crafting speed 3.2× instead of 10× (no beacons instead of 4)',
        },
        {
            label: 'machine: speed stated on own only -> number only, no cause',
            build: () => ({
                own: makeMachine(1, 1, { quality: 'normal', crafting_speed: 48, stated_speed: true }),
                peer: makeMachine(2, 2, { quality: 'legendary', crafting_speed: 64 }),
                facts: makeFacts({ 1: makeParts({ beacons: 0, speed_beacons: 0 }), 2: makeParts({ beacons: 4, speed_beacons: 400 }) }),
            }),
            expected: 'crafting speed 48× instead of 64×',
        },
        {
            label: 'machine: speed stated on peer only -> number only, no cause',
            build: () => ({
                own: makeMachine(1, 1, { quality: 'normal', crafting_speed: 48 }),
                peer: makeMachine(2, 2, { quality: 'legendary', crafting_speed: 64, stated_speed: true }),
                facts: makeFacts({ 1: makeParts({ beacons: 0, speed_beacons: 0 }), 2: makeParts({ beacons: 4, speed_beacons: 400 }) }),
            }),
            expected: 'crafting speed 48× instead of 64×',
        },
        {
            label: 'machine: speed stated equal (48), Legendary+50% prod vs Normal+0% prod -> productivity only, never quality',
            build: () => ({
                own: makeMachine(1, 1, { quality: 'normal', crafting_speed: 48, productivity: 0, stated_speed: true }),
                peer: makeMachine(2, 2, { quality: 'legendary', crafting_speed: 48, productivity: 50, stated_speed: true, stated_prod: true }),
                facts: makeFacts({ 1: makeParts({}), 2: makeParts({}) }),
            }),
            expected: 'productivity 0% instead of 50%',
        },
        {
            label: 'machine: calculated productivity, lower base-productivity prototype alone',
            build: () => ({
                own: makeMachine(1, 1, { prototype: 'assembling-machine-3', crafting_speed: 4, productivity: 0, stated_speed: true }),
                peer: makeMachine(2, 2, { prototype: 'foundry', crafting_speed: 4, productivity: 50, stated_speed: true }),
                facts: makeFacts({
                    1: makeParts({ base_speed: 1.25, prod_base: 0 }),
                    2: makeParts({ base_speed: 4, prod_base: 50 }),
                }),
            }),
            expected: 'productivity 0% instead of 50% (uses Assembling machine 3 instead of Foundry)',
        },
        {
            label: 'machine: calculated productivity, fewer productivity modules alone',
            build: () => ({
                own: makeMachine(1, 1, { crafting_speed: 2, productivity: 0, stated_speed: true }),
                peer: makeMachine(2, 2, { crafting_speed: 2, productivity: 20, stated_speed: true }),
                facts: makeFacts({
                    1: makeParts({ prod_own_modules: 0, own_modules: [] }),
                    2: makeParts({ prod_own_modules: 20, own_modules: prodMod3(2) }),
                }),
            }),
            expected: 'productivity 0% instead of 20% (no productivity modules instead of 2)',
        },
        {
            label: 'machine: higher speed against lower productivity -> only lower number (productivity) named',
            build: () => ({
                own: makeMachine(1, 1, { crafting_speed: 2.2, productivity: 0 }),
                peer: makeMachine(2, 2, { crafting_speed: 2, productivity: 30 }),
                facts: makeFacts({
                    1: makeParts({ speed_modules: 50, prod_own_modules: 0, own_modules: speedMod3(1) }),
                    2: makeParts({ speed_modules: -30, prod_own_modules: 30, own_modules: prodMod3(3) }),
                }),
            }),
            expected: 'productivity 0% instead of 30% (no productivity modules instead of 3)',
        },
        {
            label: 'machine: both calculated speed and calculated productivity lower -> both numbers with own causes',
            build: () => ({
                own: makeMachine(1, 1, { quality: 'normal', crafting_speed: 2, productivity: 0 }),
                peer: makeMachine(2, 2, { quality: 'legendary', crafting_speed: 5, productivity: 20 }),
                facts: makeFacts({
                    1: makeParts({ prod_own_modules: 0, own_modules: [] }),
                    2: makeParts({ prod_own_modules: 20, own_modules: prodMod3(2) }),
                }),
            }),
            expected: 'crafting speed 2× instead of 5× (Normal quality instead of Legendary) and productivity 0% instead of 20% (no productivity modules instead of 2)',
        },
        {
            label: 'drill: Normal 0% bonus vs Legendary 100% bonus (stated) -> bonus only, NEVER quality',
            build: () => ({
                own: makeDrill(1, 1, { quality: 'normal', speed_bonus: 0, stated_bonus: true }),
                peer: makeDrill(2, 2, { quality: 'legendary', speed_bonus: 1, stated_bonus: true }),
                facts: makeFacts({ 1: makeParts({ drill: true }), 2: makeParts({ drill: true }) }),
            }),
            expected: 'mining speed bonus 0% instead of 100%',
        },
        {
            label: 'drill: Normal 0% bonus vs Legendary 100% bonus (calculated via speed modules) -> modules, NEVER quality',
            build: () => ({
                own: makeDrill(1, 1, { quality: 'normal', speed_bonus: 0 }),
                peer: makeDrill(2, 2, { quality: 'legendary', speed_bonus: 1 }),
                facts: makeFacts({
                    1: makeParts({ drill: true, speed_modules: 0, own_modules: [] }),
                    2: makeParts({ drill: true, speed_modules: 100, own_modules: speedMod3(2) }),
                }),
            }),
            expected: 'mining speed bonus 0% instead of 100% (no speed modules instead of 2)',
        },
        {
            label: 'drill: calculated bonus, fewer beacons alone',
            build: () => ({
                own: makeDrill(1, 1, { speed_bonus: 0 }),
                peer: makeDrill(2, 2, { speed_bonus: 2 }),
                facts: makeFacts({
                    1: makeParts({ drill: true, beacons: 0, speed_beacons: 0 }),
                    2: makeParts({ drill: true, beacons: 2, speed_beacons: 200 }),
                }),
            }),
            expected: 'mining speed bonus 0% instead of 200% (no beacons instead of 2)',
        },
        {
            label: 'drill: bonus stated on one drill only -> number only, no cause',
            build: () => ({
                own: makeDrill(1, 1, { speed_bonus: 0, stated_bonus: true }),
                peer: makeDrill(2, 2, { speed_bonus: 2 }),
                facts: makeFacts({
                    1: makeParts({ drill: true, beacons: 0, speed_beacons: 0 }),
                    2: makeParts({ drill: true, beacons: 2, speed_beacons: 200 }),
                }),
            }),
            expected: 'mining speed bonus 0% instead of 200%',
        },
        {
            label: 'drill: slower drill prototype with equal bonus -> mining speed with prototype cause',
            build: () => ({
                own: makeDrill(1, 1, { prototype: 'electric-mining-drill', speed_bonus: 0 }),
                peer: makeDrill(2, 2, { prototype: 'big-mining-drill', speed_bonus: 0 }),
                facts: makeFacts({ 1: makeParts({ drill: true }), 2: makeParts({ drill: true }) }),
            }),
            expected: 'mining speed 0.5/s instead of 2.5/s (uses Electric mining drill instead of Big mining drill)',
        },
        {
            label: 'drill: slower drill prototype and lower calculated bonus -> each number with only its own causes',
            build: () => ({
                own: makeDrill(1, 1, { prototype: 'electric-mining-drill', speed_bonus: 0 }),
                peer: makeDrill(2, 2, { prototype: 'big-mining-drill', speed_bonus: 1 }),
                facts: makeFacts({
                    1: makeParts({ drill: true, speed_modules: 0, own_modules: [] }),
                    2: makeParts({ drill: true, speed_modules: 100, own_modules: speedMod3(2) }),
                }),
            }),
            expected: 'mining speed 0.5/s instead of 5/s (uses Electric mining drill instead of Big mining drill) and mining speed bonus 0% instead of 100% (no speed modules instead of 2)',
        },
        {
            label: 'drill: calculated productivity lower (fewer productivity modules), bonus higher -> only productivity named',
            build: () => ({
                own: makeDrill(1, 1, { speed_bonus: 0.2, productivity: 0 }),
                peer: makeDrill(2, 2, { speed_bonus: 0, productivity: 30 }),
                facts: makeFacts({
                    1: makeParts({ drill: true, prod_own_modules: 0, own_modules: [] }),
                    2: makeParts({ drill: true, prod_own_modules: 30, own_modules: prodMod3(3) }),
                }),
            }),
            expected: 'productivity 0% instead of 30% (no productivity modules instead of 3)',
        },
        {
            label: 'drill: productivity stated on peer -> number only, no cause',
            build: () => ({
                own: makeDrill(1, 1, { speed_bonus: 0, productivity: 0 }),
                peer: makeDrill(2, 2, { speed_bonus: 0, productivity: 30, stated_prod: true }),
                facts: makeFacts({
                    1: makeParts({ drill: true, prod_own_modules: 0, own_modules: [] }),
                    2: makeParts({ drill: true, prod_own_modules: 30, own_modules: prodMod3(3) }),
                }),
            }),
            expected: 'productivity 0% instead of 30%',
        },
    ])('$label', ({ build, expected }) => {
        const { own, peer, facts } = build();
        expect(whySlowerThanPeers(own, [own, peer], facts, names, { marked: new Set([own.entity_number]), crafting_machines }))
            .toEqual({ peer, reason: expected });
    });

    it('picks one unmarked peer (even with nine slow and one fast) and prefers an unmarked peer in the same pool', () => {
        const slow_nine = Array.from({ length: 9 }, (_, i) => makeMachine(i + 1, i + 1, { crafting_speed: 48, stated_speed: true }));
        const one_fast = makeMachine(10, 10, { crafting_speed: 64, stated_speed: true });
        const marked = new Set(slow_nine.map(m => m.entity_number));
        expect(whySlowerThanPeers(slow_nine[0], [...slow_nine, one_fast], makeFacts(), names, { marked, crafting_machines }))
            .toEqual({ peer: one_fast, reason: 'crafting speed 48× instead of 64×' });

        // When all faster peers are also marked, returns null
        const all_marked = new Set([...marked, 10]);
        expect(whySlowerThanPeers(slow_nine[0], [...slow_nine, one_fast], makeFacts(), names, { marked: all_marked, crafting_machines }))
            .toBeNull();

        // Prefers an unmarked peer from the same limiting pool over a faster peer in another pool
        const pool_peer = makeMachine(11, 11, { crafting_speed: 60, stated_speed: true });
        const other_peer = makeMachine(12, 12, { crafting_speed: 80, stated_speed: true });
        expect(whySlowerThanPeers(slow_nine[0], [slow_nine[0], pool_peer, other_peer], makeFacts(), names, {
            marked: new Set([1]),
            pool_peers: new Set([1, 11]),
            crafting_machines,
        })).toEqual({ peer: pool_peer, reason: 'crafting speed 48× instead of 60×' });
    });
});
