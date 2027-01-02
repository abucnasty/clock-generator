import { useEffect, useRef } from 'react';
import { useNotify } from '@/hooks/useMessages';
import { LANE_FACT_COPY } from '@/utils/laneFacts';
import { useBuildEditor } from '../editorPart';
import { isSamePlaces, joinedEnds, type Shown } from './joinedEnds';
import { takeNews, wordsOfNotices } from './newsOfEdits';

/** The edits since the last read: only a read knows which belts they joined */
interface Joining {
    placed: ReadonlySet<number>;
    words: readonly string[];
    /** The build before the first of them, and after each that only stated something, which the user knows of */
    before: readonly Shown[];
}

/** Tells what an edit did to the belts beside what the user meant. It draws nothing. */
export function BeltNews() {
    const { build, facts, scene, entities, entityOf } = useBuildEditor();
    const notify = useNotify();
    const joining = useRef<Joining | null>(null);
    const shown = useRef<Shown | null>(null);
    useEffect(() => {
        const now = { facts, scene, entities, entityOf }, before = shown.current;
        shown.current = now;
        const news = takeNews(build);
        if (news !== null) {
            const words = [...news.words, ...wordsOfNotices(news.notices, number => {
                const label = entityOf(number)?.label;
                return label ? `${label.charAt(0).toLowerCase()}${label.slice(1)}` : 'the new belt';
            })];
            const waiting = joining.current;
            const is_statement = before !== null && isSamePlaces(before, now);
            if (waiting !== null) joining.current = { placed: new Set([...waiting.placed, ...news.placed]), words, before: is_statement ? [...waiting.before, now] : waiting.before };
            else if (before !== null && !is_statement) joining.current = { placed: new Set(news.placed), words, before: [before] };
            if (words.length > 0) notify({ severity: 'warning', is_news: true, text: words.join(' ') });
        }
        const last = joining.current;
        if (last === null || last.before[0].facts.questions === facts.questions) return;
        joining.current = null;
        const joined = joinedEnds(last.before, now, last.placed).map(({ lane, value, belt }) =>
            `The end of lane ${lane} is set to "${LANE_FACT_COPY.ends[value]}". That now counts for the whole of ${entityOf(belt.tiles[0])?.label ?? 'the belt'}, with all that is joined to it.`);
        if (joined.length > 0) notify({ severity: 'warning', is_news: true, text: [...last.words, ...joined].join(' ') });
    }, [build, facts, scene, entities, entityOf, notify]);
    return null;
}
