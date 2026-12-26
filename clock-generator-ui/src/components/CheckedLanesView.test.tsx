// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { screen, within, fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CheckedLanes, LocalFeedEntry, SharedLaneCause } from 'clock-generator/browser';
import { names, show } from '../test/fixtures';
import { AUTOMATION_240, checkedOf, ELECTROMAGNETIC_330, MILITARY_240, STATES, viewOf } from '../test/checkedLanesFixtures';
import { rowSentenceShown } from '../utils/checkedLanes';
import { DIAGNOSTICS_COPY } from '../utils/diagnostics';
import { CauseHeadline, LaneDiagnostics, SharedLanesTable } from './CheckedLanesView';
import { rowView } from '../test/oneCopyBuild';
import { NINE_APART_MISSES, SIX_APART_MISSES } from '../test/oneCopyResults';
import { ONE_COPY_WORDS } from '../utils/missedSwings';

const game_names = names({ 'iron-gear-wheel': 'Iron gear wheel', 'copper-plate': 'Copper plate', 'automation-science-pack': 'Automation science pack',
    'accumulator': 'Accumulator', 'supercapacitor': 'Supercapacitor', 'military-science-pack': 'Military science pack', 'stone-wall': 'Stone wall',
    'piercing-rounds-magazine': 'Piercing rounds magazine', 'iron-plate': 'Iron plate' });

/** The table's rows below its header, each as its cells' text */
const bodyRows = (table: HTMLElement) => within(table).getAllByRole('row').slice(1);

/** A row's State cell: the engine's label, then its sentence where the table shows it */
const stateText = (row: CheckedLanes['rows'][number]) => row.label + (rowSentenceShown(row) ?? '');

/** Where each text is in the rendered text, in the order given; -1 where it is not there */
const placesIn = (text: string, parts: string[]) => parts.map(part => text.indexOf(part));

