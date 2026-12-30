import { useState } from 'react';
import { isItemRef, type ItemRef } from 'clock-generator/light';
import { OUTPUT_END_ANSWER_TEXT } from '@/utils/blueprintPaste';
import type { SessionLayout, SessionRow, SessionSource, Stop } from '@/utils/importSessionModel';
import type { RouteAnswer } from '@/utils/layoutRouteCanvas';
import { laneItemAt, pictureOf, questionLayoutFeed } from '@/utils/questionLayoutFeed';
import type { PastedBlueprint } from '@/worker/types';
import { beltLaneLabel } from '@/utils/entityLabel';
import type { FixedBelt, ReviewSummary } from './ImportReviewPanel';
import type { LayoutRouteMode } from '@/components/LayoutRouteView';
import { wordValue } from './importPanelWords';

/** The id of the heading of the subject below the picture: the dialog focuses it on open, and Skip to question goes there */
export const SUBJECT_HEADING = 'import-subject-heading';

interface PictureGeometry {
    key: string;
    feed: ReturnType<typeof questionLayoutFeed>;
    lines: LayoutRouteMode['lines'];
    drills: NonNullable<LayoutRouteMode['drills']>;
    route_pieces: LayoutRouteMode['route_pieces'];
    clocked_key: string;
    entrances_key: string;
    entrances: readonly number[] | undefined;
}

/**
 * What the canvas is built from, kept per paste text: the whole paste's lists, lines, drills and route pieces keep their
 * identity across answers and rechecks, so an answer repaints the overlay and never rebuilds the spatial index. Only an
 * answer that changes which machines are clocked, which drills are left out or what the machines make (a fixed recipe) builds it again. The entrances
 * follow the selected result, by value.
 */
export function useImportPicture(pasted: PastedBlueprint, paste_key: string): PictureGeometry {
    const picture = pictureOf(pasted);
    const layout = picture.layout as SessionLayout;
    const entrances = (pasted.layout as SessionLayout).unpaired_output_entrances ?? layout.unpaired_output_entrances;
    const entrances_key = JSON.stringify(entrances ?? null);
    const clocked_key = JSON.stringify([layout.not_clocked, layout.left_out_drills, picture.machines.map(machine => machine.recipe)]);
    const fresh = (): PictureGeometry => ({
        key: paste_key, feed: questionLayoutFeed(picture), lines: layout.lines, drills: layout.drills,
        route_pieces: layout.route_pieces as LayoutRouteMode['route_pieces'], clocked_key, entrances_key, entrances,
    });
    const [kept, setKept] = useState(fresh);
    // another paste, other machines, left-out drills or recipes, or the first reply of this one that brings the route pieces: built again
    if (kept.key !== paste_key || kept.clocked_key !== clocked_key || (kept.route_pieces === undefined && layout.route_pieces !== undefined)) {
        const next = fresh();
        setKept(next);
        return next;
    }
    if (kept.entrances_key !== entrances_key) {
        const next = { ...kept, entrances_key, entrances };
        setKept(next);
        return next;
    }
    return kept;
}

/**
 * What the drawing says of the answers: each belt's lane items, by its line's first piece, and each output entrance's
 * answer or default.
 */
export function routeAnswersOf(rows: readonly SessionRow[], source: SessionSource, lines: LayoutRouteMode['lines']): ReadonlyMap<number, RouteAnswer> {
    const answers = new Map<number, RouteAnswer>();
    const firsts = new Set(rows.flatMap(row => row.kind === 'lane-item' ? [row.subject.first] : []));
    for (const line of lines) {
        const item = (lane: 1 | 2) => {
            const row = rows.find(it => it.kind === 'lane-item' && it.subject.first === line.first && it.lane === lane);
            if (row !== undefined && row.value !== null && !isItemRef(row.value)) return 'open';
            const value = row === undefined ? laneItemAt(source, line.first, lane) : row.value;
            return isItemRef(value) ? { name: value.name, quality: value.quality } : null;
        };
        const lanes = [item(1), item(2)] as const;
        if (firsts.has(line.first) || lanes[0] !== null || lanes[1] !== null) answers.set(line.first, { lanes });
    }
    for (const row of rows) {
        if (row.kind !== 'output-end' || row.entrance === undefined) continue;
        const value = wordValue(row.override ?? row.value);
        if (value === 'drain' || value === 'shut') answers.set(row.entrance, { end: OUTPUT_END_ANSWER_TEXT[value].split(' (')[0] });
    }
    return answers;
}

/** Each belt's lanes with an item and no lane question (a belt can have one asked lane and one fixed): Review all shows them as Fixed */
export function fixedBeltsOf(rows: readonly SessionRow[], source: SessionSource, lines: LayoutRouteMode['lines']): FixedBelt[] {
    const asked = new Set(rows.flatMap(row => row.kind === 'lane-item' ? [`${row.subject.first}:${row.lane}`] : []));
    return lines.flatMap(line => {
        const lanes = ([1, 2] as const).flatMap(lane => {
            if (asked.has(`${line.first}:${lane}`)) return [];
            const item = laneItemAt(source, line.first, lane);
            return item === null ? [] : [{ lane, item }];
        });
        return lanes.length === 0 ? [] : [{ place: line.place, first: line.first, lanes }];
    });
}

/**
 * What Review all says above its subjects: the scope (the whole paste, a section or its product), the lanes where the
 * selection is cut, and the settings (the research profile, and the circuit filters to check)
 */
export function reviewSummariesOf({ pasted, itemLabel, profile, filter_checks, scope_stop }: {
    pasted: PastedBlueprint;
    itemLabel: (item: ItemRef) => string;
    profile: string;
    filter_checks: number;
    /** Where the scope is chosen, where it can be */
    scope_stop: Stop | null;
}): ReviewSummary[] {
    const units = pasted.selection?.units ?? [];
    const section = units.length === 0 ? -1 : pasted.parts.findIndex(part => units.every(unit => part.units.includes(unit)));
    const part = pasted.parts[section];
    const where = units.length === 0 ? 'Whole paste' : section < 0 ? 'Part of the paste'
        : `Section ${section + 1}${units.length < part.units.length ? `, ${units.length} of ${part.units.length} ${part.copies === undefined ? 'groups' : 'copies'}` : ''}`;
    const product = pasted.selection?.product;
    const summaries: ReviewSummary[] = [{ name: 'Scope', text: product == null ? where : `${where}, ${itemLabel(product)}`, stop: scope_stop }];
    const cuts = pasted.selection?.lanes ?? [];
    if (cuts.length > 0) summaries.push({ name: 'Cuts', stop: scope_stop,
        text: cuts.map(lane => `${lane.role === 'takes' ? 'takes from' : 'drops on'} ${beltLaneLabel(lane.place, lane.lane)}`).join('; ') });
    summaries.push({ name: 'Settings', stop: { kind: 'settings' },
        text: [`Research: ${profile}`, ...(filter_checks > 0 ? [`${filter_checks} circuit filter ${filter_checks === 1 ? 'check' : 'checks'}`] : [])].join('; ') });
    return summaries;
}
