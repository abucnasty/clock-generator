// @vitest-environment happy-dom
import { fireEvent, screen, within } from '@testing-library/react';
import { itemRef } from 'clock-generator/light';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageWidth, show } from '@/test/fixtures';
import { stopsOf, type ReviewFilter, type SessionRow } from '@/utils/importSessionModel';
import { ImportReviewPanel, type FixedBelt } from './ImportReviewPanel';

const NAMES = { item: { 'iron-plate': 'Iron plate', 'copper-plate': 'Copper plate' }, recipe: {} };
const ITEMS = { 1: itemRef('iron-plate'), 2: itemRef('copper-plate') };

const rowOf = (kind: 'lane-item' | 'lane-supply', place: number, lane: 1 | 2, extra: Partial<SessionRow> = {}): SessionRow => ({
    key: `${kind}:${place}:${lane}`, kind, subject: { kind: 'belt', place, first: place }, lane, override: undefined, candidates: [], blocking: false, editable: true,
    ...(kind === 'lane-item' ? { value: ITEMS[lane], source: 'answered' as const } : { value: 15, item: ITEMS[lane], source: 'default' as const }), ...extra,
});
/** The rows as the table gives them: every item before the first supply */
const beltRows = (places: number[]) => (['lane-item', 'lane-supply'] as const).flatMap(kind => places.flatMap(place => [rowOf(kind, place, 2), rowOf(kind, place, 1)]));
const fixedBelt = (place: number, lanes: (1 | 2)[] = [1, 2]): FixedBelt => ({ place, first: place, lanes: lanes.map(lane => ({ lane, item: ITEMS[lane] })) });

function draw(rows: SessionRow[], { fixed = [], filter = 'all', narrow = false, scroll = 0, drafts = [] }: { fixed?: FixedBelt[]; filter?: ReviewFilter; narrow?: boolean; scroll?: number; drafts?: string[] } = {}) {
    const onScrollChange = vi.fn(), onEdit = vi.fn();
    function Panel() {
        const [shown, setShown] = useState(filter);
        return <ImportReviewPanel stops={stopsOf(rows, drafts)} rows={rows} blocking_drafts={drafts} filter={shown} onFilterChange={setShown} scroll={scroll} onScrollChange={onScrollChange}
            nameOf={stop => stop.kind === 'belt' ? `Belt ${stop.place}` : stop.kind} onEdit={onEdit} onResume={null} fixed={fixed} narrow={narrow} />;
    }
    return { ...show(<Panel />, { names: NAMES }), onScrollChange, onEdit };
}
const reviewRows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-review-row]')];
const labels = (row: HTMLElement) => [...row.querySelectorAll('[data-review-key]')].map(value => value.getAttribute('aria-label'));

