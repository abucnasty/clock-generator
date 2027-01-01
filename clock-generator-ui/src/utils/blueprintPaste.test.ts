import { itemRef as fixtureItem, type ItemRef, RESEARCH_TEMPLATES as TEMPLATES } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { NOTE_CODES, type ImportNote, type ImportProblem, type NoteCode, type ImportQuestion, type ImportSpeed } from 'clock-generator/browser';
import {
    assumedStacksText, otherLanesText, singleItemLaneTexts, BLUEPRINT_FAILED_PROMPT, BLUEPRINT_PROMPTS, IMPORT_CAUSE_WORDS, entityName, isJsonText, leftOutDrillText, leftOutLine, leftOutRows, notClockedText, noteText, notReadText, numbersUsedText, OUTPUT_END_ANSWER_TEXT, productivityText,
    questionText, readText, SHARING_ANSWER_TEXT, speedText, type BlueprintNoteValues,
} from './blueprintPaste';
import { idsText, removedCargoText } from './pasteText';
import { workerAnswerOfEntities } from '../test/madeBuild';

const name = (item: string | ItemRef) => {
    const id = typeof item === 'string' ? item : item.name;
    return ({ beacon: 'Beacon', 'constant-combinator': 'Constant combinator' } as Record<string, string>)[id] ?? id;
};

const CHEST = { entity_number: 1, name: 'steel-chest', position: { x: 0.5, y: 0.5 } };

