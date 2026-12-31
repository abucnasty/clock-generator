import { describe, expect, it } from "vitest";
import {
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
    PRISM_RANKING_MODEL,
    RANKING_MODEL,
    RANKING_MODELS,
    estimatePrismClock,
    isKnownRankingModel,
    rankFinishedList,
    rankingModelOf,
    type ClockRanking,
    type FinishedListClock,
    type PrismClockCounts,
    type PrismPartId,
    type PrismUnpricedItemId,
} from "../index";

const ZERO_PRICED: Readonly<Record<PrismPartId, number>> = Object.freeze({
    input_wake_ups: 0,
    output_wake_ups_assembling_machine: 0,
    output_wake_ups_foundry: 0,
    output_wake_ups_electromagnetic_plant: 0,
    output_wake_ups_other_machine: 0,
    extra_pickups: 0,
    switches: 0,
    switch_ons_at_rest: 0,
    wired_inserters: 0,
    deciders: 0,
    counters: 0,
});

const ZERO_UNPRICED: Readonly<Record<PrismUnpricedItemId, number>> = Object.freeze({
    container_wake_ups: 0,
    belt_wake_ups: 0,
    belt_pickups: 0,
    belt_wait_ticks: 0,
    part_hand_wait_ticks: 0,
    clocked_drills: 0,
    drill_openings: 0,
});

function countsOf(
    priced: Partial<Record<PrismPartId, number>> = {},
    unpriced: Partial<Record<PrismUnpricedItemId, number>> = {},
    borrowed: PrismClockCounts["borrowed"] = [],
    start_count = 1,
): PrismClockCounts {
    return Object.freeze({
        priced: Object.freeze({ ...ZERO_PRICED, ...priced }),
        unpriced: Object.freeze({ ...ZERO_UNPRICED, ...unpriced }),
        borrowed,
        start_count,
    });
}

function rankingOf(patch: Partial<ClockRanking> = {}): ClockRanking {
    return Object.freeze({
        meets_target_rate: true,
        holds_expected_output: true,
        rate_off_target: 0,
        wake_ups_per_minute: 10,
        signals_per_minute: 3,
        recovery_ticks: 120,
        window_cycle_ticks: 60,
        window_count: 2,
        ...patch,
    });
}

function clockOf(
    name: string,
    options: {
        ranking?: Partial<ClockRanking>;
        counts?: PrismClockCounts | null;
        preference?: number;
    } = {},
): FinishedListClock & { readonly name: string } {
    return Object.freeze({
        name,
        ranking: rankingOf(options.ranking),
        prism_estimate: options.counts === null ? null : estimatePrismClock(options.counts ?? countsOf({ counters: 1 })),
        ...(options.preference !== undefined && { preference: options.preference }),
    });
}

describe("published ranking model registry", () => {
    it("registers axiom-1-0 and prism-1-0 at 1.0.0 without changing Axiom as the default", () => {
        expect(RANKING_MODEL).toEqual({
            name: "Axiom 1.0",
            short_name: "axiom-1-0",
            version: "1.0.0",
        });
        expect(PRISM_RANKING_MODEL).toEqual({
            name: "Prism 1.0",
            short_name: "prism-1-0",
            version: "1.0.0",
        });
        expect(Object.isFrozen(RANKING_MODELS)).toBe(true);
        expect(RANKING_MODELS).toEqual([RANKING_MODEL, PRISM_RANKING_MODEL]);
        expect(isKnownRankingModel("axiom-1-0")).toBe(true);
        expect(isKnownRankingModel("prism-1-0")).toBe(true);
        expect(isKnownRankingModel("prism-1-1")).toBe(false);
        expect(isKnownRankingModel("ordinary-v1")).toBe(false);
        expect(rankingModelOf("axiom-1-0")).toBe(RANKING_MODEL);
        expect(rankingModelOf("prism-1-0")).toBe(PRISM_RANKING_MODEL);
    });
});

