interface Moved {
    output_inserters: number;
    /** By window cycle, in the order of `cycles` */
    moved: number[];
}

/** What the run of the whole build keeps (output.json) */
export interface ScaffoldOutput {
    clock_sha256: string;
    period: number;
    sample_count: number;
    /** What one copy and the build make in a window cycle at the target rate, and the machines of the build that make the target item */
    target: {copy: number; build: number; final_machines: number; copies: number};
    cycles: {start: number; end: number; items: number}[];
    rows: (Moved & {y: number})[];
    copies?: Moved[];
}
export interface SteadyReport {protocol: {error?: string; steady?: number; finals?: unknown}}

/**
 * What speaks against the clock, each as one sentence, with the limits `../../builds/scaffold-recordings.game.test.ts` has for a build of
 * copies: the build got steady, and in every whole window cycle but the first each copy, each row of output inserters and the build make the target or more.
 */
export function scaffoldProblems({protocol}: SteadyReport, output: ScaffoldOutput): string[] {
    const {period, target, cycles, rows, copies = []} = output;
    const problems: string[] = [];
    const ask = (holds: boolean, problem: string) => {if (!holds) problems.push(problem);};
    ask(protocol.error === undefined, `the probe failed: ${protocol.error}`);
    ask(protocol.steady !== undefined, "no steady state");
    ask(Array.isArray(protocol.finals) && protocol.finals.length === target.final_machines, `the probe did not count ${target.final_machines} final machines`);
    const first = cycles.length > 1 ? 1 : 0;
    ask(cycles.length > 0, "no whole window cycle");
    ask(cycles.slice(first).every(it => it.end - it.start === period), `a window cycle is not ${period} ticks`);
    ask(rows.length > 0, "no row of output inserters");
    ask(copies.length === target.copies, `${copies.length} copies, not ${target.copies}`);
    const inserters = copies[0]?.output_inserters ?? 0;
    ask(inserters > 0 && copies.every(it => it.output_inserters === inserters), "the copies do not have the same number of output inserters");
    const short = (name: string, moved: number[], wanted: number) => cycles.forEach(({start}, index) =>
        ask(index < first || moved[index] >= wanted - 1e-6, `${name} moved ${moved[index]} of ${wanted} in the window cycle from sample ${start}`));
    copies.forEach((copy, index) => short(`copy ${index + 1}`, copy.moved, target.copy));
    for (const row of rows) short(`the row at y=${row.y}`, row.moved, Math.round(target.copy * row.output_inserters / inserters * 1e6) / 1e6);
    short("the build", cycles.map(it => it.items), target.build);
    return problems;
}
