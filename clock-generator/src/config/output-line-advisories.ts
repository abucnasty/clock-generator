import type { OutputLinesFallback } from "./output-lines";

/** The import and Apply can distinguish these cases even where they share a simulation fallback rule. */
export const OUTPUT_LINE_FALLBACK_CAUSES = [
    "unmapped-drop", "item-mismatch", "copies-mismatch", "belts-kept", "belts-replaced",
    "shut-lane", "other-item", "drop-placement", "missing-exit", "belt-stack-size", "splitter-or-loader-drop",
] as const;
export type OutputLineFallbackCause = (typeof OUTPUT_LINE_FALLBACK_CAUSES)[number];

export const UNMAPPED_SIDE_LOAD_TITLE = "Side loads not simulated";
export const UNMAPPED_SIDE_LOAD_WHY = "The saved build leaves out these belt routes.";
export const UNMAPPED_SIDE_LOAD_ADVICE = "Check the clock in Factorio.";

export function unmappedSideLoadCopies(copies: readonly number[]): string {
    return `${copies.length === 1 ? "copy" : "copies"} ${copies.join(", ")}`;
}

export const OUTPUT_LINE_ADVISORY_COPY = {
    "item-mismatch": {
        title: "Output belts were read for a different item",
        why: "The item on these belts differs from the setpoint item.",
        fix: "Set the intended output item, then paste the blueprint again.",
    },
    "copies-mismatch": {
        title: "Blueprint and setpoint have different copy counts",
        why: "The pasted belts describe the copies in the blueprint.",
        fix: "Match the setpoint's copy count to the blueprint, or paste a blueprint with the intended number of copies.",
    },
    "belts-kept": {
        title: "Pasted inserters need their belts",
        why: "The pasted inserters and the belts in the build came from different imports.",
        fix: "Paste the blueprint again and apply both belts and inserters.",
    },
    "belts-replaced": {
        title: "Pasted belts need their inserters",
        why: "The pasted belts and the inserters in the build came from different imports.",
        fix: "Paste the blueprint again and apply both belts and inserters.",
    },
    "shut-lane": {
        title: "Items can't pass on an output belt lane",
        why: "The cover of an underground belt blocks the lane where these drops feed onto it from the side.",
        fix: "Feed the output belt from an open side or use a straight belt at the join, then paste again.",
    },
    "other-item": {
        title: "These drops carry a different item",
        why: "The simulator follows the output belts for the setpoint item.",
        fix: "Check the belt flow in Factorio if these drops share a belt with that item.",
    },
    // the old text of a drop that the import had no spot for: a saved build keeps it until its blueprint is pasted again
    "drop-placement": {
        title: "These drops need a straight belt beside the inserter",
        why: "The simulator uses a simpler drop for this inserter position.",
        fix: "Use a straight belt beside the inserter or check these drops in Factorio.",
    },
    "splitter-or-loader-drop": {
        title: "These drops land on a splitter or a loader",
        why: "The simulator uses a simpler drop for this inserter position.",
        fix: "Use a belt or an underground belt beside the inserter, or check these drops in Factorio.",
    },
    "missing-exit": {
        title: "Output belt exit was left out",
        why: "The import found no matching belt lane where these items leave the build.",
        fix: "Include the full output belt route in the blueprint and paste again.",
    },
    "belt-stack-size": {
        title: "Output belts use a different stack size",
        why: "The detailed belt simulation uses stacks of four items.",
        fix: "Check the output rate in Factorio with the belt stacks you use.",
    },
    "loader-end-not-modelled": {
        title: "Output belts end at a loader that can back up",
        why: "The detailed belt simulation needs a loader feeding an infinity chest that removes every item.",
        fix: "Check whether items back up at the loader in Factorio.",
    },
    "splitter-priority-none": {
        title: "Splitter is missing a priority",
        why: "The detailed belt simulation needs both a left or right input priority and a left or right output priority.",
        fix: "Set both priorities in Factorio and paste again, or check the output rate with the current splitter.",
    },
    "splitter-several": {
        title: "Output belts pass through several splitters",
        why: "The detailed belt simulation follows one splitter on a route.",
        fix: "Check the output rate through the splitters in Factorio.",
    },
    "splitter-filtered": {
        title: "An output splitter has a filter",
        why: "The detailed belt simulation follows splitters without filters.",
        fix: "Check that the filtered items leave the splitter in Factorio.",
    },
    "belt-not-modelled": {
        title: "Output route uses belts other than turbo belts",
        why: "The detailed belt simulation follows turbo belts.",
        fix: "Check the output rate with your belts in Factorio.",
    },
    "pickup-from-line": {
        title: "An inserter picks up from these output belts",
        why: "The detailed belt simulation covers output routes without inserter pickups.",
        fix: "Check the output rate with the pickup inserter running in Factorio.",
    },
    "other-feed": {
        title: "Another source feeds these output belts",
        why: "The detailed belt simulation covers drops of the setpoint item from the imported inserters.",
        fix: "Check the output rate in Factorio with all the sources feeding the belt.",
    },
    "cycle-no-end": {
        title: "Output belts loop without an exit",
        why: "The detailed belt simulation follows an output route to its end.",
        fix: "Check how items leave the loop in Factorio.",
    },
    "runtime-position": {
        title: "A drop position shares a belt lane across copies",
        why: "The simulator uses a simpler drop when the copies place items at a set spot on a shared lane.",
        fix: "Give each copy its own lane or check the shared lane in Factorio.",
    },
} as const;

