import type { ClockVerdict } from "../assessment";
import { productsAfterLoss, type ProductRate } from "../alternatives/product-status";
import type { ClockInsight } from "./insights-core";
import type { ClockRanking, FindQualification } from "../search";
import type { ExportShortfall } from "../trial/export-delivery";
import type { LongerRunResult, RatedClockLoss } from "../trial/selected-clock-check";

/**
 * How a clock is listed that the check of the selected clock did not pass (docs/stability.md): the same for the planner's rows, the
 * clocks of a script and those of the page.
 */

/** What the numbers of a clock's output count: a fluid setpoint is not in items */
export const unitOf = (product_kind: "fluid" | undefined): "fluid" | "items" => product_kind ?? "items";

/** What an unstable clock moved, "in a window cycle" or on average over a long run, without the full stop */
export const movedText = (items: number, expected_items: number, over_a_long_run: boolean, unit: "fluid" | "items"): string =>
    `Driven only by its enable windows, the build moved ${items} of ${expected_items} ${unit} `
    + (over_a_long_run ? "a period on average over a long run" : "in a period");

const STARTED_FULL = "The run started with the build full and its output blocked.";

/** What the note says where the user's own enable windows are the cause (`ownWindowsShort`, which reads the build) */
export type OwnWindowsText = Pick<ClockInsight, "why" | "explanation">;

/** Why a clock that does not make more than it should is unstable; `what` says what it moved */
export function unstableClockInsight(what: string, underproduces: boolean, own_windows?: OwnWindowsText): ClockInsight {
    return {
        id: "unstable",
        scope: "clock",
        title: underproduces ? "This clock underproduces" : "This clock does not hold the setpoint",
        what,
        ...(own_windows !== undefined ? { ...own_windows, own_windows_short: own_windows.why } : {
            why: "A clock has to work from wherever the machines happen to be when it starts, so it is simulated from several start "
                + "points. A swing that arrives while its machine is at an insertion limit, out of ingredients or without a full hand "
                + "does nothing useful, and once a machine has waited longer than its spare time it cannot catch up.",
            explanation: "Use a clock marked Stable. If none is, lower the setpoint, force fewer output swings (which gives "
                + "the machines more buffer between swings), or yell at abuc to go fix his algorithm by opening an issue on GitHub (https://github.com/abucnasty/clock-generator/issues/new).",
        }),
    };
}

function refusedInsight({ start, output_items_per_window_cycle, expected_output_items }: RatedClockLoss, product_kind: "fluid" | undefined, own_windows?: OwnWindowsText): ClockInsight {
    const moved = `${movedText(Number(output_items_per_window_cycle.toFixed(2)), expected_output_items, true, unitOf(product_kind))}.`;
    return unstableClockInsight(start === "full" ? `${moved} ${STARTED_FULL}` : moved, true, own_windows);
}

/** Both rates of a shortfall for the user: two decimals, or as many as it takes to tell them apart */
export function exportRateTexts({ expected_per_second, delivered_per_second }: ExportShortfall): { taken: string; got: string } {
    const text = (rate: number, decimals: number) => Number(rate.toFixed(decimals)).toString();
    let decimals = 2;
    while (decimals < 6 && text(expected_per_second, decimals) === text(delivered_per_second, decimals)) decimals++;
    return { taken: text(expected_per_second, decimals), got: text(delivered_per_second, decimals) };
}

const listed = (values: readonly (string | number)[]) => values.length <= 1 ? values.join("") : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;

/**
 * The clock makes its output, and a product gets less than is taken off its belts: the windows of the user's that hold back the
 * output are no cause. A product on several belts names all of them; where the build takes some back, that is said too.
 */
function exportShortInsight(start: RatedClockLoss["start"], shortfalls: readonly ExportShortfall[]): ClockInsight {
    const belts = shortfalls.map(it => {
        const { got, taken } = exportRateTexts(it);
        return it.belt_ids === undefined
            ? `belt ${it.belt_id} got ${got} a second of ${it.item_label} on average over a long run, and ${taken} a second is taken off it`
            : `belts ${listed(it.belt_ids)} got ${got} a second of ${it.item_label} together on average over a long run, and ${taken} a second is taken off them`;
    }).join("; ");
    const takers = shortfalls.flatMap(it => it.taker_ids ?? []);
    const back = takers.length === 0 ? "" : ` This leaves out what the build takes back itself (inserter${takers.length === 1 ? "" : "s"} ${listed(takers)}).`;
    const what = `Driven only by its enable windows, the build made its output, but ${belts}.${back}`;
    return { ...unstableClockInsight(start === "full" ? `${what} ${STARTED_FULL}` : what, true), title: "This clock leaves an export belt short" };
}

/** The insights that are read from a clock that holds, and from no other (`clockInsights`) */
const OF_A_CLOCK_THAT_HOLDS: readonly string[] = ["spare-time", "plan-versus-clock"];

interface ListedClock {
    ranking: ClockRanking;
    qualification?: FindQualification;
    verdict?: ClockVerdict;
    assessment: { holds: boolean; items_per_second?: number; longer_run?: LongerRunResult; product_kind?: "fluid" };
    insights?: readonly ClockInsight[];
    products?: readonly ProductRate[];
}

/**
 * The clock with what the check found. One that fell short is unstable, runs at the rate it fell to, and ranks by it among the
 * clocks that miss the setpoint; its other checks stay as they were. One without an answer only says so. `own_windows` is for
 * a caller that has the build at hand.
 */
export function withLongerRun<T extends ListedClock>(clock: T, longer_run: LongerRunResult, own_windows?: OwnWindowsText): T {
    if (longer_run.answer === "none") return { ...clock, assessment: { ...clock.assessment, longer_run } };
    const { loss } = longer_run;
    const ranking: ClockRanking = { ...clock.ranking, meets_target_rate: false, recovery_untried: false, holds_expected_output: false,
        rate_off_target: loss.rate_off_target };
    delete ranking.runs_fast;
    delete ranking.stable_above_target;
    return {
        ...clock, ranking, verdict: "unstable",
        assessment: { ...clock.assessment, holds: false, items_per_second: loss.items_per_second, longer_run },
        ...(clock.qualification && { qualification: { ...clock.qualification, qualifies: false, failed_clause: "stability" as const } }),
        ...(clock.insights && { insights: [loss.export_shortfalls !== undefined ? exportShortInsight(loss.start, loss.export_shortfalls)
            : refusedInsight(loss, clock.assessment.product_kind, own_windows), ...clock.insights.filter(it => !OF_A_CLOCK_THAT_HOLDS.includes(it.id))] }),
        ...(clock.products && { products: productsAfterLoss(clock.products, loss) }),
    };
}