describe('a clock without a cause', () => {
    it('uses the lane roles to label an assumed end and shows each checked lane once', () => {
        const stable = checkedOf(AUTOMATION_240, 'time_study_windows');
        const { container } = show(<LaneDiagnostics clock={viewOf(AUTOMATION_240, 'time_study_windows')} />, { names: game_names });
        expect(container.querySelector('[data-checked-line]')).toBeNull();
        expect(screen.queryByRole('button')).toBeNull();
        const rows = bodyRows(screen.getByRole('table', { name: 'Shared lanes' }));
        expect(rows.map(row => within(row).getByRole('rowheader').textContent))
            .toEqual(stable.rows.map(row => 'Belt ' + row.belt_id + ', lane ' + row.lane));
        expect(rows[2].textContent).toContain('Infiniteassumed from its role');
        rows.forEach((row, index) => {
            expect(row.textContent!.endsWith(stateText(stable.rows[index]))).toBe(true);
            if (rowSentenceShown(stable.rows[index]) === null) expect(row.textContent).not.toContain(stable.rows[index].sentence);
        });
    });


    it('that was not run with the copies as one copy alone does not hold: no line, the rows\' label alone, and never "holds"', async () => {
        const not_run = checkedOf(AUTOMATION_240, 'takt_batches_observed_swings_4');
        const { container } = show(<LaneDiagnostics clock={viewOf(AUTOMATION_240, 'takt_batches_observed_swings_4')} />, { names: game_names });
        expect(container.textContent).not.toContain(not_run.line.sentence);
        expect(container.querySelector('[data-checked-line]')).toBeNull();
        const rows = bodyRows(screen.getByRole('table'));
        expect(rows).toHaveLength(3);
        for (const row of rows) expect(row.textContent!.endsWith('Not run with the copies')).toBe(true);
        expect(container.textContent).not.toContain('so the copies are not run');
        expect(container.textContent).not.toMatch(/holds/i);
    });

    it('drops into chests: the line is only the engine\'s sentence that names the chest, and no output lane has a row', async () => {
        const chests = checkedOf(ELECTROMAGNETIC_330, 'takt_batches_observed');
        const { container } = show(<LaneDiagnostics clock={viewOf(ELECTROMAGNETIC_330, 'takt_batches_observed')} />, { names: game_names });
        expect(container.querySelector('[data-checked-line]')!.textContent).toBe(chests.line.output_chests_text);
        expect(container.textContent).not.toContain(chests.line.sentence);
        const rows = bodyRows(screen.getByRole('table', { name: 'Shared lanes' }));
        expect(rows.map(row => within(row).getAllByRole('cell')[0].textContent)).toEqual(['Input', 'Input']);
        expect(rows.map(row => within(row).getAllByRole('cell')[1].textContent)).toEqual(['Accumulator', 'Supercapacitor']);
    });

    it('drops onto two plain output belts: no line, and two rows whose rate fits, each with the engine\'s sentence', async () => {
        const plain = checkedOf(MILITARY_240, 'coordinated_sources');
        const { container } = show(<LaneDiagnostics clock={viewOf(MILITARY_240, 'coordinated_sources')} />, { names: game_names });
        expect(container.querySelector('[data-checked-line]')).toBeNull();
        expect(container.textContent).not.toContain(plain.line.sentence);
        const fits = bodyRows(screen.getByRole('table')).filter(row => row.getAttribute('data-lane-state') === 'rate_fits');
        expect(fits.map(row => within(row).getByRole('rowheader').textContent)).toEqual(['Belt 1, lane 1', 'Belt 2, lane 1']);
        for (const [index, row] of fits.entries()) {
            const engine = plain.rows.filter(it => it.state.kind === 'rate_fits')[index];
            expect(row.textContent).toContain(engine.label);
            expect(row.textContent).toContain(engine.sentence);
        }
        expect(screen.getByText('6 lanes · 2 by rate only · 4 hold')).toBeTruthy();
    });

    it('of a build of one copy says that it shares no lane, and has no table', () => {
        const one = { ...viewOf(AUTOMATION_240, 'time_study_windows'), copies: 1, checkedLanes: undefined };
        const { container } = show(<LaneDiagnostics clock={one} />, { names: game_names });
        expect(container.textContent).toBe('A build of one copy shares no lane.');
        expect(show(<LaneDiagnostics clock={{ ...one, copies: 0.5 }} />, { names: game_names }).container.textContent).toBe('The build has no second copy.');
        expect(screen.queryByRole('button')).toBeNull();
        expect(screen.queryByRole('table')).toBeNull();
    });

    it('of a result kept before the engine checked the shared lanes says so, and has no table', () => {
        const view = viewOf(AUTOMATION_240, 'time_study_windows');
        const kept = { ...view, checkedLanes: undefined, assumptions: { ...view.assumptions, lanes: undefined } };
        const { container } = show(<LaneDiagnostics clock={kept} />, { names: game_names });
        expect(container.textContent).toBe(DIAGNOSTICS_COPY.keptBefore);
        expect(screen.queryByRole('table')).toBeNull();
    });
});

describe('a clock with a cause', () => {
    it('of 72 ticks shows its headline and pictures, then the table open without a click', () => {
        const short = checkedOf(AUTOMATION_240, 'euclidean_swings');
        const cause = short.cause!;
        const { container } = show(<LaneDiagnostics clock={viewOf(AUTOMATION_240, 'euclidean_swings')} />, { names: game_names });
        const text = container.textContent!;
        const parts = [cause.headline.text, 'Missed swings, copy by copy', 'The 65 window cycles of copy 2', 'Read this as text', 'Shared lanes'];
        const places = placesIn(text, parts);
        expect(places.every(place => place >= 0)).toBe(true);
        expect(places).toEqual([...places].sort((a, b) => a - b));
        expect(screen.queryByRole('button', { name: 'What was checked' })).toBeNull();
        const rows = bodyRows(screen.getByRole('table', { name: 'Shared lanes' }));
        expect(rows.map(row => row.getAttribute('data-lane-state'))).toEqual(short.rows.map(row => row.state.kind));
        rows.forEach((row, index) => expect(row.textContent).toContain(stateText(short.rows[index])));
    });

    it('of 216 ticks, at a full join, shows its headline and pictures: no spacing where the engine gives none', () => {
        const join = checkedOf(AUTOMATION_240, 'takt_batches_observed');
        const cause = join.cause!;
        expect(cause.spacing).toBeNull();
        const { container } = show(<LaneDiagnostics clock={viewOf(AUTOMATION_240, 'takt_batches_observed')} />, { names: game_names });
        const text = container.textContent!;
        expect(text).not.toContain('Travel between copies');
        const places = placesIn(text, [cause.headline.text, 'Missed swings, copy by copy', 'The 63 window cycles of copies 4 and 8', 'Read this as text', 'Shared lanes']);
        expect(places.every(place => place >= 0)).toBe(true);
        expect(places).toEqual([...places].sort((a, b) => a - b));
        expect(screen.getByText('3 lanes · 1 join full · 2 take less')).toBeTruthy();
    });
});

