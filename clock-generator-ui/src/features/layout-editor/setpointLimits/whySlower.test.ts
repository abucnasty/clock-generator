import { describe, expect, it } from 'vitest';
import { itemRef } from 'clock-generator/light';
import type { EntityOf } from '../model/entities';
import { whySlowerThanPeers } from './whySlower';

function makeMachine(entity_number: number, id: number, crafting_speed: number, productivity = 0, prototype = 'electric-furnace'): EntityOf<'machine'> {
    return {
        kind: 'machine',
        key: `e:${entity_number}`,
        entity_number,
        id,
        label: `Machine ${id}`,
        prototype,
        quality: 'normal',
        placed: { entity_number, name: prototype, position: { x: entity_number * 4, y: 0 } },
        stated: {},
        row: {
            id,
            _uuid: `m-${id}`,
            prototype,
            quality: 'normal',
            recipe: itemRef('iron-plate'),
            crafting_speed,
            productivity,
        },
    };
}

function makeDrill(entity_number: number, id: number, speed_bonus: number, productivity = 0, prototype = 'big-mining-drill'): EntityOf<'drill'> {
    return {
        kind: 'drill',
        key: `e:${entity_number}`,
        entity_number,
        id,
        label: `Drill ${id}`,
        prototype,
        quality: 'normal',
        placed: { entity_number, name: prototype, position: { x: entity_number * 4, y: 0 } },
        stated: {},
        row: {
            id,
            _uuid: `d-${id}`,
            type: prototype as 'big-mining-drill',
            mined_item_name: itemRef('iron-ore'),
            speed_bonus,
            productivity,
            target: { type: 'machine', id: 1 },
        },
    };
}

