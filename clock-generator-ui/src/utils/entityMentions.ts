import { entityLabel } from 'clock-generator/light';
import type { PasteRefusal } from 'clock-generator/browser';
import { entityLabelIn } from './entityLabel';
import type { MessageEntity } from './selectionIds';

/** A name that a message holds, with the entity its record carries */
export interface NamedEntity {
    name: string;
    entity: MessageEntity;
    /** The number of an inserter that a list ("Inserters 2 and 5") can name by its number alone */
    listed?: number;
}

/** A stretch of a message that names an entity; `name` is the whole name where the stretch is a number of a list */
interface Mention { from: number; to: number; name: string; entity: MessageEntity }

const inWord = (character: string | undefined) => /[\p{L}\p{N}]/u.test(character ?? '');

/** Where `text` first holds `name` as a whole, from `from` up to `to`, else -1: "Machine 1" is not in "Machine 12" */
function wholeIndexOf(text: string, name: string, from = 0, to = text.length): number {
    for (let at = text.indexOf(name, from); at !== -1 && at + name.length <= to; at = text.indexOf(name, at + 1)) {
        if (!inWord(text[at - 1]) && !inWord(text[at + name.length])) return at;
    }
    return -1;
}

/** The first mention of each named entity in a finished sentence, in the order of the text */
export function mentionsIn(text: string, names: readonly NamedEntity[]): Mention[] {
    const lists = [...text.matchAll(/\bInserters \d+(?:(?:, | and )\d+)*/g)];
    const found = names.flatMap(({ name, entity, listed }): Mention[] => {
        const at = wholeIndexOf(text, name);
        const mentions = at === -1 ? [] : [{ from: at, to: at + name.length, name, entity }];
        if (listed !== undefined) for (const list of lists) {
            const number = wholeIndexOf(text, `${listed}`, list.index, list.index + list[0].length);
            if (number !== -1) mentions.push({ from: number, to: number + `${listed}`.length, name, entity });
        }
        return mentions.sort((a, b) => a.from - b.from).slice(0, 1);
    });
    return found.sort((a, b) => a.from - b.from).filter((mention, index, all) => index === 0 || mention.from >= all[index - 1].to);
}

type End = { type: 'machine' | 'belt' | 'chest'; id: number };

/** What an inserter takes from and drops to, by `entityOf`; an end that is not of the paste is left out */
export function namesOfEnds(inserter: Record<'source' | 'sink', End>, chests: Parameters<typeof entityLabelIn>[0],
    entityOf: (slot: 'source' | 'sink', row: { list: 'machines' | 'belts' | 'chests'; id: number }) => MessageEntity | null): NamedEntity[] {
    return (['source', 'sink'] as const).flatMap(slot => {
        const { type, id } = inserter[slot];
        const entity = entityOf(slot, { list: `${type}s`, id });
        return entity === null ? [] : [{ name: entityLabelIn(chests, type, id), entity }];
    });
}

/** The machine or drill and the inserters of a refusal, by `entityOf`; one that is not of the paste is left out */
export function namesOfRefusal({ entity, inserter_ids }: PasteRefusal, entityOf: (list: 'machines' | 'drills' | 'inserters', id: number) => MessageEntity | null): NamedEntity[] {
    const named = (kind: 'machine' | 'drill' | 'inserter', id: number): NamedEntity[] => {
        const found = entityOf(`${kind}s`, id);
        return found === null ? [] : [{ name: entityLabel(kind, id), entity: found, ...(kind === 'inserter' && { listed: id }) }];
    };
    return [...(entity === undefined ? [] : named(entity.kind, entity.id)), ...inserter_ids.flatMap(id => named('inserter', id))];
}