describe('the row of a belt in Review all', () => {
    it('shows its items and its supplies together, lane by lane', () => {
        const { container } = draw(beltRows([1, 2]));
        const rows = reviewRows(container);
        expect(rows.map(row => row.getAttribute('data-review-row'))).toEqual(['Belt 1', 'Belt 2']);
        expect(labels(rows[0])).toEqual(['Item lane 1, Iron plate, Answered', 'Supply lane 1, 15 a second, Default', 'Item lane 2, Copper plate, Answered', 'Supply lane 2, 15 a second, Default']);
        expect(screen.getAllByRole('button', { name: 'Edit Belt 1' })).toHaveLength(1);
        // the counts stay those of the keys
        expect(within(container).getByRole('radio', { name: 'Defaults 4' })).toBeDefined();
        expect(within(container).getByRole('radio', { name: 'All 8' })).toBeDefined();
    });

    it('shows a known item once, beside its supply, in every filter that shows the belt', async () => {
        const { container, user } = draw([rowOf('lane-supply', 1, 1)], { fixed: [fixedBelt(1), fixedBelt(2)] });
        expect(reviewRows(container).map(row => [row.getAttribute('data-review-row'), ...labels(row)])).toEqual([
            ['Belt 1', 'Item lane 1, Iron plate, Fixed', 'Supply lane 1, 15 a second, Default', 'Item lane 2, Copper plate, Fixed'],
            ['Belt 2', 'Item lane 1, Iron plate, Fixed', 'Item lane 2, Copper plate, Fixed'],
        ]);
        await user.click(within(container).getByRole('radio', { name: /^Defaults/ }));
        expect(reviewRows(container).map(labels)).toEqual([['Item lane 1, Iron plate, Fixed', 'Supply lane 1, 15 a second, Default']]);
    });

    it('is open where a supply has a mistake, and its Edit goes to the belt\'s items', async () => {
        const { container, user, onEdit } = draw(beltRows([1, 2]), { filter: 'open', drafts: ['lane-supply:2:1'] });
        expect(reviewRows(container).map(row => row.getAttribute('data-review-row'))).toEqual(['Belt 2']);
        await user.click(screen.getByRole('button', { name: 'Edit Belt 2' }));
        expect(onEdit).toHaveBeenCalledExactlyOnceWith({ kind: 'belt', place: 2, part: 'items' });
    });

    const places = Array.from({ length: 200 }, (_, index) => index + 1);
    const heightOf = (element: Element) => parseFloat(getComputedStyle(element).height);
    const listOf = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-review-list]')!;
    const scrollTo = (container: HTMLElement, top: number) => { listOf(container).scrollTop = top; fireEvent.scroll(listOf(container)); };
    /** The belts drawn from the top of the list as it is scrolled down, by where each row stands */
    const inSight = (container: HTMLElement, list_px: number) => reviewRows(container).filter(row => {
        const top = parseFloat(getComputedStyle(row).top), scrolled = listOf(container).scrollTop;
        return top + heightOf(row) > scrolled && top < scrolled + list_px;
    }).map(row => row.getAttribute('data-review-row'));
    const LIST_PX = 640;
    const atWidth = (width: number) => {
        vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(LIST_PX);
        pageWidth(width);
    };
    afterEach(() => { vi.restoreAllMocks(); pageWidth(1024); });

    // the heights are measured in a browser: the longest item names with a quality take 50 pixels on two lines, 133
    // where each wraps at a width of 700, and 173 at 320, below a name line of 40
    it.each([
        ['a wide', 1400, false, 64, 22], ['a middle', 800, false, 144, 17], ['a phone\'s', 320, true, 216, 15],
    ] as const)('has room for two items and two supplies at %s width, draws the rows in sight, and comes back to them', (_name, width, narrow, row_px, drawn) => {
        atWidth(width);
        const { container, unmount, onScrollChange } = draw(beltRows(places), { narrow });
        expect(reviewRows(container).map(heightOf)).toEqual(reviewRows(container).map(() => row_px));
        expect(heightOf(screen.getByRole('list', { name: 'Subjects' }))).toBe(200 * row_px);
        scrollTo(container, 150 * row_px);
        expect(onScrollChange).toHaveBeenLastCalledWith(150 * row_px);
        expect(inSight(container, LIST_PX)).toHaveLength(Math.ceil(LIST_PX / row_px));
        expect(inSight(container, LIST_PX)[0]).toBe('Belt 151');
        expect(reviewRows(container)).toHaveLength(drawn);
        unmount();
        // Back brings the position back
        const again = draw(beltRows(places), { narrow, scroll: 150 * row_px });
        expect(listOf(again.container).scrollTop).toBe(150 * row_px);
        expect(inSight(again.container, LIST_PX)[0]).toBe('Belt 151');
    });

    it('keeps the first row in sight when the window changes its width across the limit', () => {
        // from below the limit: happy-dom reports no change of a query that matched when it was first listened to
        atWidth(800);
        const { container, onScrollChange } = draw(beltRows(places));
        // a quarter of the row of Belt 151 is scrolled away
        scrollTo(container, 150.25 * 144);
        for (const [width, row_px] of [[1400, 64], [800, 144]] as const) {
            pageWidth(width);
            expect(heightOf(reviewRows(container)[0])).toBe(row_px);
            expect(listOf(container).scrollTop).toBe(150.25 * row_px);
            expect(onScrollChange).toHaveBeenLastCalledWith(150.25 * row_px);
            expect(inSight(container, LIST_PX)[0]).toBe('Belt 151');
            expect(inSight(container, LIST_PX).length).toBeGreaterThanOrEqual(Math.ceil(LIST_PX / row_px));
        }
    });
});