describe("Prism 1.0 hand-calculated cost estimates", () => {
    it("applies every frozen price and alternative reading one part at a time", () => {
        const cases: readonly [PrismPartId, number, number, number | null][] = [
            ["input_wake_ups", 3600, 85, null],
            ["output_wake_ups_assembling_machine", 3600, 308, null],
            ["output_wake_ups_foundry", 3600, 296, null],
            ["output_wake_ups_electromagnetic_plant", 3600, 241, null],
            ["output_wake_ups_other_machine", 3600, 308, 140],
            ["extra_pickups", 3600, 68, 155],
            ["switches", 3600, 19.7, null],
            ["switch_ons_at_rest", 3600, 108.4, null],
            ["wired_inserters", 1, 3.2, 5.9],
            ["deciders", 1, 8.4, 31],
            ["counters", 1, 10.8, 31],
        ];
        expect(PRISM_1_0_PRICES).toHaveLength(cases.length);
        for (const [part_id, count, expected_ns, expected_alt_ns] of cases) {
            const estimate = estimatePrismClock(countsOf({ [part_id]: count }))!;
            expect(estimate.model).toBe("prism-1-0");
            expect(estimate.version).toBe("1.0.0");
            expect(estimate.ns_per_tick).toBeCloseTo(expected_ns, 9);
            const part = estimate.parts.find(it => it.id === part_id)!;
            expect(part.ns_per_tick).toBeCloseTo(expected_ns, 9);
            if (expected_alt_ns === null) expect(part.alternative_ns_per_tick).toBeNull();
            else expect(part.alternative_ns_per_tick).toBeCloseTo(expected_alt_ns, 9);
        }
    });

    it("matches the hand-calculated worked examples for Advanced Circuit 240 and Processing Unit 80", () => {
        // Advanced Circuit 240 (one copy):
        // A: 109.090909*85/3600 + 245.454545*241/3600 + 245.454545*68/3600 + 995.454545*19.7/3600 + 375*108.4/3600 + 9*3.2 + 7*8.4 + 1*10.8 = 138.782954545...
        // B: 2127.272727*19.7/3600 + 1063.636364*108.4/3600 + 9*3.2 + 6*8.4 + 1*10.8 = 133.668030303...
        const ac_a = estimatePrismClock(countsOf({
            input_wake_ups: 1200 / 11,
            output_wake_ups_electromagnetic_plant: 2700 / 11,
            extra_pickups: 2700 / 11,
            switches: 10950 / 11,
            switch_ons_at_rest: 375,
            wired_inserters: 9,
            deciders: 7,
            counters: 1,
        }, {
            belt_wake_ups: 150 / 11,
            belt_pickups: 10800 / 11,
            belt_wait_ticks: 14925 / 11,
            part_hand_wait_ticks: 3750 / 11,
        }))!;
        const ac_b = estimatePrismClock(countsOf({
            switches: 23400 / 11,
            switch_ons_at_rest: 11700 / 11,
            wired_inserters: 9,
            deciders: 6,
            counters: 1,
        }, {
            belt_pickups: 10800 / 11,
            belt_wait_ticks: 2700 / 11,
        }))!;
        expect(ac_a.ns_per_tick).toBeCloseTo(138.782954545, 6);
        expect(ac_b.ns_per_tick).toBeCloseTo(133.668181818, 6);
        expect(ac_b.ns_per_tick - ac_a.ns_per_tick).toBeCloseTo(-5.114772727, 6);

        // Processing Unit 80: B is cheaper by 1.945 ns/tick, but deciders (23 vs 10) alone shifts +293.8 -> worst-case lead -291.855
        const pu_a = clockOf("A", {
            ranking: { wake_ups_per_minute: 2276.25 },
            counts: countsOf({
                input_wake_ups: 1959.375,
                output_wake_ups_foundry: 24.375,
                output_wake_ups_electromagnetic_plant: 292.5,
                extra_pickups: 135,
                switches: 14400,
                switch_ons_at_rest: 2559.375,
                wired_inserters: 24,
                deciders: 10,
                counters: 1,
            }, { belt_pickups: 450, belt_wait_ticks: 3165, part_hand_wait_ticks: 76.875 }),
        });
        const pu_b = clockOf("B", {
            ranking: { wake_ups_per_minute: 13.6363636 },
            counts: countsOf({
                output_wake_ups_electromagnetic_plant: 150 / 11,
                switches: 72750 / 11,
                switch_ons_at_rest: 28500 / 11,
                wired_inserters: 24,
                deciders: 23,
                counters: 1,
            }, { belt_pickups: 4800 / 11, belt_wait_ticks: 1200 / 11 }),
        });
        expect(pu_a.prism_estimate!.ns_per_tick).toBeCloseTo(397.8640625, 6);
        expect(pu_b.prism_estimate!.ns_per_tick).toBeCloseTo(395.919318182, 6);
        const ranked = rankFinishedList([pu_a, pu_b], "prism-1-0");
        expect(ranked.order).toEqual([1, 0]);
        expect(ranked.uncertainty?.uncertain).toBe(true);
        expect(ranked.uncertainty?.price_uncertain).toBe(true);
        expect(ranked.uncertainty?.disputed_prices).toEqual(["deciders"]);
        expect(ranked.uncertainty?.turning_rivals[0].alone_enough).toEqual(["deciders"]);
        expect(ranked.uncertainty?.turning_rivals[0].worst_case_lead_ns).toBeCloseTo(-291.855255682, 6);
        expect(ranked.uncertainty?.unpriced_differences.map(it => it.id)).toEqual([
            "belt_pickups", "belt_wait_ticks", "part_hand_wait_ticks",
        ]);
    });

    it("records borrowed prices for non-measured machines and assembling machines 1 and 2, and returns null on missing data", () => {
        const chem = estimatePrismClock(countsOf(
            { output_wake_ups_other_machine: 180, output_wake_ups_assembling_machine: 90, counters: 1 },
            {},
            [
                { part: "output_wake_ups_other_machine", prototype: "chemical-plant", count_per_minute: 180 },
                { part: "output_wake_ups_assembling_machine", prototype: "assembling-machine-2", count_per_minute: 90 },
            ],
        ))!;
        // 180 * 308 / 3600 = 15.4, 90 * 308 / 3600 = 7.7, 1 * 10.8 = 10.8 -> total 33.9
        expect(chem.ns_per_tick).toBeCloseTo(33.9, 9);
        expect(chem.borrowed).toEqual([
            {
                part: "output_wake_ups_other_machine",
                prototype: "chemical-plant",
                count_per_minute: 180,
                price_ns: 308,
                ns_per_tick: 15.4,
                alternative_price_ns: 140,
                alternative_ns_per_tick: 7,
            },
            {
                part: "output_wake_ups_assembling_machine",
                prototype: "assembling-machine-2",
                count_per_minute: 90,
                price_ns: 308,
                ns_per_tick: 7.7,
                alternative_price_ns: null,
                alternative_ns_per_tick: null,
            },
        ]);
        expect(chem.parts.find(it => it.id === "output_wake_ups_other_machine")?.borrowed).toBe(true);
        expect(chem.parts.find(it => it.id === "output_wake_ups_assembling_machine")?.borrowed).toBe(true);

        // Missing or non-finite data yields no estimate (never coerced to zero).
        expect(estimatePrismClock(null)).toBeNull();
        expect(estimatePrismClock(undefined)).toBeNull();
        expect(estimatePrismClock(countsOf({ input_wake_ups: Number.NaN }))).toBeNull();
        expect(estimatePrismClock(countsOf({ deciders: Number.POSITIVE_INFINITY }))).toBeNull();
        expect(PRISM_1_0_UNPRICED_ITEMS.map(it => it.id)).toEqual([
            "container_wake_ups",
            "belt_wake_ups",
            "belt_pickups",
            "belt_wait_ticks",
            "part_hand_wait_ticks",
            "clocked_drills",
            "drill_openings",
        ]);
    });
});