export type OutputLineAdvisoryKind = keyof typeof OUTPUT_LINE_ADVISORY_COPY;

export const OUTPUT_BELT_MISS_COPY = {
    id: "output-line-miss",
    title: "Output belts block swings",
    what: "These inserters missed swings because a join on the output belt was full.",
    why: "",
    explanation: "Give the affected inserters separate output lanes or belts.",
} as const;

export interface OutputLineFallbackFact {
    inserter: number;
    copy: number;
    kind: OutputLineAdvisoryKind | null;
}
type OutputDrop = Pick<OutputLineFallbackFact, "inserter" | "copy">;

/** Read the reason on older saved builds and on simulation evidence, which carries the rule and diagnostic. */
function advisoryKind({ rule, reason, cause }: Pick<OutputLinesFallback, "rule" | "reason" | "cause">): OutputLineFallbackFact["kind"] {
    if (cause !== undefined) return cause === "unmapped-drop" ? null : cause;
    switch (rule) {
        case "graph-refused":
            if (/hold[s]? \d+ cop(?:y|ies).*setpoint asks for/i.test(reason)) return "copies-mismatch";
            if (reason.includes("the setpoint item is")) return "item-mismatch";
            if (reason.includes("kept the current belts")) return "belts-kept";
            if (reason.includes("kept the current inserters and replaced the belts")) return "belts-replaced";
            if (/ends on no belt|has no lane for it/.test(reason)) return "missing-exit";
            return null;
        case "drop-no-rule":
            if (/hood shuts|no item passes/i.test(reason)) return "shut-lane";
            if (/read only the output lines|the paste has no target item|marked drop carries/i.test(reason)) return "other-item";
            if (/drops onto a (splitter|belt curve|loader)|has no measured spot/.test(reason)) return "drop-placement";
            return null;
        case "belt-not-modelled":
            return reason.includes("stacks of") ? "belt-stack-size" : rule;
        case "runtime-refused":
            return /spot on a lane the copies share|local drop position/.test(reason) ? "runtime-position" : null;
        default:
            return rule;
    }
}

export function outputLineFallbackFact(row: Pick<OutputLinesFallback, "inserter" | "copy" | "rule" | "reason" | "cause">): OutputLineFallbackFact {
    return { inserter: row.inserter, copy: row.copy, kind: advisoryKind(row) };
}

export interface OutputLineAdvisoryGroup {
    kind: OutputLineAdvisoryKind;
    drops: OutputDrop[];
}

export function outputLineAdvisoryGroups(facts: readonly OutputLineFallbackFact[]): OutputLineAdvisoryGroup[] {
    const groups = new Map<OutputLineAdvisoryKind, OutputDrop[]>();
    const sorted = [...facts].sort((a, b) => a.inserter - b.inserter || a.copy - b.copy);
    for (const { kind, inserter, copy } of sorted) {
        if (kind === null) continue;
        const drops = groups.get(kind);
        if (drops) drops.push({ inserter, copy });
        else groups.set(kind, [{ inserter, copy }]);
    }
    return [...groups].map(([kind, drops]) => ({ kind, drops }));
}

export function outputDropName({ inserter, copy }: OutputDrop): string {
    return `Inserter ${inserter}${copy > 1 ? ` (copy ${copy})` : ""}`;
}
