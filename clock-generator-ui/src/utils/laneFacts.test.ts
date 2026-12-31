import { itemRef as fixtureItem } from 'clock-generator/light';
import data from 'clock-generator/resources/data-filtered.json?raw';
import { describe, expect, it } from 'vitest';
import { configSampleFiles } from 'clock-generator/test-data';
import { ConfigSchema, FactorioDataService, laneFactsOfConfig, type Config } from 'clock-generator/browser';
import { laneRolesAnswer } from '../worker/laneRoles';
import { beltRoleLine, formLaneFactsOf, inputLaneEnds, inputLanesText, isSharingShown, isTakenLane, laneRolesKeyOf, outputBeltSummary } from './laneFacts';
import { rowConfig } from '../test/oneCopyBuild';
import { suppliedBeltConfig } from '../test/suppliedBelt';
import { laneTakersOf, takersAlongOf } from './laneTakers';
import * as edits from './configForm/edits';
import { updateInserter } from '@/features/configuration/editor';
import { configToFormData, formDataToConfig } from './configForm/configMapping';
import { createDefaultConfig, type BeltFormData, type InserterFormData } from './configForm/formData';
import { nearLaneItems, withNearLane } from './nearLane';
import { endpointUpdate } from './inserterMetadata';

FactorioDataService.initialize(JSON.parse(data));

const SAMPLE_FILES = configSampleFiles();
/** The examples of the page (scripts/game-data-plugin.ts), with the count line each one's Belts section shows */
const EXAMPLES: [string, string, string][] = [
    ['logistic-science', 'science/logistic/logistic-240.json', '2 dead ends · 0 infinite'],
    ['automation-science', 'science/automation/automation-240.json', '2 dead ends · 0 infinite'],
    ['utility-science', 'science/utility/utility-120.json', '4 dead ends · 0 infinite'],
    ['chemical-science', 'science/chemical/chemical-240-shared-foundry.json', '8 dead ends · 0 infinite'],
    ['electromagnetic-science', 'science/electromagnetic/electromagnetic-330.json', '2 dead ends · 0 infinite'],
    ['military-science', 'science/military/military-240.json', '8 dead ends · 0 infinite'],
    ['production-science', 'science/production/production-120-two-belts.json', '2 dead ends · 0 infinite'],
    ['metallurgic-science', 'science/metallurgic/metallurgic-45.json', '4 dead ends · 0 infinite'],
    ['agriculture-science', 'science/agricultural/agricultural-250.json', '4 dead ends · 0 infinite'],
];
const example = (file: string) => ConfigSchema.parse(JSON.parse(SAMPLE_FILES[`resources/config-samples/${file}`]));
/** The example with no lane stating its end, so that every lane shows the end the engine gives it */
const noEnds = (config: Config): Config => ({ ...config, belts: config.belts.map(belt => ({ ...belt,
    lanes: (belt.lanes as Config['belts'][number]['lanes'][number][]).map(({ lane_end: _end, ...lane }) => { void _end; return lane; }) })) as Config['belts'] });
/** The form's facts, with the roles the worker answers */
const formFactsOf = (config: Config) => formLaneFactsOf(config, laneRolesAnswer(config, laneFactsOfConfig(config)))!;

it('shows the sharing of an empty lane only where the build drops on its belt, the drop spacing reads it, or it is stated', () => {
    const empty = { ingredient: null };
    expect(isSharingShown(empty, { role: null }, 2)).toBe(false);
    expect(isSharingShown(empty, { role: null, drop_spacing: true }, 2)).toBe(true);
    expect(isSharingShown(empty, { role: 'output' }, 2)).toBe(true);
    expect(isSharingShown(empty, { role: 'output' }, 1)).toBe(false);
    expect(isSharingShown({ ...empty, sharing: 'shared' }, undefined, 1)).toBe(true);
    expect(isSharingShown({ ingredient: fixtureItem('iron-plate') }, undefined, 2)).toBe(false);
});