describe('the blueprint paste\'s words', () => {
    it('tells JSON from a blueprint by the first character that is not a space', () => {
        expect(['{"machines": []}', '  [1]', '\n{'].map(isJsonText)).toEqual([true, true, true]);
        expect(['0eNq', ' 0eNq', 'just words', ''].map(isJsonText)).toEqual([false, false, false, false]);
    });

    it('prompts for each import problem, with an error for unsupported labs', () => {
        const problems: ImportProblem[] = ['not-a-blueprint', 'book', 'planner', 'no-entities', 'game-version', 'labs'];
        for (const problem of problems) expect(BLUEPRINT_PROMPTS[problem].text).not.toBe('');
        expect(BLUEPRINT_PROMPTS.book.text).toMatch(/copy one blueprint of it/);
        expect(BLUEPRINT_FAILED_PROMPT.text).not.toMatch(/Sidecar/);

        expect(BLUEPRINT_PROMPTS).toHaveProperty('labs', { severity: 'error', text: 'Labs are not supported yet. This build cannot be clocked.' });
    });

    it('has words for every other code, with no code or coordinates in them', () => {
        for (const code of NOTE_CODES) {
            const text = noteText({ code, value: 3 });
            if (code.startsWith('unread:') || code === 'circuit:removed') {
                expect(text, code).toBe('');
                continue;
            }
            expect(text, code).toMatch(/^[a-z].*\.$/);
            expect(text, code).not.toMatch(/undefined|:[a-z-]+:|\(-?\d+(\.\d+)?, -?\d+/);
            expect(text, code).not.toContain(code);
        }
        expect(noteText({ code: 'drop:side-loaded', value: 3 })).toMatch(/3 tile belt buffer/);
    });

    it('says that a slot filter without an exact quality is left out', () => {
        expect(noteText({ code: 'filter-inexact-quality:inventory' })).toBe('a slot filter without an exact quality is left out.');
    });

    it('states imported flow directions, including north', () => {
        const row = { list: 'belts', id: 2 } as const;
        for (const [direction, word] of [[0, 'north'], [4, 'east'], [8, 'south'], [12, 'west']] as const) {
            const pasted: BlueprintNoteValues = {
                belts: [{ id: 2, lanes: [{ ingredient: null, stack_size: 1 }, { ingredient: null, stack_size: 1 }], flow_direction: direction }],
                inserters: [], chests: [], copy_offset: null, layout: { lines: [] },
            };
            expect(noteText({ code: 'unread:flow-direction' }, { pasted, row, copies: 1 })).toBe(
                `items flow ${word}. Check Flow direction in the Layout view.`,
            );
        }
    });

    it('uses the displayed lane number for the imported end and sharing', () => {
        const row = { list: 'belts', id: 2 } as const;
        const pasted: BlueprintNoteValues = {
            belts: [{ id: 2, lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, lane_end: { kind: 'unknown' }, sharing: 'per_copy' }, { ingredient: null, stack_size: 1 }] }],
            inserters: [], chests: [], copy_offset: null,
            layout: { lines: [{ first: 9, place: 2, belt: 2, lane_lines: [2], pieces: [] }] },
        };
        const context = { pasted, row, entity_number: 9, copies: 2 };
        expect(noteText({ code: 'unread:lane-end', lane: 2 }, context)).toBe('the end of lane 1 is unknown. Set Lane end in the Layout view.');
        expect(noteText({ code: 'unread:sharing', lane: 2 }, context)).toBe('each copy has its own lane 1. Check Sharing in the Layout view.');
        expect(noteText({ code: 'unread:sharing', lane: 1 }, context)).toBe('');
    });

    it.each([
        ['dead_end', 'lane 1 has a dead end. Check Lane end in the Layout view.'],
        ['infinite', 'lane 1 has an infinite end. Check Lane end in the Layout view.'],
    ] as const)('states a known lane end of %s', (kind, words) => {
        const pasted: BlueprintNoteValues = {
            belts: [{ id: 2, lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, lane_end: { kind } }, { ingredient: null, stack_size: 1 }] }],
            inserters: [], chests: [], copy_offset: null,
            layout: { lines: [{ first: 9, place: 2, belt: 2, lane_lines: [1], pieces: [] }] },
        };
        expect(noteText({ code: 'unread:lane-end', lane: 1 }, {
            pasted, row: { list: 'belts', id: 2 }, entity_number: 9, copies: 1,
        })).toBe(words);
    });

    it('states the copy spacing and the chosen inserter ends', () => {
        const pasted: BlueprintNoteValues = {
            belts: [], chests: [], layout: { lines: [] }, copy_offset: { x: -3, y: 2 },
            inserters: [{ id: 5, source: { type: 'chest', id: 4 }, sink: { type: 'machine', id: 3 } }],
        };
        expect(noteText({ code: 'unread:copy-offset' }, { pasted, copies: 2 })).toBe(
            'the next copy stands 3 tiles west and 2 tiles south. Check Next copy stands in Configure.',
        );
        expect(noteText({ code: 'unread:inserter-ends' }, { pasted, row: { list: 'inserters', id: 5 }, copies: 1 })).toBe(
            'takes from Chest 4 and drops into Machine 3. Check Source and Destination in the Layout view.',
        );
    });

    it.each([
        [{ x: 0, y: -1 }, '1 tile north'],
        [{ x: 1, y: -2 }, '1 tile east and 2 tiles north'],
    ] as const)('uses the singular for a one-tile distance', (copy_offset, spacing) => {
        const pasted: BlueprintNoteValues = { belts: [], chests: [], inserters: [], layout: { lines: [] }, copy_offset };
        expect(noteText({ code: 'unread:copy-offset' }, { pasted, copies: 2 })).toBe(
            `the next copy stands ${spacing}. Check Next copy stands in Configure.`,
        );
    });


    it('uses a not-clocked prefix for a machine left out by the clock', () => {
        expect(notClockedText('circuit:wired-recipe')).toBe('not clocked: a circuit wire sets its recipe, so the site cannot tell what it makes.');
    });

    it('gives a left out drill the words of its note, and says what a belt it drops onto is taken for', () => {
        expect(leftOutDrillText('drill:no-target')).toBe('left out: it drops into nothing the site reads.');
        expect(leftOutDrillText('drill-left-out:target-has-no-id')).toBe('left out: what it drops into is left out.');
    });

    it.each<[NoteCode, string]>([
        ['drill:onto-belt', 'left out: it drops onto a belt in a way that the site does not take. The site takes a big mining drill that faces north and drops onto a turbo belt running east, four tiles before its dead end, with one inserter south of the last tile.'],
        ['drill:belt-several-drills', 'left out: more than one mining drill or recycler drops onto its belt. The site takes a belt with one drill.'],
        ['drill:belt-other-supply', 'left out: something else feeds its belt, or may feed it. The site takes a belt that only the drill supplies.'],
        ['drill:belt-bonus', 'left out: it drops onto a belt and has a mining speed or productivity bonus from modules, beacons or research. The site takes such a drill only without these two bonuses.'],
        ['drill:belt-stack', 'left out: it drops onto a belt, and the research does not give belt stacks of 4.'],
        ['drill:belt-copies', 'left out: it drops onto a belt, which the site takes only in a build of one copy.'],
        ['drill:belt-ore', 'left out: it drops onto a belt, which the site takes only from a drill that mines stone.'],
    ])('says why a drill onto a belt is left out, and that its lane is taken as full: %s', (code, words) => {
        expect(leftOutDrillText(code)).toBe(`${words} The site assumes this belt lane is full unless you set its supply rate.`);
        // the note itself keeps its words, and the count of the drills not imported names it
        expect(noteText({ code })).toBe(words);
        expect(leftOutLine('drills', { ...workerAnswerOfEntities([CHEST]), read: [{ name: 'drill', count: 1 }], notes: [{ code, entity_number: 7, please_check: false }] }))
            .toBe(`1 of the 1 read are not imported: 1 ${words.split('. ')[0].replace(/\.$/, '')}.`);
    });

    it('uses a note reason when a stated value causes a belt drill to be left out', () => {
        const reason = 'left out: it drops onto a belt and has a stated speed bonus. The site takes such a drill only without speed or productivity bonuses.';
        expect(noteText({ code: 'drill:belt-bonus', reason })).toBe(reason);
        expect(leftOutDrillText('drill:belt-bonus', reason)).toBe(`${reason} The site assumes this belt lane is full unless you set its supply rate.`);
        expect(leftOutLine('drills', { ...workerAnswerOfEntities([CHEST]), read: [{ name: 'drill', count: 1 }], notes: [{ code: 'drill:belt-bonus', entity_number: 7, please_check: false, reason }] }))
            .toBe('1 of the 1 read are not imported: 1 left out: it drops onto a belt and has a stated speed bonus.');
    });

    it('counts a drill whose belt waits for a lane as waiting for an answer', () => {
        const pasted = workerAnswerOfEntities([CHEST]);
        const held = { ...pasted.layout.held_back, drills: [{ id: 1 }] } as typeof pasted.layout.held_back;
        const layout = { ...pasted.layout, drills: [{ entity_number: 7, place: 1, drill: null }], held_back: held };
        expect(leftOutLine('drills', { ...pasted, read: [{ name: 'drill', count: 1 }], notes: [], layout })).toBe('1 of the 1 read are not imported: 1 wait for an answer.');
    });

    it('names in what is not read a recycler that is not clocked by its recycler note, and not one that has a row', () => {
        const entities = [{ entity_number: 1, name: 'recycler' }, { entity_number: 2, name: 'recycler', row: { list: 'machines' as const, id: 1 } }];
        const notes = [{ code: 'recycler:no-target' as NoteCode, entity_number: 1 }, { code: 'recycler:no-target' as NoteCode, entity_number: 2 }];
        expect(notReadText([], name, leftOutRows(notes, entities))).toBe('Not read: 1 × recycler (its results go into nothing the site reads).');
    });

    it('names in what is not read the machine the world keeps where a chest shares its entity number, as its box does', () => {
        // the checker's probe: the world keeps the first entity of a number, the machine, and draws its box
        const pasted = workerAnswerOfEntities([
            { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } },
            { entity_number: 1, name: 'wooden-chest', position: { x: 20.5, y: 20.5 }, direction: 4 },
        ]);
        expect(pasted.layout.not_clocked.map(box => box.name)).toEqual(['assembling-machine-2']);
        expect(notReadText(pasted.ignored, name, leftOutRows(pasted.notes, pasted.entities))).toBe('Not read: 1 × assembling-machine-2 (it has no recipe).');
    });

    it('explains the two spoilage priorities and the clock limitation', () => {
        const spoiled = 'inserter:spoiled-first' as string as NoteCode;
        expect(noteText({ code: spoiled })).toBe('it takes spoiled items first. The clock does not model spoiling.');

        const fresh = 'inserter:fresh-first' as string as NoteCode;
        expect(noteText({ code: fresh })).toBe('it takes fresh items first. The clock does not model spoiling.');
    });

    it('shows an output-line fallback as a sentence, then its reason, in place of the side-loaded words', () => {
        const fast = noteText({ code: 'drop:output-line-fallback', reason: 'Only turbo belts are modelled there; this line uses fast transport belts.' });
        expect(fast).toBe('its drop is not on the output lines. Only turbo belts are modelled there; this line uses fast transport belts.');
        expect(fast).not.toMatch(/ordinary drop|known limit/i);
        const loader = noteText({ code: 'drop:output-line-fallback', reason: 'A loader puts items onto this line; that is not modelled.' });
        expect(loader).toBe('its drop is not on the output lines. A loader puts items onto this line; that is not modelled.');
        expect(noteText({ code: 'drop:output-line-fallback' })).toBe('its drop is not on the output lines.');
    });

    it('asks each question by the label of its entity, never by a place', () => {
        const question = (kind: ImportQuestion['kind'], label: string, lane?: 1 | 2): ImportQuestion => ({ key: 'k', kind, subject: { label, entity_number: 9, ...(lane && { lane }) }, candidates: [] });
        expect(questionText(question('drill-ore', 'Drill 1'))).toBe('Drill 1 mines');
        expect(questionText(question('lane-item', 'Belt 2', 1))).toBe('Belt 2, lane 1 holds');
        expect(questionText(question('lane-sharing', 'Belt 2'))).toBe('Belt 2: do all copies use this belt?');
        expect(questionText(question('output-end', 'Belt 2'))).toBe('Belt 2: does its underground entrance continue past the blueprint?');
        expect(Object.keys(SHARING_ANSWER_TEXT)).toEqual(['shared', 'per_copy']);
        expect(Object.keys(OUTPUT_END_ANSWER_TEXT)).toEqual(['drain', 'shut']);
    });

    it('asks how many items a second leave a lane, with the item\'s name, and "items" while the lane\'s item is asked', () => {
        const rate = (item: string | undefined): ImportQuestion => ({ key: 'lane-export:9:1', kind: 'lane-export', subject: { label: 'Belt 3', entity_number: 9, lane: 1, ...(item ? { item: fixtureItem(item) } : {}) }, candidates: [] });
        expect(questionText(rate('electronic-circuit'), item => item.name.toUpperCase())).toBe('How many ELECTRONIC-CIRCUIT a second leave Belt 3, lane 1?');
        expect(questionText(rate(''), item => item.name.toUpperCase())).toBe('How many items a second leave Belt 3, lane 1?');
        expect(questionText(rate(undefined))).toBe('How many items a second leave Belt 3, lane 1?');
    });

    it('counts what was read and what was not, and names an entity by its row', () => {
        expect(readText([{ name: 'machine', count: 9 }, { name: 'inserter', count: 1 }, { name: 'beacon', count: 50 }])).toBe('Read: 9 machines, 1 inserter, 50 beacons.');
        expect(notReadText([{ name: 'constant-combinator', count: 14 }], name)).toBe('Not read: 14 × Constant combinator.');
        expect(notReadText([], name)).toBeNull();
        expect(notReadText([], name, [])).toBeNull();
    });

    it('names in the not-read line a machine left out because a circuit wire sets its recipe, with the reason', () => {
        const note = (entity_number: number): ImportNote => ({ code: 'circuit:wired-recipe', entity_number, please_check: false });
        const entities = [{ entity_number: 1, name: 'foundry' }, { entity_number: 2, name: 'foundry' }];
        const wired = leftOutRows([note(1), note(2)], entities);
        expect(wired).toEqual([{ name: 'foundry', count: 2, reason: 'a circuit wire sets its recipe' }]);
        expect(notReadText([{ name: 'constant-combinator', count: 14 }], name, wired)).toBe('Not read: 14 × Constant combinator, 2 × foundry (a circuit wire sets its recipe).');
        expect(notReadText([], name, leftOutRows([note(1)], entities))).toBe('Not read: 1 × foundry (a circuit wire sets its recipe).');
        expect(noteText({ code: 'circuit:wired-recipe' })).toBe('not read: a circuit wire sets its recipe, so the site cannot tell what it makes.');
        expect(noteText({ code: 'circuit:recipe' })).toBe('it is set to take its recipe from a circuit, and no wire reaches it. The site uses the recipe the blueprint holds.');
    });

    it('names entity rows and condenses contiguous selections into ranges', () => {
        expect(entityName({ entity_number: 4, name: 'stack-inserter', row: { list: 'inserters', id: 7 } }, name)).toBe('Inserter 7');
        expect(entityName({ entity_number: 6, name: 'rocket-silo', row: { list: 'chests', id: 1 } }, name)).toBe('Rocket silo 1');
        expect(entityName({ entity_number: 7, name: 'steel-chest', row: { list: 'chests', id: 2 } }, name)).toBe('Chest 2');
        expect(entityName({ entity_number: 8, name: 'infinity-chest', row: { list: 'chests', id: 3 } }, name)).toBe('Chest 3');
        const vehicles = ['car', 'tank', 'cargo-wagon'].map((vehicle, index) => entityName({ entity_number: 9 + index, name: vehicle, row: { list: 'chests', id: 1 } }, name));
        expect(vehicles).toEqual(['Car 1', 'Tank 1', 'Cargo wagon 1']);
        expect(entityName({ entity_number: 5, name: 'beacon' }, name)).toBe('Beacon');
        expect(entityName(undefined, name)).toBe('The build');
        expect(idsText([1, 2, 3, 5, 7, 8])).toBe('1 to 3, 5, 7 and 8');
    });

    it('says that an import takes the cargo out of its rocket silos, where it does', () => {
        const emptied = { type: 'rocket-silo', remove_cargo: true };
        expect(removedCargoText([{ type: 'car' }, { type: 'rocket-silo' }])).toBe('');
        expect(removedCargoText([{ type: 'car' }, emptied])).toBe('Cargo is taken out of the rocket silo continuously. ');
        expect(removedCargoText([emptied, emptied, { type: 'rocket-silo' }])).toBe('Cargo is taken out of 2 rocket silos continuously. ');
    });

    it('names in the not-read line a chest that no inserter touches, with the reason', () => {
        const note = (code: ImportNote['code'], entity_number: number): ImportNote => ({ code, entity_number, please_check: false });
        const notes = [note('chest:untouched', 5), note('world:off-grid', 6), note('chest:untouched', 15)];
        const entities = [{ entity_number: 5, name: 'infinity-chest' }, { entity_number: 6, name: 'beacon' }, { entity_number: 15, name: 'infinity-chest' }];
        const left_out = leftOutRows(notes, entities);
        expect(left_out).toEqual([{ name: 'infinity-chest', count: 2, reason: 'no inserter takes from it or drops into it' }]);
        expect(notReadText([{ name: 'constant-combinator', count: 2 }], name, left_out)).toBe('Not read: 2 × Constant combinator, 2 × infinity-chest (no inserter takes from it or drops into it).');
        expect(notReadText([], name, left_out)).toBe('Not read: 2 × infinity-chest (no inserter takes from it or drops into it).');
        expect(notReadText([], name, leftOutRows([note('world:off-grid', 6)], entities))).toBeNull();
        expect(noteText({ code: 'chest:untouched' })).toBe('left out: no inserter takes from it or drops into it.');
    });

    it('shows a speed with its beacons and modules, and a productivity as base, modules and research', () => {
        const row: ImportSpeed = { list: 'machines', id: 3, beacons: 8, modules: 4, productivity: { base: 50, modules: 0, research: 250, cap: 300 } };
        expect(speedText(199.75, row)).toBe('speed 199.75 (8 beacons, 4 modules)');
        expect(productivityText(300, row)).toBe('productivity 300 % = base 50 + modules 0 + research 250, at most 300');
        expect(productivityText(300, { ...row, productivity: { base: 50, modules: 0, research: 300, cap: 300 } })).toBe('productivity 300 % = base 50 + modules 0 + research 300, at most 300');
        expect(productivityText(10, { ...row, productivity: { base: 0, modules: 10, research: 0, cap: null } })).toBe('productivity 10 % = base 0 + modules 10 + research 0');
    });

    it('summarizes research in terms of the hands, lanes and recipes it affects', () => {
        expect(numbersUsedText({ mining_drill_productivity_bonus: 79990, inserter_stack_size_bonus: 3, bulk_inserter_capacity_bonus: 11, belt_stack_size_bonus: 3, recipes: {} }))
            .toBe('mining +79990 %, stack inserter 16, bulk inserter 12, inserter 4, belt stacks 4');

        expect(numbersUsedText(TEMPLATES[1].bonuses)).toBe('mining +30000 %, stack inserter 16, bulk inserter 12, inserter 4, belt stacks 4, 18 recipes with research productivity');
    });

});