describe('whySlowerThanPeers', () => {
    // Table over both kinds: speed (lower/equal/higher) x productivity (lower/equal/higher)
    it.each<{
        label: string;
        own: EntityOf<'machine' | 'drill'>;
        peer: EntityOf<'machine' | 'drill'>;
        expected: string | null;
    }>([
        // Machines
        { label: 'machine: speed lower, prod lower', own: makeMachine(1, 1, 48, 0), peer: makeMachine(2, 2, 64, 50), expected: 'crafting speed 48× instead of 64× and productivity 0% instead of 50%' },
        { label: 'machine: speed lower, prod equal', own: makeMachine(1, 1, 48, 20), peer: makeMachine(2, 2, 64, 20), expected: 'crafting speed 48× instead of 64×' },
        { label: 'machine: speed lower, prod higher (still slower overall)', own: makeMachine(1, 1, 40, 20), peer: makeMachine(2, 2, 64, 0), expected: 'crafting speed 40× instead of 64×' },
        { label: 'machine: speed equal, prod lower', own: makeMachine(1, 1, 48, 0), peer: makeMachine(2, 2, 48, 50), expected: 'productivity 0% instead of 50%' },
        { label: 'machine: speed higher, prod lower (still slower overall)', own: makeMachine(1, 1, 50, 0), peer: makeMachine(2, 2, 48, 50), expected: 'productivity 0% instead of 50%' },
        { label: 'machine: speed equal, prod equal -> null', own: makeMachine(1, 1, 48, 20), peer: makeMachine(2, 2, 48, 20), expected: null },
        { label: 'machine: speed higher, prod equal -> null', own: makeMachine(1, 1, 64, 20), peer: makeMachine(2, 2, 48, 20), expected: null },

        // Drills (total mining speed = base * (1 + bonus); big=2.5, electric=0.5, burner=0.25)
        { label: 'drill: speed lower, prod lower', own: makeDrill(1, 1, 0, 0, 'big-mining-drill'), peer: makeDrill(2, 2, 0.2, 30, 'big-mining-drill'), expected: 'mining speed 2.5/s instead of 3/s and productivity 0% instead of 30%' },
        { label: 'drill: speed lower, prod equal', own: makeDrill(1, 1, 0, 0, 'electric-mining-drill'), peer: makeDrill(2, 2, 0, 0, 'big-mining-drill'), expected: 'mining speed 0.5/s instead of 2.5/s' },
        { label: 'drill: speed lower, prod higher (still slower overall)', own: makeDrill(1, 1, 0, 20, 'electric-mining-drill'), peer: makeDrill(2, 2, 0, 0, 'big-mining-drill'), expected: 'mining speed 0.5/s instead of 2.5/s' },
        { label: 'drill: speed equal across prototypes (+400% electric = 2.5 vs +0% big = 2.5), prod lower', own: makeDrill(1, 1, 4, 0, 'electric-mining-drill'), peer: makeDrill(2, 2, 0, 30, 'big-mining-drill'), expected: 'productivity 0% instead of 30%' },
        { label: 'drill: speed higher across prototypes (+500% electric = 3 vs +0% big = 2.5), prod lower', own: makeDrill(1, 1, 5, 0, 'electric-mining-drill'), peer: makeDrill(2, 2, 0, 30, 'big-mining-drill'), expected: 'productivity 0% instead of 30%' },
        { label: 'drill: speed equal, prod equal -> null', own: makeDrill(1, 1, 1, 10), peer: makeDrill(2, 2, 1, 10), expected: null },

        // Unknown drill prototype: never assumes base 1; compares productivity only
        { label: 'unknown drill: lower productivity only', own: makeDrill(1, 1, 0, 0, 'mod-drill'), peer: makeDrill(2, 2, 5, 30, 'big-mining-drill'), expected: 'productivity 0% instead of 30%' },
        { label: 'unknown drill: equal productivity -> no comparison', own: makeDrill(1, 1, 0, 10, 'mod-drill'), peer: makeDrill(2, 2, 5, 10, 'big-mining-drill'), expected: null },
        { label: 'known drill beside unknown drill -> unknown peer skipped', own: makeDrill(1, 1, 0, 0, 'big-mining-drill'), peer: makeDrill(2, 2, 5, 30, 'mod-drill'), expected: null },
    ])('$label', ({ own, peer, expected }) => {
        const result = whySlowerThanPeers(own, [own, peer], { marked: new Set([own.entity_number]) });
        if (expected === null) expect(result).toBeNull();
        else expect(result).toEqual({ peer, reason: expected });
    });

    it('widens decimals on both numbers of a pair until they differ', () => {
        expect(whySlowerThanPeers(makeMachine(1, 1, 48), [makeMachine(1, 1, 48), makeMachine(2, 2, 48.004)], { marked: new Set([1]) })?.reason)
            .toBe('crafting speed 48× instead of 48.004×');
        expect(whySlowerThanPeers(makeMachine(1, 1, 48, 10), [makeMachine(1, 1, 48, 10), makeMachine(2, 2, 48, 10.004)], { marked: new Set([1]) })?.reason)
            .toBe('productivity 10% instead of 10.004%');
        expect(whySlowerThanPeers(makeDrill(1, 1, 0), [makeDrill(1, 1, 0), makeDrill(2, 2, 0.00016)], { marked: new Set([1]) })?.reason)
            .toBe('mining speed 2.5/s instead of 2.5004/s');
    });

    it('picks one unmarked peer (even with nine slow and one fast) and prefers an unmarked peer in the same pool', () => {
        const slow_nine = Array.from({ length: 9 }, (_, i) => makeMachine(i + 1, i + 1, 48));
        const one_fast = makeMachine(10, 10, 64);
        const marked = new Set(slow_nine.map(m => m.entity_number));
        expect(whySlowerThanPeers(slow_nine[0], [...slow_nine, one_fast], { marked }))
            .toEqual({ peer: one_fast, reason: 'crafting speed 48× instead of 64×' });

        expect(whySlowerThanPeers(slow_nine[0], [...slow_nine, one_fast], { marked: new Set([...marked, 10]) }))
            .toBeNull();

        const pool_peer = makeMachine(11, 11, 60);
        const other_peer = makeMachine(12, 12, 80);
        expect(whySlowerThanPeers(slow_nine[0], [slow_nine[0], pool_peer, other_peer], {
            marked: new Set([1]),
            pool_peers: new Set([1, 11]),
        })).toEqual({ peer: pool_peer, reason: 'crafting speed 48× instead of 60×' });
    });

    it('property: every printed pair in any comparison is strictly lower numerically and distinct', () => {
        const pair_pattern = /([\d.]+)(?:×|\/s|%) instead of ([\d.]+)(?:×|\/s|%)/g;
        const machine_speeds = [1, 2, 48, 48.004, 57.622, 64];
        const prods = [0, 10, 10.004, 30, 50];
        for (const s1 of machine_speeds) {
            for (const p1 of prods) {
                for (const s2 of machine_speeds) {
                    for (const p2 of prods) {
                        const own = makeMachine(1, 1, s1, p1);
                        const peer = makeMachine(2, 2, s2, p2);
                        const res = whySlowerThanPeers(own, [own, peer], { marked: new Set([1]) });
                        const faster = s2 * (1 + p2 / 100) > s1 * (1 + p1 / 100) * (1 + 1e-9);
                        if (!faster) { expect(res).toBeNull(); continue; }
                        expect(res).not.toBeNull();
                        const matches = [...res!.reason.matchAll(pair_pattern)];
                        expect(matches.length).toBeGreaterThanOrEqual(1);
                        for (const [, a, b] of matches) {
                            expect(a).not.toBe(b);
                            expect(Number(a)).toBeLessThan(Number(b));
                        }
                    }
                }
            }
        }
        const drill_cases: readonly [string, number, number][] = [
            ['burner-mining-drill', 0, 0],
            ['electric-mining-drill', 0, 0],
            ['electric-mining-drill', 4, 0],
            ['electric-mining-drill', 5, 0],
            ['big-mining-drill', 0, 0],
            ['big-mining-drill', 0, 30],
            ['big-mining-drill', 0.00016, 10.004],
        ];
        const base_of: Record<string, number> = { 'burner-mining-drill': 0.25, 'electric-mining-drill': 0.5, 'big-mining-drill': 2.5 };
        for (const [t1, b1, p1] of drill_cases) {
            for (const [t2, b2, p2] of drill_cases) {
                const own = makeDrill(1, 1, b1, p1, t1);
                const peer = makeDrill(2, 2, b2, p2, t2);
                const res = whySlowerThanPeers(own, [own, peer], { marked: new Set([1]) });
                const r1 = base_of[t1] * (1 + b1) * (1 + p1 / 100);
                const r2 = base_of[t2] * (1 + b2) * (1 + p2 / 100);
                if (!(r2 > r1 * (1 + 1e-9))) { expect(res).toBeNull(); continue; }
                expect(res).not.toBeNull();
                const matches = [...res!.reason.matchAll(pair_pattern)];
                expect(matches.length).toBeGreaterThanOrEqual(1);
                for (const [, a, b] of matches) {
                    expect(a).not.toBe(b);
                    expect(Number(a)).toBeLessThan(Number(b));
                }
            }
        }
    });
});
