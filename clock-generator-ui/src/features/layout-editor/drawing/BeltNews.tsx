import { useEffect, useRef } from 'react';
import { useNotify } from '@/hooks/useMessages';
import { LANE_FACT_COPY } from '@/utils/laneFacts';
import { useBuildEditor } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { takeNews, wordsOfNotices } from './newsOfEdits';

/** The last edit until its build is read: only a read knows which belts it joined */
interface Joining { placed: ReadonlySet<number>; words: readonly string[]; before: BuildFacts }

/** The ends of lanes that an edit made count for tiles that they did not count for: a stated end goes for the whole belt */
function joinedEnds({ placed, before }: Joining, facts: BuildFacts, entities: readonly EditorEntity[]): string[] {
    const belts = new Set(entities.flatMap(entity => facts.beltOf(entity) ?? []));
    const by_number = new Map(entities.map(entity => [entity.entity_number, entity]));
    return [...belts].flatMap(({ tiles, lanes }) => lanes.flatMap(({ lane, stated: { lane_end = [] } }) => lane_end.flatMap(({ value, tiles: on }) => {
        // a copy brings what it states along
        const is_brought = on.some(tile => placed.has(tile));
        const isNew = (tile: number) => placed.has(tile) ? !is_brought
            : !before.beltOf(by_number.get(tile)!)?.lanes[lane - 1].stated.lane_end?.some(one => one.value === value);
        return tiles.some(isNew) ? [`The end of lane ${lane} is stated as "${LANE_FACT_COPY.ends[value]}". That now counts for the whole of ${by_number.get(tiles[0])?.label ?? 'the belt'}, with all that is joined to it.`] : [];
    })));
}

/** Tells what an edit did to the belts beside what the user meant. It draws nothing. */
export function BeltNews() {
    const { build, facts, entities, entityOf } = useBuildEditor();
    const notify = useNotify();
    const joining = useRef<Joining | null>(null);
    useEffect(() => {
        const news = takeNews(build);
        if (news === null) return;
        const words = [...news.words, ...wordsOfNotices(news.notices, number => {
            const label = entityOf(number)?.label;
            return label ? `${label.charAt(0).toLowerCase()}${label.slice(1)}` : 'the new belt';
        })];
        // an edit before this one can still wait for its read
        const waiting = joining.current;
        joining.current = { placed: new Set([...waiting?.placed ?? [], ...news.placed]), words, before: waiting?.before ?? facts };
        if (words.length > 0) notify({ severity: 'warning', text: words.join(' ') });
    }, [build, facts, entityOf, notify]);
    useEffect(() => {
        const last = joining.current;
        if (last === null || last.before.questions === facts.questions) return;
        joining.current = null;
        const words = joinedEnds(last, facts, entities);
        if (words.length > 0) notify({ severity: 'warning', text: [...last.words, ...words].join(' ') });
    }, [facts, entities, notify]);
    return null;
}
