import type { BeltNotice, EditOutcome, LayoutEdit } from 'clock-generator/light';
import type { Editor } from '../editorPart';

/** What an edit has to tell the user once it is made */
interface News {
    notices: readonly BeltNotice[];
    words: readonly string[];
    /** What it placed, by entity number */
    placed: readonly number[];
}

/** Per-build metadata for section-change announcements, keyed by the build object so `tryEdit` previews never affect live state */
export interface SectionEditMeta {
    explicit_loss: boolean;
    user_change: boolean;
}

/** By the build that an edit gives. Most of them are only tried, so each goes with its build. */
const news = new WeakMap<object, News>();
const section_meta = new WeakMap<object, SectionEditMeta>();
const user_section_builds = new WeakSet<object>();
const NONE: News = { notices: [], words: [], placed: [] };

const SECTION_LOST_WORDS = ['The chosen section is gone. The clock is now for the whole build.'] as const;

/** Marks a section-chooser edit as explicit user intent so SectionNews does not echo a loss or comeback notice for it */
export function asUserSectionEdit(edit: LayoutEdit): LayoutEdit {
    return (build, data, placed) => {
        const outcome = edit(build, data, placed);
        if (outcome.kind === 'edited') user_section_builds.add(outcome.build);
        return outcome;
    };
}

/** The step of every edit that keeps what the edit does to the belts and whether the chosen section is gone */
export const withBeltNews = (edit: LayoutEdit, { edit_data }: Pick<Editor, 'edit_data'>): LayoutEdit => edit_data === null ? edit : (build, data, placed) => {
    const outcome = edit(build, data, placed);
    if (outcome.kind === 'edited') {
        news.set(outcome.build, { ...NONE, notices: outcome.belt_notices, words: outcome.section_lost ? SECTION_LOST_WORDS : [], placed: outcome.placed });
        section_meta.set(outcome.build, {
            explicit_loss: Boolean(outcome.section_lost),
            user_change: user_section_builds.has(outcome.build),
        });
    }
    return outcome;
};

/** Adds words to what is told of an edit that was just made */
export function tellOf(outcome: EditOutcome & { kind: 'edited' }, words: readonly string[]) {
    news.set(outcome.build, { ...NONE, ...news.get(outcome.build), words });
}

/** What is to be told of the open build. It is given once, so that Undo and Redo do not tell it again. */
export function takeNews(build: object): News | null {
    const found = news.get(build) ?? null;
    news.delete(build);
    return found;
}

/** Section-edit metadata for the open build, consumed once so previews, reloads, and Undo never trigger spurious notices */
export function takeSectionMeta(build: object): SectionEditMeta | null {
    const found = section_meta.get(build) ?? null;
    section_meta.delete(build);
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