describe("Prism 1.0 finished-list order pin", () => {
    it("holds the exact total order across groups, missing estimates, Axiom ties and listing order", () => {
        const miss = { meets_target_rate: false };
        const expected = [
            // Preferred wait 0, Tier 0: sorted by Prism ns/tick, then Axiom on ties, then missing estimates last (by Axiom)
            clockOf("pref-t0-cheapest", { preference: 0, ranking: { wake_ups_per_minute: 900 }, counts: countsOf({ counters: 1 }) }),
            clockOf("pref-t0-tie-better-axiom", { preference: 0, ranking: { wake_ups_per_minute: 20, signals_per_minute: 1 }, counts: countsOf({ counters: 1, deciders: 1 }) }),
            clockOf("pref-t0-tie-worse-axiom-first-listed", { preference: 0, ranking: { wake_ups_per_minute: 20, signals_per_minute: 5 }, counts: countsOf({ counters: 1, deciders: 1 }) }),
            clockOf("pref-t0-tie-worse-axiom-second-listed", { preference: 0, ranking: { wake_ups_per_minute: 20, signals_per_minute: 5 }, counts: countsOf({ counters: 1, deciders: 1 }) }),
            clockOf("pref-t0-costlier", { preference: 0, ranking: { wake_ups_per_minute: 0 }, counts: countsOf({ counters: 1, deciders: 5 }) }),
            clockOf("pref-t0-missing-better-axiom", { preference: 0, ranking: { wake_ups_per_minute: 5 }, counts: null }),
            clockOf("pref-t0-missing-worse-axiom", { preference: 0, ranking: { wake_ups_per_minute: 15 }, counts: null }),
            // Tier 1 (rounded) even if cheaper than Tier 0
            clockOf("pref-t1-cheap-rounded", { preference: 0, ranking: { runs_fast: 0.0002 }, counts: countsOf({}) }),
            // Tier 2 (recovery untried)
            clockOf("pref-t2-cheap-untried", { preference: 0, ranking: { recovery_untried: true }, counts: countsOf({}) }),
            // Tier 3 (stable above target): distance ahead of cost
            clockOf("pref-t3-near-expensive", { preference: 0, ranking: { ...miss, stable_above_target: true, rate_off_target: 0.5 }, counts: countsOf({ counters: 1, deciders: 20 }) }),
            clockOf("pref-t3-far-cheap", { preference: 0, ranking: { ...miss, stable_above_target: true, rate_off_target: 1.0 }, counts: countsOf({}) }),
            // Tier 4: windowsFirst, distance, holds ahead of cost (a cheap miss never beats a nearer or holding clock)
            clockOf("pref-t4-near-holds-expensive", { preference: 0, ranking: { ...miss, rate_off_target: -0.2, holds_expected_output: true }, counts: countsOf({ counters: 1, deciders: 20 }) }),
            clockOf("pref-t4-near-unstable-cheap", { preference: 0, ranking: { ...miss, rate_off_target: 0.2, holds_expected_output: false }, counts: countsOf({}) }),
            clockOf("pref-t4-far-holds-cheap", { preference: 0, ranking: { ...miss, rate_off_target: 0.5, holds_expected_output: true }, counts: countsOf({}) }),
            clockOf("pref-t4-no-windows-cheap", { preference: 0, ranking: { ...miss, no_enable_windows: true, rate_off_target: 0.01, holds_expected_output: true }, counts: countsOf({}) }),
            // Non-preferred wait 1 stays behind preferred wait 0 even if cheaper
            clockOf("nonpref-t0-cheap", { preference: 1, ranking: { wake_ups_per_minute: 0 }, counts: countsOf({}) }),
        ];

        // Keep the two listing-order-tied items in their relative input order while scrambling everything else.
        const indices = expected.map((_, i) => i);
        const scrambled_indices = [...indices.filter(i => i % 2 === 1).reverse(), ...indices.filter(i => i % 2 === 0).reverse()];
        // Put the first-listed tie item before the second-listed one in the scrambled input so listing order is tested.
        const pos_a = scrambled_indices.indexOf(2);
        const pos_b = scrambled_indices.indexOf(3);
        if (pos_a > pos_b) {
            scrambled_indices[pos_a] = 3;
            scrambled_indices[pos_b] = 2;
        }
        const input = scrambled_indices.map(i => expected[i]);
        const ranked = rankFinishedList(input, "prism-1-0");
        expect(ranked.model).toBe(PRISM_RANKING_MODEL);
        expect(ranked.order.map(i => input[i].name)).toEqual(expected.map(it => it.name));

        // Same input sorted under Axiom 1.0 puts the 0-wakeup Tier 0 clock first (not the cheapest Prism one).
        const axiom = rankFinishedList(input, "axiom-1-0");
        expect(axiom.model).toBe(RANKING_MODEL);
        expect(axiom.uncertainty).toBeNull();
        expect(input[axiom.order[0]].name).toBe("pref-t0-costlier");
    });
});

