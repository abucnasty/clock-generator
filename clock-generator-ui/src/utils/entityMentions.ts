/** An entity as the record of a message holds it: by its number in the blueprint (of a belt, a piece), or a belt by its line's first piece */
export type MessageEntity = { entity_number: number } | { line: number };

/** A name that a message holds, with the entity its record carries */
export interface NamedEntity {
    name: string;
    entity: MessageEntity;
    /** The number of an entity that a plural list ("Inserters 2 and 5", "Machines 1 and 3") can name by its number alone */
    listed?: number;
    /** Other names by which a sentence can refer to the same entity (e.g. "Chest 1" for "Steel chest 1") */
    aliases?: readonly string[];
}

/** A stretch of a message that names an entity; `name` is the whole name where the stretch is a number of a list */
export interface Mention { from: number; to: number; name: string; entity: MessageEntity }

const inWord = (character: string | undefined) => /[\p{L}\p{N}]/u.test(character ?? '');
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where `text` first holds `name` as a whole, from `from` up to `to`, else -1: "Machine 1" is not in "Machine 12" */
function wholeIndexOf(text: string, name: string, from = 0, to = text.length): number {
    for (let at = text.indexOf(name, from); at !== -1 && at + name.length <= to; at = text.indexOf(name, at + 1)) {
        if (!inWord(text[at - 1]) && !inWord(text[at + name.length])) return at;
    }
    return -1;
}

/** The plural noun before the trailing number of a display name ("Machine 1" -> "machines"), or null */
function pluralPrefixOf(label: string): string | null {
    const match = /^(.*\S)\s+\d+$/.exec(label);
    return match === null ? null : `${match[1].toLowerCase()}s`;
}

/** The first mention of each named entity in a finished sentence, in the order of the text */
export function mentionsIn(text: string, names: readonly NamedEntity[], extra?: NamedEntity): Mention[] {
    const lower = text.toLowerCase();
    const lists_by_plural = new Map<string, RegExpExecArray[]>();
    const listsOf = (plural: string) => {
        let cached = lists_by_plural.get(plural);
        if (cached === undefined) {
            const pattern = new RegExp(`\\b${escapeRegExp(plural)} \\d+(?:(?:, | and )\\d+)*`, 'gi');
            cached = [...text.matchAll(pattern)];
            lists_by_plural.set(plural, cached);
        }
        return cached;
    };
    const found: Mention[] = [];
    const check = ({ name, entity, listed, aliases = [] }: NamedEntity) => {
        const labels = aliases.length === 0 ? [name] : [name, ...aliases];
        const mentions: Mention[] = [];
        for (const label of labels) {
            const at = wholeIndexOf(lower, label.toLowerCase());
            if (at !== -1) mentions.push({ from: at, to: at + label.length, name, entity });
            if (listed !== undefined) {
                const plural = pluralPrefixOf(label);
                if (plural !== null) for (const list of listsOf(plural)) {
                    const number = wholeIndexOf(text, `${listed}`, list.index, list.index + list[0].length);
                    if (number !== -1) mentions.push({ from: number, to: number + `${listed}`.length, name, entity });
                }
            }
        }
        if (mentions.length > 0) {
            mentions.sort((a, b) => a.from - b.from || (b.to - b.from) - (a.to - a.from));
            found.push(mentions[0]);
        }
    };
    if (extra !== undefined) check(extra);
    for (const named of names) check(named);
    const ordered = found.sort((a, b) => a.from - b.from || (b.to - b.from) - (a.to - a.from));
    const kept: Mention[] = [];
    let end = 0;
    for (const mention of ordered) {
        if (mention.from < end) continue;
        kept.push(mention);
        end = mention.to;
    }
    return kept;
}