describe('the lanes of the examples, as the form reads them', () => {
    it('matches the engine lane role and end with explicit and default facts', () => {
        for (const [, file] of EXAMPLES) {
            for (const config of [example(file), noEnds(example(file))]) {
                const engine = laneFactsOfConfig(config);
                const facts = formFactsOf(config);
                for (const lane of facts.lanes) {
                    expect([lane.belt_id, lane.lane, lane.role, lane.end]).toEqual([lane.belt_id, lane.lane, engine.of(lane.belt_id, lane.lane).role,
                        engine.of(lane.belt_id, lane.lane).lane_end.kind]);
                }
                expect(facts.lanes.length).toBe(config.belts.reduce((sum, belt) => sum + belt.lanes.length, 0));
            }
        }
    });

    it('counts lanes by their role in the checked build', () => {
        for (const [, file, count] of EXAMPLES) {
            expect(inputLanesText(inputLaneEnds(formFactsOf(example(file)))!)).toBe(count);
        }
    });

    it('counts an unknown end, and the lanes an inserter takes from only', () => {
        const config = example('science/automation/automation-240.json');
        const lanes = config.belts[0].lanes as Config['belts'][number]['lanes'][number][];
        lanes[0] = { ...lanes[0], lane_end: { kind: 'unknown' } };
        lanes[1] = { ...lanes[1], lane_end: { kind: 'infinite' } };
        expect(inputLanesText(inputLaneEnds(formFactsOf(config))!)).toBe('0 dead ends · 1 infinite · 1 unknown');
        // the output lane of belt 2 is not counted
        expect(formFactsOf(config).lanes.filter(isTakenLane).map(lane => lane.belt_id)).toEqual([1, 1]);
    });
});

describe('formLaneFactsOf', () => {
    it('leaves the role and the end unknown where the engine has not given the roles, and keeps the capacity and the sharing', () => {
        const config = example('science/automation/automation-240.json');
        const facts = formLaneFactsOf(config, null)!;
        expect(facts.of(1, 1)).toEqual({ belt_id: 1, lane: 1, role: undefined, end: undefined, capacity: 120, sharing: 'shared' });
        expect(inputLaneEnds(facts)).toBeNull();
    });

    it('reads the supply rate of a lane that states none as its capacity, and a stated sharing as stated', () => {
        const config = example('science/military/military-240.json');
        const facts = formFactsOf(config);
        expect(facts.of(5, 1)).toMatchObject({ role: 'input', end: 'dead_end', capacity: 120, sharing: 'per_copy' });
    });

    it('keys the roles on the fields they come from only', () => {
        const config = example('science/automation/automation-240.json');
        const stated = { ...config, belts: config.belts.map(belt => ({ ...belt, flow_direction: 8 as const, lanes: belt.lanes.map(lane => ({ ...lane, supply_rate: 10 })) })) } as Config;
        expect(laneRolesKeyOf(stated)).toBe(laneRolesKeyOf(config));
        const other_item = { ...config, belts: [{ ...config.belts[0], lanes: [{ ...config.belts[0].lanes[0], ingredient: { name: "iron-plate", quality: "normal" } }] }, ...config.belts.slice(1)] } as Config;
        expect(laneRolesKeyOf(other_item)).not.toBe(laneRolesKeyOf(config));
        // the setpoint's item says which items are by-products, its rate does not
        expect(laneRolesKeyOf({ ...config, setpoint: { ...config.setpoint, item: fixtureItem('iron-plate') } })).not.toBe(laneRolesKeyOf(config));
        expect(laneRolesKeyOf({ ...config, setpoint: { ...config.setpoint, items_per_second: 1 } })).toBe(laneRolesKeyOf(config));
    });

    it('keys them on what the drop spacing finds its lines by, and not on the sharing it reads there', () => {
        const config = suppliedBeltConfig();
        const key = laneRolesKeyOf(config);
        expect(laneRolesKeyOf(suppliedBeltConfig({ empty_sharing: 'per_copy' }))).toBe(key);
        expect(laneRolesKeyOf(suppliedBeltConfig({ copy_offset: { x: 0, y: 9 } }))).not.toBe(key);
        expect(laneRolesKeyOf({ ...config, setpoint: { ...config.setpoint, copies: 1 } })).not.toBe(key);
        const [taker, output, feeder] = config.inserters;
        expect(laneRolesKeyOf({ ...config, inserters: [taker, output, { ...feeder, direction: 4 }] })).not.toBe(key);
        const [lane, empty] = config.belts[0].lanes;
        expect(laneRolesKeyOf({ ...config, belts: [{ ...config.belts[0], lanes: [lane, { ...empty, stack_size: 1 }] }] } as Config)).not.toBe(key);
    });
});

