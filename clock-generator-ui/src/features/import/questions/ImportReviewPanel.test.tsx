// @vitest-environment happy-dom
import { fireEvent, screen, within } from '@testing-library/react';
import { itemRef } from 'clock-generator/light';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { show } from '@/test/fixtures';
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

    // measured in a browser: the longest item names with a quality, each wrapped, take 133 pixels at a width of 700 and
    // 173 at 320, below a name line of 40
    it.each([['desktop', false, 133 + 8], ['phone', true, 173 + 40]] as const)('has room for two items and two supplies at %s width, and keeps the row at the scroll position', (_name, narrow, needed) => {
        const places = Array.from({ length: 200 }, (_, index) => index + 1);
        const { container, unmount, onScrollChange } = draw(beltRows(places), { narrow });
        const row_px = parseFloat(getComputedStyle(reviewRows(container)[0]).height);
        expect(row_px).toBeGreaterThanOrEqual(needed);
        expect(parseFloat(getComputedStyle(screen.getByRole('list', { name: 'Subjects' })).height)).toBe(200 * row_px);
        const list = container.querySelector<HTMLElement>('[data-review-list]')!;
        const inSight = () => reviewRows(container).filter(row => parseFloat(getComputedStyle(row).top) === 150 * row_px).map(row => row.getAttribute('data-review-row'));
        expect(inSight()).toEqual([]);
        list.scrollTop = 150 * row_px;
        fireEvent.scroll(list);
        expect(onScrollChange).toHaveBeenLastCalledWith(150 * row_px);
        expect(inSight()).toEqual(['Belt 151']);
        expect(reviewRows(container).length).toBeLessThan(50);
        unmount();
        // Back brings the position back
        const again = draw(beltRows(places), { narrow, scroll: 150 * row_px });
        expect(again.container.querySelector<HTMLElement>('[data-review-list]')!.scrollTop).toBe(150 * row_px);
        expect(reviewRows(again.container).map(row => row.getAttribute('data-review-row'))).toContain('Belt 151');
    });
});