describe('on a narrow page', () => {
    it('gives each lane a block: the lane and its state first, then the columns as names and values, with nothing beside it', () => {
        const short = checkedOf(AUTOMATION_240, 'euclidean_swings');
        show(<SharedLanesTable checked={short} lanes={AUTOMATION_240.lanes} level={4} narrow />, { names: game_names });
        expect(screen.queryByRole('table')).toBeNull();
        const list = screen.getByRole('list', { name: 'Shared lanes' });
        const blocks = within(list).getAllByRole('listitem');
        expect(blocks).toHaveLength(short.rows.length);
        blocks.forEach((block, index) => {
            const row = short.rows[index];
            const text = block.textContent!;
            // the lane, then the engine's label and sentence, then the other columns
            const places = [`Lane Belt ${row.belt_id}, lane ${row.lane}`, row.label, row.sentence, 'Role', 'Item', 'End', 'Planned for the 9 copies', 'Supply rate']
                .map(part => text.indexOf(part));
            expect(places.every(place => place >= 0)).toBe(true);
            expect(places).toEqual([...places].sort((a, b) => a - b));
        });
        expect(within(blocks[2]).getByText('Automation science pack')).toBeTruthy();
        expect(blocks[2].textContent).toContain('Infiniteassumed from its role');
    });
});

it('shows each checked lane state with its engine label and sentence', () => {
    for (const [key, { row, lanes, copies }] of Object.entries(STATES)) {
        const checked = { line: { copies }, rows: [row], cause: null } as unknown as CheckedLanes;
        const { unmount } = show(<SharedLanesTable checked={checked} lanes={lanes} level={4} />, { names: game_names });
        const [shown] = bodyRows(screen.getByRole('table', { name: 'Shared lanes' }));
        expect(within(shown).getByRole('rowheader').textContent).toBe(`Belt ${row.belt_id}, lane ${row.lane}`);
        const state = within(shown).getAllByRole('cell').at(-1)!;
        expect(state.textContent, key).toBe(stateText(row));
        unmount();
    }
});

it('shows "copy spacing assumed" with the step beside a labelled row\'s state, on the table and on a narrow page, and not on a row without it', () => {
    const { row, lanes, copies } = Object.values(STATES).find(it => it.row.state.kind === 'holds')!;
    const labelled = { ...row, copy_spacing_assumed: { step_tiles: 19 } };
    for (const narrow of [false, true]) {
        const checked = { line: { copies }, rows: [labelled, { ...row, lane: row.lane === 1 ? 2 : 1 }], cause: null } as unknown as CheckedLanes;
        const { container, unmount } = show(<SharedLanesTable checked={checked} lanes={lanes} level={4} narrow={narrow} />, { names: game_names });
        const shown = [...container.querySelectorAll('[data-copy-spacing-assumed]')];
        expect(shown.map(it => it.textContent)).toEqual(['Copy spacing assumed: copies 19 tiles apart']);
        unmount();
    }
});