describe('outputBeltSummary', () => {
    it('counts what the output belt of a config states', () => {
        expect(outputBeltSummary(example('science/automation/automation-240.json').output_belt!)).toBe('5 stretches, 1 splitter, 1 infinite end.');
        expect(outputBeltSummary({ stretches: [{ points: [{ drop: 1, lane: 'left' }] }] })).toBe('1 stretch.');
    });
});

describe('beltRoleLine', () => {
    const lane = (role: 'input' | 'output' | 'buffer' | null | undefined, sharing: 'shared' | 'per_copy' = 'shared') => ({ role, sharing });
    it('describes how copies share each lane', () => {
        const cases = [
            [[lane('input'), lane('input')], 9, 'input belt · the 9 copies share it'],
            [[lane('input')], 5.5, 'input belt · the 5.5 copies share it'],
            [[lane('input', 'per_copy'), lane('input', 'per_copy')], 5, 'input belt · each copy has its own'],
            [[lane('input'), lane('input', 'per_copy')], 9, 'input belt · the 9 copies share lane 1, each copy has its own lane 2'],
            [[lane('input', 'per_copy'), lane('input')], 9, 'input belt · the 9 copies share lane 2, each copy has its own lane 1'],
            [[lane('input'), lane('input', 'per_copy')], 1, 'input belt'],
            [[lane('input')], 1, 'input belt'],
            [[lane('output')], 9, 'output belt · the output inserters drop on it'],
            [[lane('buffer')], 9, 'buffer belt · inserters drop on it and take from it'],
            [[lane('input'), lane('output')], 9, 'lane 1 input, lane 2 output'],
            [[lane(null), lane(null)], 9, null],
            [[lane('input'), lane(undefined)], 9, null],
            [[], 9, null],
        ] as const;
        for (const [lanes, copies, line] of cases) {
            expect(beltRoleLine(lanes, copies)).toBe(line);
        }
    });
});

describe('the key of the lane roles', () => {
    it('changes with an inserter\'s filter mode alone: a blacklist and a whitelist of the same items move different items', () => {
        const build = (filter_mode: 'blacklist' | 'whitelist') => ({
            setpoint: { item: null, items_per_second: 1, copies: 1 },
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4 }] }],
            machines: [], chests: [{ id: 1, type: 'infinity-chest', item_filter: [] }], drills: undefined,
            inserters: [{ id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 16, filters: [{ name: "copper-plate", quality: "normal" }], filter_mode }],
        }) as unknown as Config;
        expect(laneRolesKeyOf(build('whitelist'))).not.toBe(laneRolesKeyOf(build('blacklist')));
    });
});

type Inserters = Config['inserters'];
const config = (inserters: object[], flow_direction?: number) => ({
    belts: [{ id: 1, type: 'turbo-transport-belt', ...(flow_direction !== undefined && { flow_direction }), lanes: [{ ingredient: fixtureItem('iron-plate') }, { ingredient: fixtureItem('copper-plate') }] }],
    inserters: inserters as Inserters,
}) as unknown as Pick<Config, 'belts' | 'inserters'>;
const take = (id: number | undefined, x: number, filters?: string[], extra: object = {}) =>
    ({ ...(id !== undefined && { id }), source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, position: { x, y: 0 }, ...(filters && { filters: filters.map(name => fixtureItem(name)) }), ...extra });