describe("Prism 1.0 uncertainty checks", () => {
    it("detects a reversal requiring two price changes together when neither alone turns the pick", () => {
        // Pick: 1 wired inserter (3.2 -> 5.9, +2.7) + 180 extra pickups/min (3.4 -> 7.75, +4.35) + 1 counter (10.8) = 17.4 ns
        // Rival: 0 wired, 0 extra, 1 counter (10.8) + 480 input wakeups/min (11.3333...) = 22.1333... ns
        // Lead = 4.7333... ns.
        // wired alone shifts +2.7 (< 4.7333), extra_pickups alone shifts +4.35 (< 4.7333),
        // BOTH together shift +7.05 (> 4.7333) -> worst-case lead = -2.3167 ns!
        const pick = clockOf("pick", {
            ranking: { wake_ups_per_minute: 10 },
            counts: countsOf({ wired_inserters: 1, extra_pickups: 180, counters: 1 }),
        });
        const rival = clockOf("rival", {
            ranking: { wake_ups_per_minute: 480 },
            counts: countsOf({ input_wake_ups: 480, counters: 1 }),
        });
        const ranked = rankFinishedList([pick, rival], "prism-1-0");
        expect(ranked.order).toEqual([0, 1]);
        const u = ranked.uncertainty!;
        expect(u.uncertain).toBe(true);
        expect(u.price_uncertain).toBe(true);
        expect(u.disputed_prices).toEqual(["extra_pickups", "wired_inserters"]);
        expect(u.turning_rivals).toHaveLength(1);
        expect(u.turning_rivals[0].rival_index).toBe(1);
        expect(u.turning_rivals[0].alone_enough).toEqual([]);
        expect(u.turning_rivals[0].parts).toEqual(["extra_pickups", "wired_inserters"]);
        expect(u.turning_rivals[0].worst_case_lead_ns).toBeCloseTo(480 * 85 / 3600 - (5.9 + 180 * 155 / 3600), 6);
        expect(u.unpriced_differences).toEqual([]);
    });

    it("detects a reversal from a borrowed output wakeup price (308 down to 140)", () => {
        // Pick: 360 input wakeups/min (8.5) + 1 counter (10.8) = 19.3 ns
        // Rival: 180 other-machine output wakeups/min (15.4 -> 7.0 under 140, shift +8.4 against pick) + 1 counter (10.8) = 26.2 ns
        // Lead = 6.9 ns; lowering borrowed 308 -> 140 shifts +8.4 against pick -> worst-case lead = -1.5 ns!
        const pick = clockOf("pick", {
            ranking: { wake_ups_per_minute: 360 },
            counts: countsOf({ input_wake_ups: 360, counters: 1 }),
        });
        const rival = clockOf("rival", {
            ranking: { wake_ups_per_minute: 180 },
            counts: countsOf(
                { output_wake_ups_other_machine: 180, counters: 1 },
                {},
                [{ part: "output_wake_ups_other_machine", prototype: "chemical-plant", count_per_minute: 180 }],
            ),
        });
        const ranked = rankFinishedList([pick, rival], "prism-1-0");
        expect(ranked.order).toEqual([0, 1]);
        expect(ranked.uncertainty!.price_uncertain).toBe(true);
        expect(ranked.uncertainty!.disputed_prices).toEqual(["output_wake_ups_other_machine"]);
        expect(ranked.uncertainty!.turning_rivals[0].alone_enough).toEqual(["output_wake_ups_other_machine"]);
        expect(ranked.uncertainty!.turning_rivals[0].worst_case_lead_ns).toBeCloseTo(-1.5, 9);
    });

    it("checks every rival in the group for price reversals and ignores unestimated rivals", () => {
        // Pick: 2 deciders (16.8) + 1 counter (10.8) = 27.6 ns
        // Rival 1 (2nd in Prism): 2 deciders + 1 counter + 360 input wakeups (8.5) = 36.1 ns (cannot turn pick)
        // Rival 2 (3rd in Prism): 0 deciders + 1 counter + 1200 input wakeups (28.333...) = 39.133... ns
        // Lead vs Rival 2 = 11.533... ns; raising deciders (2 vs 0) shifts 2 * 22.6 = +45.2 -> turns pick!
        const pick = clockOf("pick", { ranking: { wake_ups_per_minute: 0 }, counts: countsOf({ deciders: 2, counters: 1 }) });
        const safe_second = clockOf("second", { ranking: { wake_ups_per_minute: 360 }, counts: countsOf({ deciders: 2, counters: 1, input_wake_ups: 360 }) });
        const turning_third = clockOf("third", { ranking: { wake_ups_per_minute: 1200 }, counts: countsOf({ counters: 1, input_wake_ups: 1200 }) });
        const unestimated = clockOf("missing", { ranking: { wake_ups_per_minute: 5 }, counts: null });

        const ranked = rankFinishedList([pick, safe_second, turning_third, unestimated], "prism-1-0");
        expect(ranked.order).toEqual([0, 1, 2, 3]);
        expect(ranked.uncertainty!.price_uncertain).toBe(true);
        expect(ranked.uncertainty!.turning_rivals.map(it => it.rival_index)).toEqual([2]);
        expect(ranked.uncertainty!.disputed_prices).toEqual(["deciders"]);

        // Without turning_third, unestimated alone does not make pick uncertain.
        const certain = rankFinishedList([pick, safe_second, unestimated], "prism-1-0");
        expect(certain.uncertainty!.uncertain).toBe(false);
        expect(certain.uncertainty!.price_uncertain).toBe(false);
        expect(certain.uncertainty!.unpriced_differences).toEqual([]);
    });

    it("applies the separate unpriced comparison rule: Axiom's first when models disagree, Prism's second when they agree", () => {
        // Pick (index 0): 100 wakeups, 1 counter (10.8) + 100 input (2.361) = 13.161, unpriced belt_wake_ups = 0
        // Prism second (index 1): 200 wakeups, 1 counter + 200 input (4.722) = 15.522, unpriced belt_wait_ticks = 500
        // Axiom first (index 2): 0 wakeups, 1 counter + 500 switches (2.736) + 500 rest (15.056) = 28.592, unpriced belt_wake_ups = 12
        const pick = clockOf("pick", {
            ranking: { wake_ups_per_minute: 100 },
            counts: countsOf({ counters: 1, input_wake_ups: 100 }),
        });
        const prism_second = clockOf("prism-second", {
            ranking: { wake_ups_per_minute: 200 },
            counts: countsOf({ counters: 1, input_wake_ups: 200 }, { belt_wait_ticks: 500 }),
        });
        const axiom_first = clockOf("axiom-first", {
            ranking: { wake_ups_per_minute: 0 },
            counts: countsOf({ counters: 1, switches: 500, switch_ons_at_rest: 500 }, { belt_wake_ups: 12 }),
        });

        // Models disagree (Prism picks 0, Axiom picks 2): unpriced comparison is strictly against Axiom's first (index 2).
        const disagree = rankFinishedList([pick, prism_second, axiom_first], "prism-1-0");
        expect(disagree.order).toEqual([0, 1, 2]);
        expect(disagree.uncertainty!.price_uncertain).toBe(false);
        expect(disagree.uncertainty!.unpriced_comparison_index).toBe(2);
        expect(disagree.uncertainty!.unpriced_differences.map(it => it.id)).toEqual(["belt_wake_ups"]);
        expect(disagree.uncertainty!.uncertain).toBe(true);

        // Models agree (without axiom_first, both pick 0): unpriced comparison is against Prism's second (index 1).
        const agree = rankFinishedList([pick, prism_second], "prism-1-0");
        expect(agree.order).toEqual([0, 1]);
        expect(agree.uncertainty!.unpriced_comparison_index).toBe(1);
        expect(agree.uncertainty!.unpriced_differences.map(it => it.id)).toEqual(["belt_wait_ticks"]);
        expect(agree.uncertainty!.uncertain).toBe(true);

        // Sole clock in top group: Prism's second is in a lower tier, so neither prices nor unpriced diffs can change the pick.
        const sole = rankFinishedList([
            pick,
            clockOf("miss", { ranking: { meets_target_rate: false, rate_off_target: -1 }, counts: countsOf({}, { belt_wait_ticks: 500 }) }),
        ], "prism-1-0");
        expect(sole.uncertainty!.uncertain).toBe(false);
        expect(sole.uncertainty!.unpriced_comparison_index).toBeNull();
        expect(sole.uncertainty!.unpriced_differences).toEqual([]);
    });

    it("breaks mathematically equal priced sums with Axiom and flags disputed-price uncertainty without float drift", () => {
        // B's wakeups cost (84 * 85 + 75 * 308) / 3600 = 8.4 ns/tick, matching A's extra decider (exact total 49.79 ns/tick each).
        const a = clockOf("a", {
            ranking: { wake_ups_per_minute: 0 },
            counts: countsOf({
                switches: 360,
                switch_ons_at_rest: 180,
                wired_inserters: 2,
                deciders: 3,
                counters: 1,
            }),
        });
        const b = clockOf("b", {
            ranking: { wake_ups_per_minute: 159 },
            counts: countsOf({
                input_wake_ups: 84,
                output_wake_ups_assembling_machine: 75,
                switches: 360,
                switch_ons_at_rest: 180,
                wired_inserters: 2,
                deciders: 2,
                counters: 1,
            }),
        });
        expect(a.prism_estimate!.ns_per_tick).toBe(49.79);
        expect(b.prism_estimate!.ns_per_tick).toBe(49.79);
        const ranked = rankFinishedList([a, b], "prism-1-0");
        expect(ranked.order).toEqual([0, 1]);
        expect(ranked.reasons).toEqual(["wakes"]);
        expect(ranked.uncertainty!.uncertain).toBe(true);
        expect(ranked.uncertainty!.price_uncertain).toBe(true);
        expect(ranked.uncertainty!.disputed_prices).toEqual(["deciders"]);
    });

    it("keeps exact ties and price-reversal certainty identical across shallow copies, structuredClone, and JSON round-trips", () => {
        // B's wakeups cost (244 * 85 + 295 * 308) / 3600 = 31 ns/tick, so changing deciders from 8.4 to 31 ties exactly and A still wins by wakes.
        const a = clockOf("a", {
            ranking: { wake_ups_per_minute: 0 },
            counts: countsOf({
                switches: 240,
                switch_ons_at_rest: 120,
                wired_inserters: 2,
                deciders: 3,
                counters: 1,
            }),
        });
        const b = clockOf("b", {
            ranking: { wake_ups_per_minute: 539 },
            counts: countsOf({
                input_wake_ups: 244,
                output_wake_ups_assembling_machine: 295,
                switches: 240,
                switch_ons_at_rest: 120,
                wired_inserters: 2,
                deciders: 2,
                counters: 1,
            }),
        });
        const baseline = rankFinishedList([a, b], "prism-1-0");
        expect(baseline.order).toEqual([0, 1]);
        expect(baseline.reasons).toEqual(["estimate"]);
        expect(baseline.uncertainty!.price_uncertain).toBe(false);
        expect(baseline.uncertainty!.uncertain).toBe(false);
        expect(baseline.uncertainty!.disputed_prices).toEqual([]);
        for (const variant of [
            [{ ...a, prism_estimate: { ...a.prism_estimate! } }, { ...b, prism_estimate: { ...b.prism_estimate! } }],
            structuredClone([a, b]),
            JSON.parse(JSON.stringify([a, b])) as typeof a[],
        ]) {
            const ranked = rankFinishedList(variant, "prism-1-0");
            expect(ranked.order).toEqual(baseline.order);
            expect(ranked.reasons).toEqual(baseline.reasons);
            expect(ranked.uncertainty).toEqual(baseline.uncertainty);
        }
    });

    it("orders a genuine tiny cost difference smaller than float64 ULP strictly by estimate with no tolerance band", () => {
        // Difference is 85 / (3600 * 1e14) ns/tick (~2.36e-16 ns/tick): both display 10.8 in float64, yet B is strictly cheaper.
        const a_counts: PrismClockCounts = {
            ...countsOf({ counters: 1, input_wake_ups: 1e-14 }),
            exact_priced: { input_wake_ups: ["1", "100000000000000"] },
        };
        const b_counts: PrismClockCounts = countsOf({ counters: 1 });
        const a = clockOf("a", { ranking: { wake_ups_per_minute: 0, signals_per_minute: 10 }, counts: a_counts });
        const b = clockOf("b", { ranking: { wake_ups_per_minute: 0, signals_per_minute: 20 }, counts: b_counts });
        expect(a.prism_estimate!.ns_per_tick).toBe(10.8);
        expect(b.prism_estimate!.ns_per_tick).toBe(10.8);
        for (const variant of [
            [a, b],
            [{ ...a, prism_estimate: { ...a.prism_estimate! } }, { ...b, prism_estimate: { ...b.prism_estimate! } }],
            structuredClone([a, b]),
            JSON.parse(JSON.stringify([a, b])) as typeof a[],
        ]) {
            const ranked = rankFinishedList(variant, "prism-1-0");
            expect(ranked.order).toEqual([1, 0]);
            expect(ranked.reasons).toEqual(["estimate"]);
        }
    });
});
