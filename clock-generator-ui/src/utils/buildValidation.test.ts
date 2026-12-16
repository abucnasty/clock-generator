import { itemRef as fixtureItem, type ItemRef } from 'clock-generator/light';
import { expect, it } from 'vitest';
import type { InserterCoverageIssue } from 'clock-generator/browser';
import { bufferChest, infinityChest, inserter } from '../test/fixtures';
import { buildValidationIssues, isRefused, validationCountLabel, type BuildValidationIssue } from './buildValidation';
import { createDefaultConfig, type ChestFormData } from './configForm/formData';
import { outputChestIssues, outputChestIssueTitle } from './outputChestIssues';
import { focusIdOf, problemsOf, PROBLEM_TEXT } from './firstProblem';

const empty = infinityChest(7, { remove_unfiltered_items: false });
const route = inserter(2, { stack_size: 1, source: { type: 'machine', id: 3 }, sink: { type: 'chest', id: 7 } });
const output: InserterCoverageIssue = { kind: 'missing_output_inserter', machine_id: 3, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, item_name: { name: "iron-gear-wheel", quality: "normal" }, fix_options: [{ type: 'infinity_chest', item_name: { name: "iron-gear-wheel", quality: "normal" } }] };
/** Nothing to report on machine 3 */
const none = { fieldProblems: [], coverage: [], chests: [], inserters: [], machines: [{ id: 3 }], chestIssues: [], coverageText: () => '' };
const collect = (chests: ChestFormData[] = [empty], coverage: InserterCoverageIssue[] = [], failure?: Parameters<typeof buildValidationIssues>[0]['failure']) => buildValidationIssues({
    ...none, coverage, chests, inserters: [route], chestIssues: outputChestIssues(chests, [route], []),
    coverageText: issue => `Machine ${issue.machine_id} missing ${issue.item_name.name}`, failure,
});
/** The default build's field problems: no target recipe, and machine 1 without one */
const config = createDefaultConfig();
const fieldProblems = problemsOf({ setpoint: config.setpoint, machines: config.machines });

it('merges schema and coverage reports into one blocking chest error with one focus target', () => {
    for (const diagnostics of [
        [{ kind: 'coverage' as const, issue: output }],
        [{ kind: 'field' as const, path: ['chests', 0, 'item_filter'], message: 'Enable removal' }],
    ]) {
        const issues = collect([empty], [output], { message: 'Check failed', diagnostics });
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({ source: 'chest', severity: 'error', blocksGeneration: true,
            text: outputChestIssueTitle({ kind: 'removal-disabled', chest: empty, index: 0 }) });
        expect(focusIdOf(issues[0].target!)).toBe(`validation-issue-${issues[0].id}`);
    }
});

it('keeps finite chest advice outside the error count and removes repaired chest errors', () => {
    expect(collect([bufferChest(7, { item_filter: { name: "iron-gear-wheel", quality: "normal" } })])[0]).toMatchObject({ severity: 'warning', blocksGeneration: false });
    expect(collect([{ ...empty, remove_unfiltered_items: true }])).toEqual([]);
    expect(collect([{ ...empty, item_filter: [{ item_name: { name: "iron-gear-wheel", quality: "normal" }, request_count: 100 }] }])).toEqual([]);
    expect(validationCountLabel(1)).toBe('1 check error');
    expect(validationCountLabel(2)).toBe('2 check errors');
});

it('retains real missing connections and their repair options while deduplicating check results', () => {
    const missing = { ...output, machine_id: 4 };
    const issues = collect([empty], [output, missing], { message: 'Missing coverage', diagnostics: [{ kind: 'coverage', issue: missing }] });
    expect(issues).toHaveLength(2);
    expect(issues[1].coverage).toEqual(missing);
    expect(issues[1].coverage?.fix_options).toHaveLength(1);
});

it('merges a field failure from Check with the live field issue and retains its edit action', () => {
    const issues = buildValidationIssues({ ...none, fieldProblems, machines: config.machines,
        failure: { message: 'Required recipe', diagnostics: [{ kind: 'field', path: ['setpoint', 'item'], message: 'Required' }] } });
    expect(issues.filter(issue => issue.id === 'target-item')).toHaveLength(1);
    expect(issues.find(issue => issue.id === 'target-item')?.fieldTarget).toEqual({ kind: 'target-item' });
    expect(issues.some(issue => issue.source === 'engine')).toBe(false);
});

