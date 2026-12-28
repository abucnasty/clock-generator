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

/** Every step A before B, but for the one named */
const orderWith = (turned?: Step) => Object.fromEntries(STEPS.map(step => [step, step === turned ? "BA" : "AB"])) as SwitchCell["order"];

/** A cell with every step A before B, and for each step one cell in which this step alone is the other way round */
const group = (site: SwitchCell["site"], a: SwitchCell["a"], deciders: 1 | 2, turned: readonly Step[]): SwitchCell[] =>
    [undefined, ...turned].map(step => ({name: `${site}-${a}-${deciders}-${step ?? "base"}`, site, a, deciders, apart: 0, order: orderWith(step)}));

const ONE_DECIDER: readonly Step[] = ["build", "wire", "set"];

export const SWITCH_CELLS: SwitchCell[] = [
    ...PLACES.filter(([site]) => site !== "wagon").flatMap(([site, a]) => group(site, a, 1, ONE_DECIDER)),
    ...group("chest", "fill", 2, STEPS),
    ...group("chest", "take", 2, STEPS),
    ...group("machine", "fill", 2, STEPS),
    ...group("wagon", "fill", 2, ["deciders"]),
    // the controls: B a tick before A, and a tick after
    ...PLACES.flatMap(([site, a]) => ([-1, 1] as const).map((apart): SwitchCell =>
        ({name: `${site}-${a}-${apart < 0 ? "b-earlier" : "b-later"}`, site, a, deciders: 2, apart, order: orderWith()}))),
];
