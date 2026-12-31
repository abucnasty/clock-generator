import type { BeltNotice, EditOutcome, LayoutEdit } from 'clock-generator/light';
import type { Editor } from '../editorPart';

/** What an edit has to tell the user once it is made */
interface News {
    notices: readonly BeltNotice[];
    words: readonly string[];
    /** The tiles that it placed, where it drew a belt */
    drawn: readonly number[];
}

/** By the build that an edit gives. Most of them are only tried, so each goes with its build. */
const news = new WeakMap<object, News>();
const NONE: News = { notices: [], words: [], drawn: [] };

/** The step of every edit that keeps what the edit tells about the belts */
export const withBeltNews = (edit: LayoutEdit, { edit_data }: Pick<Editor, 'edit_data'>): LayoutEdit => edit_data === null ? edit : (build, data, placed) => {
    const outcome = edit(build, data, placed);
    if (outcome.kind === 'edited' && outcome.belt_notices.length > 0) news.set(outcome.build, { ...NONE, notices: outcome.belt_notices });
    return outcome;
};

/** Adds to what is told of an edit that was just made */
export function tellOf(outcome: EditOutcome & { kind: 'edited' }, more: Partial<Pick<News, 'words' | 'drawn'>>) {
    news.set(outcome.build, { ...NONE, ...news.get(outcome.build), ...more });
}

/** What is to be told of the open build. It is given once, so that Undo and Redo do not tell it again. */
export function takeNews(build: object): News | null {
    const found = news.get(build) ?? null;
    news.delete(build);
    return found;
}

const FIELDS: Readonly<Record<BeltNotice['field'], string>> = { supply_rate: 'the supply rate', export_rate: 'the secondary setpoint', lane_end: 'the lane end' };
const listed = (words: readonly string[]) => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)!}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The notices of an edit in words, one sentence for each belt and kind. `beltAt` names the belt of a tile. */
export function wordsOfNotices(notices: readonly BeltNotice[], beltAt: (entity_number: number) => string): string[] {
    const groups = new Map<string, { kind: BeltNotice['kind']; belt: string; what: string[] }>();
    for (const { kind, entity_number, lane, field } of notices) {
        const belt = beltAt(entity_number), key = `${kind}:${belt}`;
        const group = groups.get(key) ?? { kind, belt, what: [] };
        groups.set(key, group);
        const what = `${FIELDS[field]} of lane ${lane}`;
        if (!group.what.includes(what)) group.what.push(what);
    }
    return [...groups.values()].map(({ kind, belt, what }) => {
        const is = what.length > 1 ? 'are' : 'is';
        return kind === 'repeated' ? `${capital(listed(what))} ${is} now stated for ${belt} too. Check whether each of the two belts still has the right value.`
            : `${capital(listed(what))} ${is} not stated for ${belt} any more and ${is} calculated.`;
    });
}