it('points a field failure at the setpoint\'s item, with no live field issue beside it, to the target recipe', () => {
    const issues = buildValidationIssues({ ...none, machines: config.machines,
        failure: { message: 'Required item', diagnostics: [{ kind: 'field', path: ['setpoint', 'item'], message: 'Required' }] } });
    expect(issues.filter(issue => issue.id === 'target-item')).toHaveLength(1);
    expect(issues.find(issue => issue.id === 'target-item')?.fieldTarget).toEqual({ kind: 'target-item' });
    expect(issues.some(issue => issue.source === 'engine')).toBe(false);
});

it('does not hide an unrelated engine refusal behind an existing live error', () => {
    const issues = collect([empty], [], { message: 'Independent simulation refusal' });
    expect(issues).toHaveLength(2);
    expect(issues[1]).toMatchObject({ source: 'engine', text: 'Independent simulation refusal', blocksGeneration: true });
});

it('collects field problems before coverage, retaining engine order, game names and stable issue targets', () => {
    const input: InserterCoverageIssue = { ...output, kind: 'missing_input_inserter', machine_id: 4, item_name: { name: "iron-plate", quality: "normal" } };
    const itemLabel = (item: ItemRef) => item.name === 'iron-gear-wheel' ? 'Iron gear wheel' : 'Iron plate';
    const issues = buildValidationIssues({ ...none, fieldProblems, coverage: [output, input], machines: config.machines,
        coverageText: issue => (issue.kind === 'missing_input_inserter' ? PROBLEM_TEXT.missingInput : PROBLEM_TEXT.missingOutput)(
            issue.machine_id, issue.item_name, itemLabel),
    });
    expect(issues.map(issue => issue.source)).toEqual(['field', 'field', 'coverage', 'coverage']);
    expect(issues.map(issue => issue.text)).toEqual([
        PROBLEM_TEXT.noItem, PROBLEM_TEXT.machineWithoutRecipe(1),
        'Machine 3 has no inserter taking iron gear wheel out', 'Machine 4 has no source of iron plate',
    ]);
    expect(issues.slice(2).map(issue => focusIdOf(issue.target!))).toEqual([
        'validation-issue-coverage-issue-missing_output_inserter-3-iron-gear-wheel-normal',
        'validation-issue-coverage-issue-missing_input_inserter-4-iron-plate-normal',
    ]);
    expect(issues.slice(2).map(issue => issue.coverage)).toEqual([output, input]);
});

const pickup = { inserter_id: 1, belt_id: 1, item: fixtureItem('iron-plate'), lane_stack_sizes: [2], hand_size: null, item_stack_size: null };
const unmappedDrops = [{ inserter_id: 2, tiles: 4, unmapped: true as const }];
const drops = [{ inserter_id: 11, tiles: 2 }, { inserter_id: 12, tiles: 2 }];

// each advisory is the engine's data, or its words with the inserters they are about; the line is the site's words for its kind
it('lists each nonblocking advisory on one line', () => {
    const cases = [
        ['a belt pickup whose timing is not tested', { pickupsNotTested: [pickup] }, 'belt-pickup-not-tested', 'warning', 'calibration',
            'Belt pickup not tested', { kind: 'pickup-not-tested', pickups: [pickup] }],
        ['lanes the copies would share over capacity', { laneSharedByCopies: 'Over', laneSharedByCopiesInserters: [2, 5] }, 'lanes-shared-by-copies', 'warning', 'lanes',
            'Copies drop more than a shared lane carries', { kind: 'lanes-shared-by-copies', inserters: [2, 5], text: 'Over' }],
        ['an unmapped side load', { sideLoadedDrops: unmappedDrops }, 'side-loaded-drop', 'warning', 'drop',
            'Side loads not simulated', { kind: 'side-loaded-drop', drops: unmappedDrops }],
        ['a drop that side-loads onto another belt', { sideLoadedDrops: drops }, 'side-loaded-drop', 'warning', 'drop',
            'Drops onto a belt that side-loads', { kind: 'side-loaded-drop', drops }],
        ['lanes the drops fill exactly', { lanesExactlyFull: 'Full', lanesExactlyFullInserters: [3] }, 'lanes-exactly-full', 'info', 'lanes',
            'Lanes exactly full', { kind: 'lanes-exactly-full', inserters: [3], text: 'Full' }],
        ['the missing gap between copies', { copyGapNeeded: 'Gap' }, 'copy-gap-needed', 'info', 'drop',
            'Copies may drop onto the same belt', { kind: 'copy-gap-needed', text: 'Gap' }],
        ['an unchecked splitter route', { splitterRouteNote: 'The simulator supplies the downstream belts independently.' },
            'splitter-route-unchecked', 'warning', 'splitter', 'Clock unchecked across the splitter',
            { kind: 'splitter-route-unchecked', text: 'The simulator supplies the downstream belts independently.' }],
    ] as const;
    for (const [, input, id, severity, source, text, advisory] of cases) {
        const advice: BuildValidationIssue = { id, text, severity, blocksGeneration: false, source, advisory, target: { kind: 'validation-issue', id } };
        expect(buildValidationIssues({ ...none, ...input })).toEqual([advice]);
    }
});

