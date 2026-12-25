import type {OrderRun} from "./order-cases";
import {seriesOf, statusOf, type LoaderRecording} from "./recording";

/** What of a cell's setup does not hold: the rows up to the first take, and that a loader switched off stays so to the end */
export function switchedOffFaults(recording: LoaderRecording, run: OrderRun): string[] {
    return run.cells.flatMap(({name, contents, arms}) => {
        const faults: string[] = [], hold = (ok: boolean, what: string) => {if (!ok) faults.push(`${name}: ${what}`);};
        const hand = seriesOf(recording, name, "loader.hand"), inside = seriesOf(recording, name, "contents");
        // the drop of tick 12 fills the container and leaves 8 of 16
        hold(hand.slice(0, 61).every((items, t) => items === (t < 13 ? 16 : 8)), "the loader does not drop 8 of its 16 in tick 12");
        hold(inside.slice(0, 61).every((items, t) => items === (t < 13 ? contents : contents + 8)), "the container changes in another tick");
        const off = arms.loader.switched?.off;
        // row 1 shows a switched inserter off: the combinator that is on from the start has not reached it yet
        const disabled = statusOf(recording, name, "loader").flatMap((status, t) => t > 1 && status === "disabled_by_control_behavior" ? [t] : []);
        if (off === undefined) hold(disabled.length === 0, "the loader is switched off");
        else hold(disabled[0] === off && disabled.length === recording.last - off + 1, `the loader is not off from row ${off} to the end`);
        return faults;
    });
}
