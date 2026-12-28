/** One cell of probe.lua: two inserters, A and B, at one container or machine, that deciders switch on */
export interface SwitchCell {
    name: string;
    site: "chest" | "wagon" | "machine";
    /** What A does there: put plates in, or take out as B does */
    a: "fill" | "take";
    /** The deciders: one for both inserters, or one each */
    deciders: 1 | 2;
    /** The tick B is switched on in, counted from A's. Not 0: each decider has a constant combinator of its own */
    apart: -1 | 0 | 1;
    /** The order of each step of building, A's part before B's or the other way round */
    order: Record<Step, "AB" | "BA">;
}

/** The steps of building in their order in time. With one decider the first two have nothing to order */
export const STEPS = ["deciders", "input", "build", "wire", "set"] as const;
export type Step = (typeof STEPS)[number];

/** The probe switches the constant combinators at this tick, and stops after the last */
export const SWITCH_AT = 60, SWITCH_TICKS = 90;

const PLACES: [SwitchCell["site"], SwitchCell["a"]][] = [["chest", "fill"], ["chest", "take"], ["machine", "fill"], ["machine", "take"], ["wagon", "fill"]];

/** Every step A before B, but for those named */
const orderWith = (turned: readonly Step[] = []) => Object.fromEntries(STEPS.map(step => [step, turned.includes(step) ? "BA" : "AB"])) as SwitchCell["order"];

/**
 * The cells of one pair: every step A before B ("base"), each step alone the other way round, and every step but the wiring.
 * With two deciders also their building and the wiring together: the recorder wires a clock decider by decider
 */
function group(site: SwitchCell["site"], a: SwitchCell["a"], deciders: 1 | 2): SwitchCell[] {
    const steps = STEPS.filter(step => deciders === 2 || step !== "deciders" && step !== "input");
    const turns: [string, readonly Step[]][] = [["base", []], ...steps.map((step): [string, Step[]] => [step, [step]]),
        ["all-but-wire", steps.filter(step => step !== "wire")]];
    if (deciders === 2) turns.push(["deciders-and-wire", ["deciders", "wire"]]);
    return turns.map(([name, turned]) => ({name: `${site}-${a}-${deciders}-${name}`, site, a, deciders, apart: 0, order: orderWith(turned)}));
}

export const SWITCH_CELLS: SwitchCell[] = [
    ...PLACES.flatMap(([site, a]) => group(site, a, 1)),
    ...PLACES.flatMap(([site, a]) => group(site, a, 2)),
    // the controls: B a tick before A, and a tick after
    ...PLACES.flatMap(([site, a]) => ([-1, 1] as const).map((apart): SwitchCell =>
        ({name: `${site}-${a}-${apart < 0 ? "b-earlier" : "b-later"}`, site, a, deciders: 2, apart, order: orderWith()}))),
];