describe("Lane diagnostics for one copy", () => {
    const game_names = names({ 'iron-gear-wheel': 'Iron gear wheel', 'copper-plate': 'Copper plate', 'automation-science-pack': 'Automation science pack' });

    /** The text a sighted reader sees: the container's text without what a closed disclosure folds away (its summary stays) */
    function visibleText(container: HTMLElement): string {
        const copy = container.cloneNode(true) as HTMLElement;
        for (const details of copy.querySelectorAll('details:not([open])')) {
            for (const child of [...details.children]) if (child.tagName !== 'SUMMARY') child.remove();
        }
        return copy.textContent ?? '';
    }

    /** Every word of the page that a reader, a screen reader or a pointer can reach: the text, the labels and the tooltips */
    function everyWord(container: HTMLElement): string {
        const details = container.querySelector('details') as HTMLDetailsElement | null;
        if (details) details.open = true;
        const labels = [...container.querySelectorAll('[aria-label]')].map(it => it.getAttribute('aria-label'));
        const tips = [...container.querySelectorAll('title')].map(it => it.textContent);
        return [container.textContent, ...labels, ...tips].join('\n');
    }

    const COPY_WORD = /cop(y|ies)/i;
    const missing = rowView(NINE_APART_MISSES, 9, 'takt_batches_observed_swings_2');
    /** The chips of picture one: their heads and the swings each misses */
    const chipsOf = (container: HTMLElement) => ({
        chips: [...container.querySelectorAll('[data-picture="inserters"] [data-chip]')].map(it => it.getAttribute('data-chip')),
        heads: [...container.querySelectorAll('[data-picture="inserters"] text')].map(it => it.textContent),
    });

    describe('Diagnostics of a build of one copy that misses swings on a lane its inserters share', () => {
        it('names the inserter and its machine, and has no word about a copy anywhere on the lane parts', () => {
            const { container } = show(<LaneDiagnostics clock={missing} />, { names: game_names });
            const text = everyWord(container);
            expect(text).toContain('Inserter 3 into machine 2 misses 16 of 130 swings');
            expect(text).not.toMatch(COPY_WORD);
        });

        it('draws a bar for each inserter on the lane, in order along the belt, with the tiles between them', () => {
            const { container } = show(<LaneDiagnostics clock={missing} />, { names: game_names });
            expect(visibleText(container)).toContain(ONE_COPY_WORDS.pictureOne);
            const { chips, heads } = chipsOf(container);
            expect(chips).toEqual(['0', '16', '0', '0', '0', '0', '0', '0', '0']);
            expect(heads).toContain('Inserter');
            expect(heads.filter(it => /^\d+$/.test(it ?? '')).slice(0, 9)).toEqual(['1', '3', '5', '7', '9', '11', '13', '15', '17']);
            const picture = container.querySelector('[data-picture="inserters"]')!;
            expect(picture.textContent).toContain('9 tiles between inserters');
            expect(picture.textContent).toContain('swings missed, of 130 each');
            expect(container.querySelector('[data-picture="copies"]')).toBeNull();
            // the clock alone makes every swing: nothing more to say under picture one
            expect([...container.querySelectorAll('figcaption')].map(it => it.textContent)).toEqual(['Each cell is one window cycle. A grey cell is a window cycle with every swing made.']);
        });

        it('names two inserters that miss swings: two bars, the others 0, and a headline with each count', () => {
            const two = rowView(SIX_APART_MISSES, 6);
            const { container } = show(<LaneDiagnostics clock={two} />, { names: game_names });
            expect(chipsOf(container).chips).toEqual(['0', '0', '64', '38', '0', '0', '0', '0', '0']);
            expect(container.querySelector('[data-cause-headline]')!.textContent).toBe('Inserter 5 into machine 3 misses 64 of 378 swings, and inserter 7 into machine 4 misses 38 of 378');
            expect(container.querySelector('[data-picture="inserters"]')!.textContent).toContain('6 tiles between inserters');
            expect(screen.getByText('The 63 window cycles of each inserter')).toBeTruthy();
            expect(everyWord(container)).not.toMatch(COPY_WORD);
        });

        it('"Read this as text" says each inserter that misses, with the share of each item, in the page\'s words', () => {
            const { container } = show(<LaneDiagnostics clock={missing} />, { names: game_names });
            fireEvent.click(screen.getByText('Read this as text'));
            const details = container.querySelector('[data-read-as-text]') as HTMLDetailsElement;
            details.open = true;
            expect(details.textContent).toBe('Read this as textInserter 3 into machine 2 misses 16 of its 130 swings in 65 window cycles: 9 with copper plate and 7 with iron gear wheel.');
        });
    });

    it('names the output inserter at a full join when the engine gives it no number', () => {
        const original = NINE_APART_MISSES.cause!;
        const takers = [{ copy: 1, inserter_id: 0, missed: 4, swings: 54, items: [{ item: fixtureItem('copper-plate'), missed: 4, swings: 54 }] }];
        const cause: SharedLaneCause = { ...original, kind: 'join', where: { ...original.where, data: { takers } } };
        const { container } = show(<CauseHeadline cause={cause} clock={missing} />);
        expect(container.textContent).toBe('Output inserter misses 4 of 54 swings');
    });
});