describe('the takers of a lane, from the build', () => {
    it('orders positioned takers along either belt direction', () => {
        const [first, second] = laneTakersOf(rowConfig(3, 9));
        expect(first).toEqual({ beltId: 1, lane: 1, takers: [{ inserterId: 1, along: 10.5 }, { inserterId: 3, along: 19.5 }, { inserterId: 5, along: 28.5 }] });
        expect(second).toMatchObject({ beltId: 1, lane: 2 });
        // the output inserters take from no belt
        expect(laneTakersOf(rowConfig(3, 9))).toHaveLength(2);

        const [lane] = laneTakersOf(config([take(1, 5), take(2, 12), take(3, 8)], 12));
        expect(lane.takers.map(it => [it.inserterId, it.along])).toEqual([[2, -12], [3, -8], [1, -5]]);
    });

    it('are in the config\'s order, with no place, where an inserter has no position or the belt no flow', () => {
        const no_position = laneTakersOf(config([take(1, 5), { ...take(2, 12), position: undefined }, take(3, 8)], 4));
        expect(no_position[0].takers).toEqual([{ inserterId: 1, along: null }, { inserterId: 2, along: null }, { inserterId: 3, along: null }]);
        const no_flow = laneTakersOf(config([take(1, 5), take(2, 12)]));
        expect(no_flow[0].takers.map(it => it.along)).toEqual([null, null]);
    });

    it('number an inserter with no id by its place in the list, as the engine does, and leave out a lane\'s item that an inserter\'s filter does not let through', () => {
        const lanes = laneTakersOf(config([take(undefined, 5, ['iron-plate']), take(7, 8, ['copper-plate']), take(undefined, 9, ['iron-plate'], { filter_mode: 'blacklist' })], 4));
        expect(lanes.map(it => [it.lane, it.takers.map(taker => taker.inserterId)])).toEqual([[1, [1]], [2, [7, 3]]]);
    });
});

describe('the takers a picture draws', () => {
    const lanes = laneTakersOf(rowConfig(3, 9));

    it('are those of the lanes that miss swings, in order along the belt, with the tiles between each and the next', () => {
        expect(takersAlongOf(lanes, [{ belt_id: 1, lane: 1 }], [3])).toEqual({ ids: [1, 3, 5], tiles: [9, 9] });
        expect(takersAlongOf(lanes, [{ belt_id: 1, lane: 1 }, { belt_id: 1, lane: 2 }], [3])).toEqual({ ids: [1, 3, 5], tiles: [9, 9] });
    });

    it('add an inserter the engine names that the build\'s lanes do not, by its number, and then give no tiles', () => {
        expect(takersAlongOf(lanes, [{ belt_id: 1, lane: 1 }], [3, 0])).toEqual({ ids: [1, 3, 5, 0], tiles: null });
    });

    it('ignores position-less takers when reporting spacing, even for one inserter', () => {
        expect(takersAlongOf(undefined, [{ belt_id: 1, lane: 1 }], [7, 3])).toEqual({ ids: [3, 7], tiles: null });

        const unplaced = laneTakersOf(config([take(1, 5), take(2, 12)]));
        expect(takersAlongOf(unplaced, [{ belt_id: 1, lane: 1 }], [1])).toEqual({ ids: [1, 2], tiles: null });
        expect(takersAlongOf(laneTakersOf(rowConfig(1, 9)), [{ belt_id: 1, lane: 1 }], [1])).toEqual({ ids: [1], tiles: null });
    });
});

const lane = (name: string) => ({ ingredient: name ? fixtureItem(name) : null, stack_size: 4 });