describe('the stack sizes the import takes for belt lanes', () => {
    const lane = (place: number, lane: 1 | 2, ...feeders: string[]) => ({ line: 10 * place, place, lane, feeders });
    const bonuses = (belt_stack_size_bonus: number) => ({ ...TEMPLATES[0].bonuses, belt_stack_size_bonus });

    it('names each belt once for lanes with the same feeders, and says what the other lanes get', () => {
        const rows = [lane(1, 1, 'turbo-loader'), lane(1, 2, 'turbo-loader'), lane(3, 1, 'fast-inserter'), lane(3, 2, 'bulk-inserter', 'electric-mining-drill')];
        expect(singleItemLaneTexts(rows, bonuses(3), id => id.replaceAll('-', ' '))).toEqual([
            { line: 10, place: 1, text: 'Belt 1 gets stack size 1 on both lanes: what feeds it places single items (turbo loader).' },
            { line: 30, place: 3, text: 'Belt 3 gets stack size 1 on lane 1: what feeds it places single items (fast inserter).' },
            { line: 30, place: 3, text: 'Belt 3 gets stack size 1 on lane 2: what feeds it places single items (bulk inserter and electric mining drill).' },
        ]);
        expect(otherLanesText(bonuses(1))).toBe('Every other lane gets stack size 2, assumed from the research profile.');
        expect(assumedStacksText(bonuses(3))).toBe('The import assumes stack size 4 on belts, except on a lane that only single items reach.');
    });

    it('says nothing where the research gives no stacks', () => {
        expect(singleItemLaneTexts([lane(1, 1, 'turbo-loader')], bonuses(0), id => id)).toEqual([]);
        expect(assumedStacksText(bonuses(0))).toBeNull();
    });
});

