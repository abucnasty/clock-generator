import { readFileSync } from 'fs';
import { inflateSync } from 'zlib';
import { describe, expect, it } from 'vitest';
import { FactorioBlueprintFile } from './blueprint';
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from './serde-browser';

/** A repeatable stream of hex digits: deflate cannot shrink it much, so the string stays long */
function hexDigits(seed: number, length: number): string {
    let state = seed;
    let digits = '';
    while (digits.length < length) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        digits += state.toString(16).padStart(8, '0');
    }
    return digits.slice(0, length);
}

function blueprintOfEntities(count: number): FactorioBlueprintFile {
    const entities = Array.from({ length: count }, (_, i) => ({
        entity_number: i + 1,
        name: 'decider-combinator',
        position: { x: i, y: 0 },
        player_description: hexDigits(i + 1, 1000),
    }));
    return { blueprint: { item: 'blueprint', label: 'large', entities, icons: [], wires: [], version: 1 } } as unknown as FactorioBlueprintFile;
}

describe('the browser blueprint string', () => {
    it('round-trips a blueprint whose compressed bytes would overflow the stack as call arguments', () => {
        // about 1 MB of hex digits deflate to well over 200,000 bytes, more than the stack takes as the arguments of one call
        const blueprint = blueprintOfEntities(1000);

        const encoded = encodeBlueprintFileBrowser(blueprint);

        expect(encoded[0]).toBe('0');
        // base64 holds 3 bytes in 4 characters: this is more than 200,000 deflated bytes
        expect(encoded.length).toBeGreaterThan(200_000 * 4 / 3);
        expect(decodeBlueprintFileBrowser(encoded)).toEqual(blueprint);
    });

    it('round-trips a small blueprint', () => {
        const blueprint = blueprintOfEntities(2);
        expect(decodeBlueprintFileBrowser(encodeBlueprintFileBrowser(blueprint))).toEqual(blueprint);
    });
});

const GAME_VERSION = 562949954076673;

/** Strings that the site wrote with pako 2, each with what it holds: a clock with text beyond ASCII, and a book */
const STORED: [string, string, object][] = [
    ['a clock', '0eJzNk0tuwjAQhq+CZm0q8gBELtADdIlQ5DjTMsJxItvQIuQD9AjtvrforjfhJB2HqiC1RWXHzvP4/5nPlndQ6TV2loyHYgfksYHiJCdAywo15'
        + '27tx7vBwZ1aSu1XFsnhYP/6wh2kWuOgmO/A0YOROhoZ2SCLalRUox2qtqnISN9aCCwwNT5BkYSFADSePOFB3wfb0qybCi03iDM+ArrWsbQ1cR7'
        + 'bjW7GArbRVgBv5G2rywqXckPczS1fHiXX6l7nYvY04g3uyTpfHjn8tovzN2T9mjPfCx06hkq3agWHgc7LeInJKEZNJ22/ZgH75zcIixCC+AGYH'
        + 'v28VKshGYfW4y9wyXXApRfAZRe9XnodgNkFgPm/Xy+7Drj8Tzj+iI9k+184T0QmUpEsxDzjU84nrm7Qup5nPEln+Ww2zkfTyWSahfAJFaV9VQ='
        + '=', {
        blueprint: {
            item: 'blueprint', label: 'Grüne Schaltkreise ⚙', icons: [{ signal: { name: 'decider-combinator' }, index: 1 }],
            entities: [1, 2, 3, 4].map(n => ({
                entity_number: n, name: n % 2 ? 'decider-combinator' : 'stack-inserter', position: { x: n - 0.5, y: 1 },
                control_behavior: { decider_conditions: { conditions: [{ first_signal: { type: 'virtual', name: 'signal-clock' }, constant: n * 10, comparator: '≥' }] } },
            })),
            wires: [[1, 3, 2, 1], [3, 3, 4, 1]], version: GAME_VERSION,
        },
    }],
    ['a book', '0eJx1jUEKgzAQRe8y6yjaGsVcpRRRO4tBnZQk2op49yZasNB29z9v/psFmn7EuyF2VaN1B2oBcjiAOkC0AQF93WAfwF7r1tGEFfENn6AScQwsq'
        + 'IvXfINf9g+xZvQN2ZEj3CVbmSsehwYNqFQA1wP6W+vqtouILRrniYC7tn6mOfwIb2MpYAYVpbFc16sAajUHp48PMviOExq7jWR+KrOylFlS5Hl'
        + 'x3ib/4QuSBmWK', {
        blueprint_book: {
            item: 'blueprint-book', label: 'book', active_index: 0,
            blueprints: [{ index: 0, blueprint: { item: 'blueprint', label: 'one', entities: [{ entity_number: 1, name: 'stack-inserter', position: { x: 0.5, y: -1.5 } }], icons: [], wires: [], version: GAME_VERSION } }],
            version: GAME_VERSION,
        },
    }],
];

describe('a stored blueprint string', () => {
    it.each(STORED)('opens, and the same blueprint is written as the same string: %s', (_, stored, content) => {
        expect(decodeBlueprintFileBrowser(stored)).toEqual(content);
        expect(encodeBlueprintFileBrowser(content as FactorioBlueprintFile)).toBe(stored);
    });

    it('opens when the game wrote it', () => {
        const exported = readFileSync('resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.scaffold', 'utf8').trim();
        // the game compresses at the highest level, which the header says
        expect(exported.slice(0, 4)).toBe('0eNr');
        const decoded = decodeBlueprintFileBrowser(exported);
        expect(decoded).toEqual(JSON.parse(inflateSync(Buffer.from(exported.slice(1), 'base64')).toString('utf8')));
        expect(decoded.blueprint?.entities.length).toBeGreaterThan(0);
    });
});

describe('a damaged blueprint string', () => {
    const [, stored] = STORED[0];
    const bytes = Buffer.from(stored.slice(1), 'base64');
    const text = (raw: Uint8Array) => '0' + Buffer.from(raw).toString('base64');
    const changed = (at: number) => text(bytes.map((byte, i) => (i === at ? byte ^ 1 : byte)));

    it('is refused wherever it was cut short, never opened in part', () => {
        for (let length = 0; length < bytes.length; length++) {
            expect(() => decodeBlueprintFileBrowser(text(bytes.subarray(0, length))), `${length} bytes`).toThrow('Unexpected end of JSON input');
        }
    });

    it.each([
        ['the header', 0, 'incorrect header check'],
        ['the checksum', bytes.length - 1, 'incorrect data check'],
    ])('is refused when %s is wrong', (_, at, message) => {
        expect(() => decodeBlueprintFileBrowser(changed(at))).toThrow(message);
    });

    it('is refused when it unpacks to more than the limit', () => {
        expect(() => decodeBlueprintFileBrowser(stored, 100)).toThrow('The blueprint unpacks to more than 100 bytes.');
    });
});