const belts: BeltFormData[] = [
    { id: 1, _uuid: 'belt-1', type: 'turbo-transport-belt', lanes: [lane('bioflux'), lane('nutrients')] },
    { id: 2, _uuid: 'belt-2', type: 'turbo-transport-belt', lanes: [lane(''), lane('bioflux')] },
    { id: 3, _uuid: 'belt-3', type: 'turbo-transport-belt', lanes: [lane('bioflux'), lane('bioflux')] },
    { id: 4, _uuid: 'belt-4', type: 'turbo-transport-belt', lanes: [lane('bioflux'), lane('')] },
];

describe('nearLaneItems', () => {
    it('derives the candidate items only for a belt source', () => {
        expect(nearLaneItems({ type: 'belt', id: 1 }, belts)).toEqual([{ name: "bioflux", quality: "normal" }, { name: "nutrients", quality: "normal" }]);

        expect(nearLaneItems({ type: 'machine', id: 1 }, belts)).toBeNull();
        expect(nearLaneItems({ type: 'chest', id: 1 }, belts)).toBeNull();
        expect(nearLaneItems({ type: 'belt', id: 2 }, belts)).toBeNull();
        expect(nearLaneItems({ type: 'belt', id: 3 }, belts)).toBeNull();
        expect(nearLaneItems({ type: 'belt', id: 4 }, belts)).toBeNull();
        expect(nearLaneItems({ type: 'belt', id: 9 }, belts)).toBeNull();
    });
});

describe('withNearLane', () => {
    it('sets the lane and keeps the source', () => {
        expect(withNearLane({ type: 'belt', id: 1 }, 2)).toEqual({ type: 'belt', id: 1, near_lane: 2 });
        expect(withNearLane({ type: 'belt', id: 1, near_lane: 2 }, 1)).toEqual({ type: 'belt', id: 1, near_lane: 1 });
    });

    it('removes the key for Not set, and leaves the source it was given alone', () => {
        const source: InserterFormData['source'] = { type: 'belt', id: 1, near_lane: 2 };
        const cleared = withNearLane(source, 0);
        expect('near_lane' in cleared).toBe(false);
        expect(cleared).toEqual({ type: 'belt', id: 1 });
        expect(source).toEqual({ type: 'belt', id: 1, near_lane: 2 });
    });

    it('makes the update a List row and the diagram dialog both make, which survives an export and an import', () => {
        let config = edits.addBelt(createDefaultConfig());
        config = { ...config, belts: [{ ...config.belts[0], lanes: [lane('bioflux'), lane('nutrients')] }] };
        config = edits.addInserter(config);
        const update = { source: withNearLane({ type: 'belt', id: config.belts[0].id }, 1) };
        config = updateInserter(config, 0, update);
        const exported = formDataToConfig(config);
        expect(exported.inserters[0].source).toEqual({ type: 'belt', id: config.belts[0].id, near_lane: 1, pickup_length: 1 });
        const imported = configToFormData(JSON.parse(JSON.stringify(exported)) as Config);
        expect(imported.inserters[0].source.near_lane).toBe(1);

        const reselected = updateInserter(config, 0, endpointUpdate(config.inserters[0], 'source', { type: 'belt', id: config.belts[0].id }));
        expect(reselected.inserters[0].source.near_lane).toBe(1);

        const cleared = formDataToConfig(updateInserter(config, 0, { source: withNearLane(config.inserters[0].source, 0) }));
        expect(JSON.stringify(cleared.inserters[0])).not.toContain('near_lane');
    });
});


it('keeps the measured bend lane fixed while allowing an imported mismatch to be corrected', () => {
    const source: InserterFormData['source'] = {type: 'belt', id: 1, pickup_layout: 'bend-right-upstream', pickup_length: 1, pickup_lane_lines: [1, 2], near_lane: 1};
    expect(withNearLane(source, 0)).toBe(source);
    expect(withNearLane(source, 2)).toBe(source);
    expect(withNearLane({...source, near_lane: 2}, 1)).toEqual(source);
});