it('describes why a folded belt pickup needs checking', () => {
    expect(noteText({ code: 'geometry:folded-lane-tie' })).toBe('its belt folds back past another pickup at the same place on the row. The clock checks it as one straight row.');
});

it.each([
    ['inserter-left-out:ground-drop', 'left out: it drops onto the ground. Dropping onto the ground is not supported.'],
    ['inserter-left-out:ground-pickup', 'left out: it picks up from the ground. Picking up from the ground is not supported.'],
    ['inserter-left-out:ground-both', 'left out: it picks up from and drops onto the ground. Items on the ground are not supported.'],
] as const)('has paste note words for %s', (code, words) => {
    expect(NOTE_CODES).toContain(code);
    expect(noteText({ code })).toBe(words);
});

it('says that the import chose the supply of a pickup in front of a belt that ends', () => {
    expect(NOTE_CODES).toContain('default:front-end-supply');
    expect(noteText({ code: 'default:front-end-supply' })).toBe(
        'the blueprint does not show if its belt stays full. The import chose “Full and kept fed” for Front-end supply. Check it in the Layout view.');
});

it('says which pickup in line with a belt is refused', () => {
    expect(noteText({ code: 'pickup:inline' })).toBe('it picks up in line with the belt, but not in front of the end of the belt. The clock generator does not take this pickup.');
});

it('tells the user how to fix an unknown recipe on its original blueprint entity', () => {
    expect(IMPORT_CAUSE_WORDS.paste({ code: 'unknown-recipe', recipe: 'modded-plate', entity_number: 42, dependencies: [], unresolved: [] }, name))
        .toBe('Machine 42 uses recipe “modded-plate”, which is missing from the recipe catalog. Choose a supported recipe in Factorio and paste again.');
});

it('preserves capitals in names of items requested at an unsupported quality', () => {
    expect(IMPORT_CAUSE_WORDS.requester({ entity_number: 42, reason: 'quality', quality: 'rare', item: 'armor' }, () => 'Power armor MK2'))
        .toContain('rare power armor MK2');
});
