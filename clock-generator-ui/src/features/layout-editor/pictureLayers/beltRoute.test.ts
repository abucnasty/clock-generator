import { describe, expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import { itemRef, placeEntities, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { buildExampleLayout, exampleAnswersPath, exampleBlueprintPath, type ExampleAnswers } from '../../../../scripts/example-layout.ts';
import { EXAMPLES } from '../../../../scripts/examples.ts';
import { allowsItem, beltReadOf, cableLayout, carriesItems, makesRecipe, withCircuits, withRecord } from '@/test/layoutBuild';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { entitySceneInputOf } from '@/utils/layoutEntityDetails';
import { entitySceneOf } from '@/utils/layoutEntityScene';
import type { RoutePiece } from '@/utils/layoutRouteScene';
import { editorEntitiesOf, type EntityOf } from '../model/entities';
import { chooseSectionEdit, factsOf } from '../model/facts';
import { beltLaneAt, beltTraceRouteOf } from './beltRoute';

declare const process: { getBuiltinModule(name: 'node:fs'): { readFileSync(file: string, encoding: 'utf8'): string } };
const { readFileSync } = process.getBuiltinModule('node:fs');
const sampleText = (relative: string) => readFileSync(new URL(import.meta.resolve(`clock-generator/resources/config-samples/${relative}`)).pathname, 'utf8');

const { edit_data, factorio_data, inputs } = cableLayout(engine);
const iron = itemRef('iron-plate'), copper = itemRef('copper-plate'), gear = itemRef('iron-gear-wheel');

function readOf(build: LayoutBuild): LayoutBuildRead {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    return read;
}

/** The numbers of the entities beside a lane of a belt, by the real read of the build, and where it stops */
function followed(build: LayoutBuild, read: LayoutBuildRead) {
    const form = layoutForm(build, read), open = form._layout!.build;
    const entities = editorEntitiesOf(open, form), facts = factsOf(open, read);
    const scene = entitySceneOf(entitySceneInputOf({ build: open, read }));
    const number_of = new Map(scene.items.map(({ rect, key }) => [rect, Number(key.replace('entity:', ''))]));
    const belts = entities.filter((entity): entity is EntityOf<'belt'> => entity.kind === 'belt');
    const users = (from: number, lane: 1 | 2) => {
        const route = beltTraceRouteOf(scene, entities, belts.find(belt => belt.entity_number === from)!, lane, facts);
        const numbers = (rects: typeof route.beside_certain) => rects.map(rect => number_of.get(rect)!).sort((a, b) => a - b);
        return { solid: numbers(route.beside_certain), dashed: numbers(route.beside_uncertain), pieces: route.pieces.map(piece => piece.entity_number), stops: route.stops, summary: route.summary };
    };
    return { belts, facts, users };
}

function built(entities: readonly NewEntity[], ...edits: LayoutEdit[]): LayoutBuild {
    return [placeEntities(entities), ...edits].reduce((open, edit) => {
        const outcome = edit(open, edit_data);
        if (outcome.kind === 'refused') throw new Error(outcome.reason);
        return outcome.build;
    }, emptyLayoutForm(inputs.research)._layout!.build);
}
const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
const BELT = 'turbo-transport-belt', UNDER = 'turbo-underground-belt', MACHINE = 'assembling-machine-2', ARM = 'bulk-inserter';
const EAST = 4, SOUTH = 8, NORTH = 0;

/** A belt that runs to the east with a machine below it, which arm 2 fills from the belt */
const taker = [at(BELT, 0.5, 0.5, { direction: EAST }), at(ARM, 0.5, 1.5, { direction: NORTH }), at(MACHINE, 0.5, 3.5)];

interface Case { name: string; build: LayoutBuild; from?: number; solid: [number[], number[]]; dashed: [number[], number[]] }
const none: [number[], number[]] = [[], []];
const CASES: Case[] = [
    { name: 'an arm without filters takes from either of two filled lanes', build: built(taker, carriesItems(1, iron, copper)), solid: none, dashed: [[2, 3], [2, 3]] },
    { name: 'an arm without filters takes from the one filled lane', build: built(taker, carriesItems(1, iron, null)), solid: [[2, 3], []], dashed: none },
    { name: 'a lane that is asked can have anything', build: built(taker, makesRecipe(3, 'electronic-circuit')), solid: none, dashed: [[2, 3], [2, 3]] },
    { name: 'a filter that allows one lane', build: built(taker, carriesItems(1, iron, copper), allowsItem(2, copper)), solid: [[], [2, 3]], dashed: none },
    { name: 'a filter that allows what neither lane has', build: built(taker, carriesItems(1, iron, copper), allowsItem(2, gear)), solid: none, dashed: none },
    { name: 'a filter that blocks one lane', build: built(taker, carriesItems(1, iron, copper), allowsItem(2, copper, { filter_mode: 'blacklist' })), solid: [[2, 3], []], dashed: none },
    { name: 'a filter of another quality', build: built(taker, carriesItems(1, iron, itemRef('iron-plate', 'rare')), allowsItem(2, itemRef('iron-plate', 'rare'))), solid: [[], [2, 3]], dashed: none },
    {
        name: 'a filter row that is not read says nothing of the other lane',
        build: withRecord(built(taker, carriesItems(1, iron, copper)), 2, { use_filters: true, filters: [{ index: 1, name: 'iron-plate', comparator: '=' }, { index: 2, name: 'copper-plate', quality: 'normal', comparator: '>' }] }),
        solid: none, dashed: [[2, 3], [2, 3]],
    },
    { name: 'filters that a circuit sets, beside an empty lane', build: withCircuits(built(taker, carriesItems(1, iron, null)), 2, ['filters']), solid: none, dashed: [[2, 3], []] },
    {
        name: 'one filter row, which is not read, beside an empty lane',
        build: withRecord(built(taker, carriesItems(1, iron, null)), 2, { use_filters: true, filters: [{ index: 1, name: 'copper-plate', quality: 'normal', comparator: '>' }] }),
        solid: none, dashed: [[2, 3], []],
    },
    {
        name: 'a filter row that is read and one that is not, beside an empty lane',
        build: withRecord(built(taker, carriesItems(1, null, iron)), 2, { use_filters: true, filters: [{ index: 1, name: 'iron-plate', comparator: '=' }, { index: 2, name: 'copper-plate', quality: 'normal', comparator: '>' }] }),
        solid: none, dashed: [[], [2, 3]],
    },
    {
        name: 'each pickup by its own tile: nothing is on the belt before the drop on tile 3',
        build: built([
            at(BELT, 0.5, 0.5, { direction: EAST }), at(BELT, 1.5, 0.5, { direction: EAST }), at(BELT, 2.5, 0.5, { direction: EAST }),
            at(MACHINE, 2.5, -2.5), at(ARM, 2.5, -0.5, { direction: NORTH }), at(MACHINE, 0.5, 3.5), at(ARM, 0.5, 1.5, { direction: NORTH }),
        ], makesRecipe(4, 'iron-gear-wheel'), makesRecipe(6, 'automation-science-pack')),
        solid: [[], [4, 5]], dashed: none,
    },
    {
        name: 'a long arm over a nearer belt',
        build: built([at(BELT, 0.5, -0.5, { direction: EAST }), at(BELT, 0.5, 0.5, { direction: EAST }), at('long-handed-inserter', 0.5, 1.5, { direction: NORTH }), at(MACHINE, 0.5, 4.5)], carriesItems(1, iron, null), carriesItems(2, copper, null)),
        solid: [[3, 4], []], dashed: none,
    },
    { name: 'the nearer belt under a long arm', from: 2,
        build: built([at(BELT, 0.5, -0.5, { direction: EAST }), at(BELT, 0.5, 0.5, { direction: EAST }), at('long-handed-inserter', 0.5, 1.5, { direction: NORTH }), at(MACHINE, 0.5, 4.5)], carriesItems(1, iron, null), carriesItems(2, copper, null)),
        solid: none, dashed: none },
    { name: 'an arm between two belts, where it takes', build: built([at(BELT, 0.5, 0.5, { direction: EAST }), at(ARM, 0.5, 1.5, { direction: NORTH }), at(BELT, 0.5, 2.5, { direction: EAST })], carriesItems(1, iron, null)), solid: [[2], []], dashed: none },
    { name: 'an arm between two belts, where it drops', from: 3, build: built([at(BELT, 0.5, 0.5, { direction: EAST }), at(ARM, 0.5, 1.5, { direction: NORTH }), at(BELT, 0.5, 2.5, { direction: EAST })], carriesItems(1, iron, null)), solid: [[], [2]], dashed: none },
    {
        name: 'the two ends of an underground belt, and not the tiles between them',
        build: built([
            at(UNDER, 0.5, 0.5, { direction: EAST, type: 'input' }), at(UNDER, 8.5, 0.5, { direction: EAST, type: 'output' }),
            at(ARM, 0.5, 1.5, { direction: NORTH }), at('steel-chest', 0.5, 2.5), at(ARM, 4.5, 1.5, { direction: NORTH }), at('steel-chest', 4.5, 2.5), at(ARM, 8.5, 1.5, { direction: NORTH }), at('steel-chest', 8.5, 2.5),
        ], carriesItems(1, iron, null)),
        solid: [[3, 4, 7, 8], []], dashed: none,
    },
    {
        name: 'a drop on the right half of a splitter, which has the lines 3 and 4',
        build: built([at('turbo-splitter', 0.5, 1, { direction: EAST }), at(ARM, 0.5, 2.5, { direction: SOUTH }), at(MACHINE, 0.5, 4.5)], makesRecipe(3, 'iron-gear-wheel')),
        solid: [[2, 3], []], dashed: none,
    },
];

describe('beltTraceRouteOf', () => {
    it.each(CASES)('$name', ({ build, from = 1, solid, dashed }) => {
        const { users } = followed(build, readOf(build));
        const lanes = ([1, 2] as const).map(lane => users(from, lane));
        expect({ solid: lanes.map(lane => lane.solid), dashed: lanes.map(lane => lane.dashed) }).toEqual({ solid, dashed });
    });

    it('keeps what stands at a belt outside the chosen section', () => {
        const build = built([...taker, at(BELT, 20.5, 0.5, { direction: EAST }), at(ARM, 20.5, -0.5, { direction: NORTH }), at(MACHINE, 20.5, -2.5)],
            carriesItems(1, iron, null), makesRecipe(3, 'iron-gear-wheel'), makesRecipe(6, 'iron-gear-wheel'), chooseSectionEdit({ entities: [1, 2, 3] }));
        const { users, facts } = followed(build, readOf(build));
        expect(facts.chosen).not.toBeNull();
        expect(users(4, 2)).toMatchObject({ solid: [5, 6], dashed: [] });
        expect(users(4, 1)).toMatchObject({ solid: [], dashed: [] });
    });

    it('agrees with the read of each example on who reaches a belt and on the lane of every drop', () => {
        for (const { id, path } of EXAMPLES) {
            const { build, read } = buildExampleLayout(id, sampleText(exampleBlueprintPath(path)), JSON.parse(sampleText(exampleAnswersPath(path))) as ExampleAnswers, factorio_data);
            const { belts, users } = followed(build, read);
            const { drop_lanes, inserter_lines, route_pieces } = beltReadOf(read);
            const line_of = new Map(route_pieces.map(({ entity_number, line }) => [entity_number, line]));
            const pickups = new Set<number>();
            for (const { entity_number } of belts) {
                const lanes = ([1, 2] as const).map(lane => users(entity_number, lane));
                const own = new Set(lanes[0].pieces), lines = new Set(lanes[0].pieces.map(piece => line_of.get(piece)));
                for (const { inserter, piece, line } of drop_lanes) if (own.has(piece)) {
                    expect(lanes.map(lane => lane.solid.includes(inserter)), `${id}: drop of ${inserter}`).toEqual([line! % 2 === 1, line! % 2 === 0]);
                }
                for (const { entity_number: arm, source_line } of inserter_lines) {
                    const [first, second] = lanes.map(lane => lane.solid.includes(arm) ? 'solid' : lane.dashed.includes(arm) ? 'dashed' : 'absent');
                    if (drop_lanes.some(drop => drop.inserter === arm && own.has(drop.piece)) || (first === 'absent' && second === 'absent')) continue;
                    pickups.add(arm);
                    expect(lines, `${id}: pickup of ${arm}`).toContain(source_line);
                    expect([['dashed', 'dashed'], ['solid', 'absent'], ['absent', 'solid'], ['dashed', 'absent'], ['absent', 'dashed']], `${id}: pickup of ${arm}`).toContainEqual([first, second]);
                }
            }
            expect([...pickups].sort((a, b) => a - b), `${id}: pickups found`).toEqual(inserter_lines.filter(({ source_line }) => source_line !== null).map(({ entity_number }) => entity_number).sort((a, b) => a - b));
        }
    });
});

describe('beltLaneAt', () => {
    const piece = (more: Partial<RoutePiece>): RoutePiece => ({ entity_number: 1, line: 1, kind: 'belt', x: 0.5, y: 0.5, width: 1, height: 1, direction: EAST, ...more });
    it.each<[string, Partial<RoutePiece>, [number, number], 1 | 2 | null]>([
        ['left of a belt to the east', {}, [0.5, 0.25], 1],
        ['right of a belt to the east', {}, [0.5, 0.75], 2],
        ['the middle of a belt', {}, [0.5, 0.5], null],
        ['left of a belt to the west', { direction: 12 }, [0.5, 0.75], 1],
        ['the inner side of a left turn', { shape: 'left' }, [0.72, 0.28], 1],
        ['the outer side of a left turn', { shape: 'left' }, [0.28, 0.72], 2],
        ['an underground exit', { kind: 'underground', end: 'output' }, [0.8, 0.72], 2],
        ['a splitter', { kind: 'splitter', y: 1, height: 2 }, [0.5, 0.25], null],
    ])('%s', (_name, more, [x, y], lane) => {
        expect(beltLaneAt(piece(more), { x, y })).toBe(lane);
    });
});
