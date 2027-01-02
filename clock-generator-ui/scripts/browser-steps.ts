import { parseArgs } from 'node:util';

export const DEV = 'the dev server';
export const BUILT = 'the production build';

interface Timed {
    name: string;
    /** What the step took in a whole run, three pages at once: only the split into parts reads it */
    seconds: number;
    /** The step that has to end first */
    after?: string;
}

const GENERATE = 'Generate the logistic science example; its result text names the backpressure start';
const CHEMICAL = 'Match the chemical worker reference';
const step = (server: string, what: string, seconds: number, after?: string) =>
    ({ name: `${what}, on ${server}`, what, server, seconds, after });
// the first page makes the dev server bundle the dependencies, which can reload every page that is open then
const onDev = (what: string, seconds: number) => step(DEV, what, seconds, `${GENERATE}, on ${DEV}`);
// these open the finished result of the chemical science example
const onResult = (what: string, seconds: number) => step(BUILT, what, seconds, `${CHEMICAL}, on ${BUILT}`);

/** Every step of generate-in-browser.mjs, the long ones first, so that no page is left with one at the end */
export const BROWSER_STEPS = [
    step(DEV, GENERATE, 14),
    step(BUILT, 'Match the electromagnetic worker reference', 74),
    step(BUILT, CHEMICAL, 19),
    onDev('Match the electromagnetic worker reference', 76),
    onDev('Match the utility worker reference', 27),
    step(BUILT, 'Match the utility worker reference', 24),
    onDev('Check and generate the furnace', 22),
    onDev(CHEMICAL, 22),
    onDev('The result text names the cold start', 18),
    step(BUILT, 'Check and generate the furnace', 16),
    step(BUILT, 'The result text names the cold start', 15),
    step(BUILT, GENERATE, 13),
    onResult('The Results view is one column with every control in reach on a 375x812 touch screen', 11),
    onDev('Repair the output route with focus preserved', 10),
    onResult('The Results view keeps its desktop columns, and the Timeline controls stay in place as ticks advance', 10),
    onResult('The Results view is one column with every control in reach on a 414x896 touch screen', 9),
    onResult('The Results view is one column with every control in reach on a 768x1024 touch screen', 9),
    onDev('The Flow Diagram shows all twelve scrap direct outputs without scrolling', 7),
    step(BUILT, 'Repair the output route with focus preserved', 7),
    onDev('A pasted blueprint opens in the Layout view, and its setpoint fits at 900 and 390 px', 6),
    onDev('Turn the cold start switch on and off', 6),
    step(BUILT, 'The Flow Diagram shows all twelve scrap direct outputs without scrolling', 3),
    step(BUILT, 'Turn the cold start switch on and off', 3),
    onDev('A missing simulator shows its error and no result', 2),
    step(BUILT, 'A pasted blueprint opens in the Layout view, and its setpoint fits at 900 and 390 px', 2),
    step(BUILT, 'A missing simulator shows its error and no result', 2),
];

interface Part {
    part: number;
    parts: number;
}

/** The part that the arguments name (`--part 1/2`), the whole check without one; throws on anything else */
export function readPart(args: string[]): Part {
    const { values } = parseArgs({ args, options: { part: { type: 'string', multiple: true } } });
    if (values.part === undefined) return { part: 1, parts: 1 };
    const [, part, parts] = (values.part.length === 1 && /^(\d+)\/(\d+)$/.exec(values.part[0]) || []).map(Number);
    if (!(part >= 1 && part <= parts)) throw new Error(`--part takes one part of all, such as 1/2, not "${values.part.join(' ')}"`);
    return { part, parts };
}

/**
 * The steps of one part, in their order. A step and the one it waits for stay together; the longest such group goes
 * first, each to the part with the fewest seconds so far. Throws when the part gets none.
 */
export function stepsOfPart<S extends Timed>(steps: readonly S[], { part, parts }: Part): S[] {
    const first = (of: S): string => {
        const before = steps.find(other => other.name === of.after);
        return before ? first(before) : of.name;
    };
    const groups = [...Map.groupBy(steps, first).values()]
        .map(group => ({ group, seconds: group.reduce((sum, of) => sum + of.seconds, 0) }))
        .sort((a, b) => b.seconds - a.seconds);
    const split = Array.from({ length: parts }, () => ({ seconds: 0, steps: new Set<S>() }));
    for (const { group, seconds } of groups) {
        const shortest = split.reduce((a, b) => b.seconds < a.seconds ? b : a);
        shortest.seconds += seconds;
        group.forEach(of => shortest.steps.add(of));
    }
    const own = steps.filter(of => split[part - 1].steps.has(of));
    if (own.length === 0) throw new Error(`Part ${part}/${parts} has no step`);
    return own;
}
