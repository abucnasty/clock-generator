import { copiesValueIssue, isItemRef, isPositiveRate, type ItemRef, type SetpointRate } from 'clock-generator/light';
import { copiesText, formatRateText } from './numberText';
import { productKindOf } from './fluids';

/** Where the examples dialog finds the list, which `scripts/game-data-plugin.ts` writes into `public/` when Vite starts */
export const EXAMPLE_MANIFEST_URL = '/examples/index.json';

/** How an example build is opened: in the form (rows) or in the Layout view (entities) */
export type ExampleMode = 'form' | 'layout';

/** The editable Layout build file and counts beside an example */
export interface ExampleLayoutInfo {
    /** The Layout build file, beside the list */
    file: string;
    copies: number;
    machines: number;
    inserters: number;
    belts: number;
    chests: number;
}

/** One row of the list of example builds: the build file and what it holds */
export interface ExampleBuild {
    id: string;
    /** The build file, beside the list */
    file: string;
    /** Its Target Output */
    item: ItemRef;
    /** A number, or an exact fraction as the setpoint holds it */
    items_per_second: SetpointRate;
    /** "destroyed" when the rate counts the item destroyed; none, the item made */
    counts?: 'destroyed';
    copies: number;
    machines: number;
    inserters: number;
    belts: number;
    chests: number;
    /** The editable Layout build file and its counts, when available */
    layout?: ExampleLayoutInfo;
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function isExampleLayoutInfo(value: unknown): value is ExampleLayoutInfo {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const r = value as Record<string, unknown>;
    return isText(r.file)
        && typeof r.copies === 'number' && copiesValueIssue(r.copies) === null
        && isCount(r.machines) && isCount(r.inserters) && isCount(r.belts) && isCount(r.chests);
}

function isExampleBuild(row: unknown): row is ExampleBuild {
    if (typeof row !== 'object' || row === null) {
        return false;
    }
    const r = row as Record<string, unknown>;
    return isText(r.id) && isText(r.file) && isItemRef(r.item)
        && isPositiveRate(r.items_per_second)
        && (r.counts === undefined || r.counts === 'destroyed')
        && typeof r.copies === 'number' && copiesValueIssue(r.copies) === null
        && isCount(r.machines) && isCount(r.inserters) && isCount(r.belts) && isCount(r.chests)
        && (r.layout === undefined || isExampleLayoutInfo(r.layout));
}

/**
 * The example builds the list names; none when it is not a JSON list of well-formed rows. Without the copy script run,
 * the dev server answers the list's address with the page's own HTML, which reads as none too.
 */
export function readExampleManifest(text: string): ExampleBuild[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return [];
    }
    return Array.isArray(parsed) && parsed.every(isExampleBuild) ? parsed : [];
}

/** Which file to fetch for the example in the chosen mode */
export function exampleFile(example: ExampleBuild, mode: ExampleMode = 'form'): string {
    return mode === 'layout' && example.layout !== undefined ? example.layout.file : example.file;
}

const countOf = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "240/s · 11 copies · 1 machine, 2 inserters"; "400/s destroyed · 1 copy · …" for a rate that counts the item destroyed */
export function exampleSummary(example: ExampleBuild, locale?: Intl.LocalesArgument, mode: ExampleMode = 'form'): string {
    const counts = mode === 'layout' && example.layout !== undefined ? example.layout : example;
    return [
        `${formatRateText(example.items_per_second, { product_kind: productKindOf(example.item), locale })}${example.counts === 'destroyed' ? ' destroyed' : ''}`,
        copiesText(counts.copies, locale),
        `${countOf(counts.machines, 'machine', 'machines')}, ${countOf(counts.inserters, 'inserter', 'inserters')}`,
    ].join(' · ');
}