it('names each specialized output container by its type and ID', () => {
    const clock = viewOf(ELECTROMAGNETIC_330, 'takt_batches_observed');
    const checked_lanes = clock.checkedLanes!;
    const line = { ...checked_lanes.line, copies: 1, output_chests: [
        { chest_id: 4, kind: 'car', items: [] },
        { chest_id: 5, kind: 'cargo-wagon', items: [] },
        { chest_id: 6, kind: '', items: [] },
    ] };
    const { container } = show(<LaneDiagnostics clock={{ ...clock, copies: 1, checkedLanes: { ...checked_lanes, line } }} />);
    expect(container.querySelector('[data-checked-line]')?.textContent).toContain('The output goes into car 4, cargo wagon 5 and chest 6.');
});

// automation science 120 with foundries: each copy's assembler takes copper plate and gears off belt 1, which an inserter of the copy
// fills from its own foundry (the engine's local_feeds of the sample)
const LOCAL_FEEDS: LocalFeedEntry[] = [
    { belt_id: 1, lane: 1, item: { name: 'copper-plate', quality: 'normal' }, copies: 9, taker_ids: [3], possible_dropper_ids: [2], evidence_status: 'unknown',
        reason: 'local_delivery_not_modelled', label: 'Not modelled',
        sentence: 'Each copy has its own feed of copper plate to the inserter that takes copper plate and iron gear wheel; the check does not test whether it arrives in time.' },
    { belt_id: 1, lane: 2, item: { name: 'iron-gear-wheel', quality: 'normal' }, copies: 9, taker_ids: [3], possible_dropper_ids: [1], evidence_status: 'unknown',
        reason: 'local_delivery_not_modelled', label: 'Not modelled',
        sentence: 'Each copy has its own feed of iron gear wheel to the inserter that takes copper plate and iron gear wheel; the check does not test whether it arrives in time.' },
];

describe('the feeds of each copy', () => {
    const withFeeds = <T extends { assumptions?: object }>(view: T) => ({ ...view, assumptions: { ...view.assumptions, localFeeds: LOCAL_FEEDS } }) as T;
    const feedsShown = (container: HTMLElement) => [...container.querySelectorAll('[data-local-feed]')].map(feed => [
        feed.getAttribute('data-local-feed'), feed.querySelector('[data-local-feed-label]')!.textContent, feed.querySelector('[data-local-feed-sentence]')!.textContent]);
    const expected = LOCAL_FEEDS.map(feed => [`${feed.belt_id}/${feed.lane}`, 'Not modelled', feed.sentence]);

    it('are shown below the table as not modelled, with the engine\'s sentence, and change neither the table nor its count of lanes', () => {
        const view = viewOf(AUTOMATION_240, 'time_study_windows');
        const plain = show(<LaneDiagnostics clock={view} />, { names: game_names });
        const count = plain.container.querySelector('[data-lanes-count]')!.textContent;
        const table = screen.getByRole('table', { name: 'Shared lanes' }).textContent;
        expect(plain.container.querySelector('[data-local-feeds]')).toBeNull();
        plain.unmount();
        const { container } = show(<LaneDiagnostics clock={withFeeds(view)} />, { names: game_names });
        expect(feedsShown(container)).toEqual(expected);
        expect([...container.querySelectorAll('[data-local-feed-item]')].map(item => item.textContent)).toEqual(['Copper plate', 'Iron gear wheel']);
        expect(within(container.querySelector('[data-local-feeds]') as HTMLElement).getByText('Local per-copy feeds')).toBeTruthy();
        expect(container.querySelector('[data-lanes-count]')!.textContent).toBe(count);
        expect(screen.getByRole('table', { name: 'Shared lanes' }).textContent).toBe(table);
        expect(container.textContent!.indexOf('Local per-copy feeds')).toBeGreaterThan(container.textContent!.indexOf(table!));
    });

    it('are shown under the one sentence of a clock with no table', () => {
        const view = viewOf(AUTOMATION_240, 'time_study_windows');
        const kept = { ...view, checkedLanes: undefined, assumptions: { ...view.assumptions, lanes: undefined, localFeeds: LOCAL_FEEDS } };
        const { container } = show(<LaneDiagnostics clock={kept} />, { names: game_names });
        expect(container.querySelector('[data-lanes-sentence]')!.textContent).toBe(DIAGNOSTICS_COPY.keptBefore);
        expect(feedsShown(container)).toEqual(expected);
        expect(screen.queryByRole('table')).toBeNull();
    });
});