it('lists no advisory where the engine has nothing to say', () => {
    expect(buildValidationIssues({ ...none, pickupsNotTested: [], laneSharedByCopies: null, laneSharedByCopiesInserters: [], sideLoadedDrops: [],
        lanesExactlyFull: null, copyGapNeeded: null, machinePrototypes: [] })).toEqual([]);
});

it('omits drop notes that only report a missing belt mapping', () => {
    expect(buildValidationIssues({ ...none, outputLineFallbacks: [
        { inserter: 1, copy: 1, kind: null }, { inserter: 1, copy: 2, kind: null }, { inserter: 2, copy: 1, kind: null },
    ] })).toEqual([]);
});

it('lists the machines of one kind of prototype warning as one line, and each kind as its own', () => {
    const issue = (machine_id: number, kind: 'unknown-prototype' | 'recipe-not-made') => ({ machine_id, kind, message: `${kind} ${machine_id}` });
    const issues = buildValidationIssues({ ...none, machines: [{ id: 1 }, { id: 2 }, { id: 3 }],
        machinePrototypes: [issue(1, 'recipe-not-made'), issue(2, 'unknown-prototype'), issue(3, 'recipe-not-made')] });
    expect(issues.map(({ id, text, severity, blocksGeneration, advisory }) => ({ id, text, severity, blocksGeneration, advisory }))).toEqual([
        { id: 'machine-prototype:recipe-not-made', text: "Machine can't craft its recipe", severity: 'warning', blocksGeneration: false,
            advisory: { kind: 'machine-prototype', problem: 'recipe-not-made', machines: [{ machine_id: 1, message: 'recipe-not-made 1' }, { machine_id: 3, message: 'recipe-not-made 3' }] } },
        { id: 'machine-prototype:unknown-prototype', text: 'Not a crafting machine of the game data', severity: 'warning', blocksGeneration: false,
            advisory: { kind: 'machine-prototype', problem: 'unknown-prototype', machines: [{ machine_id: 2, message: 'unknown-prototype 2' }] } },
    ]);
});

it('keeps advice beside an error and other advice, the error still blocking and the advice still not', () => {
    const both = buildValidationIssues({ ...none, pickupsNotTested: [pickup], failure: { message: 'Independent simulation refusal' } });
    expect(both.map(({ source, blocksGeneration }) => ({ source, blocksGeneration })))
        .toEqual([{ source: 'engine', blocksGeneration: true }, { source: 'calibration', blocksGeneration: false }]);
    expect(buildValidationIssues({ ...none, lanesExactlyFull: 'Full', copyGapNeeded: 'Gap' }).map(issue => issue.id))
        .toEqual(['lanes-exactly-full', 'copy-gap-needed']);
});

const opening = "No clock can hold this build's target:";
const machineLimit = 'Machine 1 (iron ore recycling) can make at most 720 crafts a second. Lower the target, or add machines or make them faster.';
const inserterLimit = 'Inserters 3, 4, 5 and 6 can bring at most 480 a second of iron ore into the build. Lower the target, or give the machines more inserters.';

it('lists each problem of a refusal as its own blocking error, with no config path, and opens them once', () => {
    const issues = buildValidationIssues({ ...none, failure: { message: `${opening} ${machineLimit} ${inserterLimit}`,
        diagnostics: [{ kind: 'refusal', opening, problems: [machineLimit, inserterLimit] }] } });
    expect(issues.map(issue => issue.text)).toEqual([machineLimit, inserterLimit]);
    expect(issues).toHaveLength(2);
    expect(issues.every(issue => issue.blocksGeneration && issue.severity === 'error' && issue.source === 'refusal')).toBe(true);
    expect(issues.map(issue => issue.lead)).toEqual([opening, opening]);
    expect(issues.some(issue => /target output|items per second/i.test(issue.text))).toBe(false);
    expect(new Set(issues.map(issue => issue.id)).size).toBe(2);
    expect(isRefused(issues)).toBe(true);
});

