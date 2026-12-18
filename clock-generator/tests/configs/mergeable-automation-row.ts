import { automationRow } from "./automation-row";
import type { Config } from "../../src/config/schema";

const row = automationRow({ machines: 3, pitch: 9, copies: 2, copy_offset: { x: 27, y: 0 }, items_per_second: 160 });
export const mergeable_automation_row: Config = {
    ...row,
    inserters: row.inserters.map((inserter, index) => index === 4
        ? { ...inserter, overrides: { enable_control: { mode: "ALWAYS" as const } } } : inserter),
    overrides: { ...row.overrides, terminal_swing_count: 6 },
};
export const mergeable_automation_period = 216;
export const automation_output_windows = [0, 36, 72, 108, 144, 180].map(start => ({ start, end: start + 3 }));
const inputs = [1, 73, 145].map(start => ({ start, end: start + 23 }));

export function mergeableAutomationWindows(offset: number, edge: "opening" | "closing" = "closing") {
    const shared = edge === "opening" ? automation_output_windows.map(({ start, end }) => ({ start, end: end + 2 })) : automation_output_windows;
    const shifted = shared.map(({ start, end }) => edge === "opening" ? { start: start + offset, end } : { start, end: end + offset });
    return { "inserter:1": inputs, "inserter:3": inputs, "inserter:2": shared, "inserter:6": shared, "inserter:4": shifted };
}

export function separatedAutomationWindows() {
    const close = mergeableAutomationWindows(2);
    const [first, ...rest] = close["inserter:4"];
    return { ...close, "inserter:4": [{ ...first, start: first.start + 4 }, ...rest] };
}
