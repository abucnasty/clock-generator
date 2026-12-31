import { useEffect, useRef } from 'react';
import { useNotify } from '@/hooks/useMessages';
import { LANE_FACT_COPY } from '@/utils/laneFacts';
import { useBuildEditor } from '../editorPart';
import { takeNews, wordsOfNotices } from './newsOfEdits';

/** Tells what an edit did to the belts beside what the user meant. It draws nothing. */
export function BeltNews() {
    const { build, facts, entityOf } = useBuildEditor();
    const notify = useNotify();
    /** The belt that was drawn last, until its build is read: only a read knows which belts it joined */
    const drawn = useRef<{ tiles: readonly number[]; words: readonly string[]; before: unknown } | null>(null);
    useEffect(() => {
        const news = takeNews(build);
        if (news === null) return;
        const words = [...news.words, ...wordsOfNotices(news.notices, number => {
            const label = entityOf(number)?.label;
            return label ? `${label.charAt(0).toLowerCase()}${label.slice(1)}` : 'the new belt';
        })];
        if (news.drawn.length > 0) drawn.current = { tiles: news.drawn, words, before: facts.questions };
        if (words.length > 0) notify({ severity: 'warning', text: words.join(' ') });
    }, [build, facts, entityOf, notify]);
    useEffect(() => {
        const last = drawn.current;
        if (last === null || last.before === facts.questions) return;
        drawn.current = null;
        const belts = new Set(last.tiles.flatMap(number => {
            const entity = entityOf(number);
            return entity === null ? [] : facts.beltOf(entity) ?? [];
        }));
        const words = [...belts].flatMap(({ tiles, lanes }) => lanes.flatMap(({ lane, stated: { lane_end = [] } }) => lane_end.map(({ value }) =>
            `The end of lane ${lane} is stated as "${LANE_FACT_COPY.ends[value]}". That now counts for the whole of ${entityOf(tiles[0])?.label ?? 'the belt'}, with what you drew.`)));
        if (words.length > 0) notify({ severity: 'warning', text: [...last.words, ...words].join(' ') });
    }, [facts, entityOf, notify]);
    return null;
}