it('shows a refusal without an opening as the one problem it is', () => {
    const message = 'The current configuration cannot meet the setpoint. Total output capacity is 252.66 items/second, but the setpoint is 400 items/second.';
    const issues = buildValidationIssues({ ...none, failure: { message, diagnostics: [{ kind: 'refusal', problems: [message] }] } });
    expect(issues).toMatchObject([{ text: message, source: 'refusal', lead: undefined }]);
});

it('has no refusal once the build has changed: the check then no longer counts as its failure', () => {
    // App hands over `failure` only while the last check is for the build as it is
    expect(isRefused(buildValidationIssues({ ...none }))).toBe(false);
    expect(isRefused(collect([empty]))).toBe(false);
});

// the schema's errors keep a place to find, in the names the page shows
it('identifies the form field for each schema error', () => {
    const cases = [
        [['setpoint', 'items_per_second'], 'Items per Second: Required'],
        [['setpoint', 'item'], 'Item: Required'],
        [['machines', 1, 'recipe'], 'Machine 8 recipe: Required'],
        [['inserters', 0, 'source', 'pickup_layout'], 'Inserter 4 source pickup layout: Required'],
        [['belts', 0, 'lanes', 1, 'stack_size'], 'Belt 9 lane 2 stack size: Required'],
        [['chests', 0, 'item_filter', 1, 'item_name'], 'Chest 7 item filter 2 item name: Required'],
        [['chests', 0, 'item_filter'], 'Chest 7 item filter: Required'],
        [['overrides', 'terminal_swing_count'], 'Advanced settings terminal swing count: Required'],
        [[], 'Build: Required'],
    ] satisfies [unknown, unknown, ...unknown[]][];
    for (const [path, text] of cases) {
        const issues = buildValidationIssues({ ...none, machines: [{ id: 5 }, { id: 8 }], inserters: [inserter(4)], belts: [{ id: 9 }],
            chests: [empty], failure: { message: 'x', diagnostics: [{ kind: 'field', path, message: 'Required' }] } });
        expect(issues.at(-1)?.text).toBe(text);
    }
});

// a build of several identical copies is clocked as given: Build check notes it, and the note never blocks generation
it('notes a build of identical copies as an advisory of its own, which does not block generation', () => {
    const [note] = buildValidationIssues({ ...none, repeatedCopies: 'This build holds 9 identical copies.' });
    expect(note).toMatchObject({ id: 'repeated-copies', source: 'copies', severity: 'info', blocksGeneration: false,
        text: 'This build holds 9 identical copies.' });
    expect(buildValidationIssues({ ...none, repeatedCopies: null })).toEqual([]);
});

it('words a refused setpoint in the site\'s sentence, at the setpoint\'s recipe field, and keeps the engine\'s technical string out of the text', () => {
    const technical = 'not-counted-yet: item=jellynut-seed choice=jelly';
    const issues = collect([], [], { message: technical, diagnostics: [{ kind: 'field', path: ['setpoint', 'item'], message: technical,
        reason: { code: 'not-counted-yet', item: { name: "jellynut-seed", quality: "normal" }, choice: { name: "jelly", quality: "normal" } } }] });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ source: 'field', blocksGeneration: true, fieldTarget: { kind: 'target-item' },
        text: 'Item: jellynut-seed is not counted yet; choose jelly' });
    const none = collect([], [], { message: 'x', diagnostics: [{ kind: 'field', path: ['setpoint', 'item'], message: 'no-countable-output: recipe=sulfuric-acid',
        reason: { code: 'no-countable-output', recipe: 'sulfuric-acid' } }] });
    expect(none[0].text).toBe('Item: sulfuric-acid has no output a setpoint can count; choose another item');
});

it('reports ground inserters without blocking generation, below any blocking coverage error', () => {
    const row = { entity_number: 8, name: 'fast-inserter', end: 'drop', chained: false } as const;
    const issues = buildValidationIssues({ ...none, coverage: [output], groundInserters: [row] });
    expect(issues.map(issue => issue.blocksGeneration)).toEqual([true, false]);
    expect(issues[1]).toMatchObject({
        id: 'ground-inserters', severity: 'warning', advisory: { kind: 'ground-inserters', inserters: [row] },
    });
});
