//! A partial copy's recovery is judged per terminal branch, at the share of the branch's planned output its arms
//! carry (FIO-6, Step 2). Each case is its own test.
use super::*;

fn arm(id: &str, sink: &str, product: &str, hands: f64, stack: f64) -> OutputArm {
    OutputArm { id: id.into(), sink: sink.into(), product: product.into(), plan: Some((hands, stack)) }
}

fn ids(of: &[&str]) -> Vec<String> {
    of.iter().map(|s| s.to_string()).collect()
}

const SURPLUS_64: Rate = Rate { share: 64.0, hand: 3.0, surplus: true };
const EXACT_64: Rate = Rate { share: 64.0, hand: 0.0, surplus: false };

/// Each part's bins: in every bin, the output of its arms summed
fn part_bins(plan: &PartCopyPlan, per_arm: &[(&str, Vec<f64>)]) -> Vec<Vec<f64>> {
    plan.parts.iter().map(|part| {
        let n = per_arm.iter().map(|(_, b)| b.len()).max().unwrap_or(0);
        (0..n).map(|bin| per_arm.iter().filter(|(id, _)| part.arms.iter().any(|a| a == id)).map(|(_, b)| b[bin]).sum()).collect()
    }).collect()
}

fn total(bins: &[Vec<f64>]) -> Vec<f64> {
    (0..bins.iter().map(Vec::len).max().unwrap_or(0)).map(|bin| bins.iter().map(|b| b[bin]).sum()).collect()
}

fn rates_of(plan: &PartCopyPlan) -> Vec<Rate> {
    plan.parts.iter().map(|p| p.rate).collect()
}

/// The partial copy judged over its last `hold` bins (`judge_recovery`, no repeat)
fn judged(plan: &PartCopyPlan, per_arm: &[(&str, Vec<f64>)], hold: usize) -> Judged {
    let bins = part_bins(plan, per_arm);
    judge_recovery(&total(&bins), None, hold, &rates_of(plan), &bins)
}

fn after_loss(lost: usize, then: f64, bins: usize) -> Vec<f64> {
    (0..bins).map(|b| if b < lost { 0.0 } else { then }).collect()
}

/// The rule's worked example: three arms of one branch, the same product into the same sink, planned 32, 16 and 16 of 64
fn worked_example() -> (Vec<OutputArm>, Vec<String>) {
    let arms = vec![arm("a", "machine:9", "gear", 32.0, 1.0), arm("b", "machine:9", "gear", 16.0, 1.0), arm("c", "machine:9", "gear", 16.0, 1.0)];
    (arms, ids(&["a", "b", "c"]))
}

#[test]
fn the_worked_example_owes_48_and_passes_on_a_sustained_16_32_split() {
    let (arms, branch) = worked_example();
    let plan = part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &ids(&["a", "b"])).expect("a judged partial copy");
    assert_eq!(plan.parts.len(), 1);
    assert_eq!(plan.parts[0].arms, ids(&["a", "b"]));
    assert_eq!(plan.parts[0].share, 0.75);
    assert_eq!(plan.parts[0].rate, Rate { share: 48.0, hand: 2.0, surplus: true });
    assert!(plan.absent_branches.is_empty());
    let recovered = judged(&plan, &[("a", after_loss(2, 16.0, 10)), ("b", after_loss(2, 32.0, 10))], 4);
    assert!(recovered.recovers);
    assert_eq!(recovered.recovered_after_bins, Some(2.0));
    let short = judged(&plan, &[("a", after_loss(2, 16.0, 10)), ("b", after_loss(2, 16.0, 10))], 4);
    assert!(!short.recovers, "32 of the 48 owed");
}

#[test]
fn the_share_is_weighed_in_items_not_hands() {
    // 10 hands of 4 and 10 hands of 1: 40 and 10 items; a share counted in hands would owe 25
    let arms = vec![arm("a", "belt:1", "gear", 10.0, 4.0), arm("b", "belt:1", "gear", 10.0, 1.0)];
    let branch = ids(&["a", "b"]);
    let plan = part_copy_plan(&[Rate { share: 50.0, hand: 0.0, surplus: false }], &[&branch[..]], &arms, &ids(&["a"])).unwrap();
    assert_eq!(plan.parts[0].share, 0.8);
    assert_eq!(plan.parts[0].rate.share, 40.0);
    let trace = [("a", after_loss(1, 40.0, 9))];
    assert!(judged(&plan, &trace, 4).recovers);
    let by_hands = Rate { share: 25.0, ..plan.parts[0].rate };
    let bins = part_bins(&plan, &trace);
    assert!(!judge_recovery(&total(&bins), None, 4, &[by_hands], &bins).recovers, "the mock tells items from hands");
}

#[test]
fn the_share_is_fixed_before_the_loss() {
    let (arms, branch) = worked_example();
    let present = ids(&["a", "b"]);
    let plan = part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &present).unwrap();
    // after the loss only one arm moves, then only the other: the target stays the planned 48
    for trace in [[("a", after_loss(2, 48.0, 10)), ("b", vec![0.0; 10])], [("a", vec![0.0; 10]), ("b", after_loss(2, 48.0, 10))]] {
        assert_eq!(part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &present).unwrap(), plan);
        assert_eq!(plan.parts[0].rate.share, 48.0);
        assert!(judged(&plan, &trace, 4).recovers);
    }
}

fn one_branch_copy(bins: Vec<f64>) -> CopyBins {
    CopyBins { branches: vec![bins.clone()], bins, ..CopyBins::default() }
}

#[test]
fn the_hold_is_judged_at_the_share() {
    let (arms, branch) = worked_example();
    let plan = part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &ids(&["a", "b"])).unwrap();
    let copy = one_branch_copy(after_loss(2, 48.0, 8));
    let at_share = judge_copy(&copy, None, 4, &rates_of(&plan), false, false, || unreachable!());
    assert!(at_share.recovers && !at_share.proven);
    assert!(!judge_copy(&copy, None, 4, &[SURPLUS_64], false, false, || unreachable!()).recovers, "the full copy's rate");
}

#[test]
fn a_proved_repeat_is_judged_at_the_share() {
    let (arms, branch) = worked_example();
    let plan = part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &ids(&["a", "b"])).unwrap();
    let copy = one_branch_copy(vec![0.0, 48.0, 48.0, 48.0, 48.0]);
    let at_share = judge_copy(&copy, Some(1), 4, &rates_of(&plan), false, false, || unreachable!());
    assert!(at_share.recovers && at_share.proven);
    assert_eq!(at_share.recovered_after_bins, Some(1.0));
    assert!(!judge_copy(&copy, Some(1), 4, &[SURPLUS_64], false, false, || unreachable!()).recovers, "the full copy's rate");
}

#[test]
fn a_repeat_short_in_its_bins_is_counted_again_on_the_clock_at_the_share() {
    let (arms, branch) = worked_example();
    let plan = part_copy_plan(&[EXACT_64], &[&branch[..]], &arms, &ids(&["a", "b"])).unwrap();
    assert_eq!(plan.parts[0].rate, Rate { share: 48.0, hand: 0.0, surplus: false });
    // 40 and 56 in turn in the bins, 48 between the clock's counts of 1
    let copy = CopyBins {
        bins: vec![40.0, 56.0, 40.0, 56.0],
        branches: vec![vec![40.0, 56.0, 40.0, 56.0]],
        starts: vec![vec![0.0], vec![40.0], vec![96.0], vec![136.0]],
        marks: vec![vec![0.0], vec![48.0], vec![96.0], vec![144.0]],
        counter: None,
    };
    let in_bins = judge_recovery(&copy.bins, Some(0), 4, &rates_of(&plan), &copy.branches);
    assert!(!in_bins.recovers, "the bins alone are not at the rate");
    let on_clock = judge_copy(&copy, Some(0), 4, &rates_of(&plan), true, false, || vec![192.0]);
    assert!(on_clock.recovers);
    assert_eq!(on_clock.ends_in_on_the_clock, Some(vec![48.0; 4]));
    let full = judge_copy(&copy, Some(0), 4, &[EXACT_64], true, false, || vec![192.0]);
    assert!(!full.recovers, "the full copy's rate");
}

#[test]
fn arms_into_the_same_sink_trade_work_and_independent_sinks_do_not() {
    let (arms, branch) = worked_example();
    let shift = [("a", after_loss(2, 16.0, 10)), ("b", after_loss(2, 32.0, 10))];
    let traded = part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &ids(&["a", "b"])).unwrap();
    assert!(judged(&traded, &shift, 4).recovers);
    // the same arms, b into a sink of its own
    let mut apart = arms.clone();
    apart[1].sink = "machine:10".into();
    let split = part_copy_plan(&[SURPLUS_64], &[&branch[..]], &apart, &ids(&["a", "b"])).unwrap();
    assert_eq!(split.parts.iter().map(|p| (p.sink.as_str(), p.rate.share)).collect::<Vec<_>>(), [("machine:9", 32.0), ("machine:10", 16.0)]);
    assert!(!judged(&split, &shift, 4).recovers);
    let bins = part_bins(&split, &shift);
    assert!(!split.parts[0].rate.holds(tail(&bins[0], 6).iter()), "a, short");
    assert!(split.parts[1].rate.holds(tail(&bins[1], 6).iter()), "b, over into a sink that takes it");
}

#[test]
fn no_pooling_of_different_products_into_one_sink() {
    let arms = vec![arm("a", "machine:9", "gear", 32.0, 1.0), arm("b", "machine:9", "plate", 16.0, 1.0), arm("c", "machine:9", "plate", 16.0, 1.0)];
    let branch = ids(&["a", "b", "c"]);
    let plan = part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &ids(&["a", "b"])).unwrap();
    assert_eq!(plan.parts.iter().map(|p| (p.product.as_str(), p.rate.share)).collect::<Vec<_>>(), [("gear", 32.0), ("plate", 16.0)]);
    // gear 8 short, plate 8 over
    let trace = [("a", after_loss(2, 24.0, 10)), ("b", after_loss(2, 24.0, 10))];
    assert!(!judged(&plan, &trace, 4).recovers);
    let pooled = Rate { share: 48.0, hand: 2.0, surplus: true };
    let bins = vec![total(&part_bins(&plan, &trace))];
    assert!(judge_recovery(&bins[0], None, 4, &[pooled], &bins).recovers, "pooled, they would pass");
}

#[test]
fn no_pooling_of_a_surplus_on_another_branch() {
    let rates = [Rate { share: 32.0, hand: 2.0, surplus: true }, Rate { share: 32.0, hand: 2.0, surplus: true }];
    let arms = vec![arm("a", "machine:9", "gear", 16.0, 1.0), arm("b", "machine:10", "gear", 16.0, 1.0),
        arm("c", "machine:9", "gear", 16.0, 1.0), arm("d", "machine:10", "gear", 16.0, 1.0)];
    let (first, second) = (ids(&["a", "c"]), ids(&["b", "d"]));
    let plan = part_copy_plan(&rates, &[&first[..], &second[..]], &arms, &ids(&["a", "b"])).unwrap();
    assert_eq!(plan.parts.iter().map(|p| (p.branch, p.rate.share)).collect::<Vec<_>>(), [(0, 16.0), (1, 16.0)]);
    let trace = [("a", after_loss(2, 8.0, 10)), ("b", after_loss(2, 24.0, 10))];
    assert!(!judged(&plan, &trace, 4).recovers, "the first branch is 8 short");
    let bins = vec![total(&part_bins(&plan, &trace))];
    assert!(judge_recovery(&bins[0], None, 4, &[Rate { share: 32.0, hand: 2.0, surplus: true }], &bins).recovers, "pooled, they would pass");
}

#[test]
fn no_pooling_of_a_surplus_in_another_copy() {
    let (arms, branch) = worked_example();
    let plan = part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &ids(&["a", "b"])).unwrap();
    let partial = one_branch_copy(after_loss(2, 40.0, 10));
    let full = one_branch_copy(after_loss(2, 72.0, 10));
    let each = [
        judge_copy(&partial, None, 4, &rates_of(&plan), false, false, || unreachable!()),
        judge_copy(&full, None, 4, &[SURPLUS_64], false, false, || unreachable!()),
    ];
    assert!(!each[0].recovers && each[1].recovers);
    let summed: Vec<f64> = partial.bins.iter().zip(&full.bins).map(|(p, f)| p + f).collect();
    assert!(!judged_together(&each, &summed, None, 4).recovers);
    let pooled = Rate { share: 112.0, hand: 5.0, surplus: true };
    assert!(judge_recovery(&summed, None, 4, &[pooled], std::slice::from_ref(&summed)).recovers, "pooled, they would pass");
}

#[test]
fn a_branch_with_no_arm_in_the_copy_is_named_absent() {
    let rates = [Rate { share: 32.0, hand: 2.0, surplus: true }, Rate { share: 32.0, hand: 2.0, surplus: true }];
    let arms = vec![arm("a", "machine:9", "gear", 16.0, 1.0), arm("b", "machine:10", "gear", 32.0, 1.0), arm("c", "machine:9", "gear", 16.0, 1.0)];
    let (first, second) = (ids(&["a", "c"]), ids(&["b"]));
    let plan = part_copy_plan(&rates, &[&first[..], &second[..]], &arms, &ids(&["a"])).unwrap();
    assert_eq!(plan.parts.len(), 1);
    assert_eq!(plan.absent_branches, [1]);
}

#[test]
fn an_undefined_share_stays_unjudged() {
    let (mut arms, branch) = worked_example();
    arms[2].plan = None;
    assert_eq!(part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &ids(&["a", "b"])), Err(NotJudgedReason::IndeterminateShare));
    let nothing: Vec<OutputArm> = worked_example().0.into_iter().map(|a| OutputArm { plan: Some((0.0, 1.0)), ..a }).collect();
    assert_eq!(part_copy_plan(&[SURPLUS_64], &[&branch[..]], &nothing, &ids(&["a"])), Err(NotJudgedReason::IndeterminateShare));
}

#[test]
fn a_copy_with_no_scorable_output_stays_unjudged() {
    let (mut arms, branch) = worked_example();
    assert_eq!(part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &[]), Err(NotJudgedReason::NoScorableOutput), "an empty set");
    assert_eq!(part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &ids(&["z"])), Err(NotJudgedReason::NoScorableOutput), "no branch's arm");
    arms[0].plan = Some((0.0, 1.0));
    assert_eq!(part_copy_plan(&[SURPLUS_64], &[&branch[..]], &arms, &ids(&["a"])), Err(NotJudgedReason::NoScorableOutput), "an arm planned to move nothing");
}

#[test]
fn a_sampled_counter_counts_only_the_arms_of_the_part_it_judges() {
    // a partial copy holds arm a (32 of 64 into machine:9) and arm z, planned to move nothing into machine:8: z makes a part of
    // no share, which is left out, so the copy is judged at one rate, and the counter must not count what z drops
    let arms = vec![arm("a", "machine:9", "gear", 32.0, 1.0), arm("b", "machine:9", "gear", 32.0, 1.0), arm("z", "machine:8", "gear", 0.0, 1.0)];
    let branch = ids(&["a", "b", "z"]);
    let twins = ids(&["a", "z"]);
    let plan = part_copy_plan(&[EXACT_64], &[&branch[..]], &arms, &twins).unwrap();
    assert_eq!(plan.parts.len(), 1);
    let members = part_members(&[10, 11], &twins, &plan);
    assert_eq!(members, [vec![10]]);
    assert_eq!(counted_outputs(&members), Some(&[10][..]));
    // a full copy of one branch: all its output; more than one part: no sampled counter
    assert_eq!(counted_outputs(&[vec![10, 11]]), Some(&[10, 11][..]));
    assert_eq!(counted_outputs(&[vec![10], vec![11]]), None);
}

#[test]
fn a_copy_with_no_output_group_is_named_missing() {
    assert_eq!(copies_without_a_group(&[0, 1, 2], 3), [3]);
    assert_eq!(copies_without_a_group(&[0, 2], 2), [1]);
    assert!(copies_without_a_group(&[0, 1], 1).is_empty());
}

#[test]
fn a_saved_answer_counts_the_heap_of_a_partial_copys_part() {
    use crate::world::clone_bytes::slice_bytes;
    let share = PartShare { branch: "output".into(), sink: "belt:3".into(), product: "utility-science-pack".into(),
        arms: ids(&["inserter:3", "inserter:9"]), share: 0.25, per_bin: 96.0 };
    let part = PartCopy { outputs: ids(&["inserter:3", "inserter:9"]), expected_per_bin: 96.0, shares: vec![share], absent_branches: ids(&["machine:1"]) };
    let strings = |of: &[String]| slice_bytes(of) + of.iter().map(String::len).sum::<usize>();
    let shares = slice_bytes(&part.shares) + "output".len() + "belt:3".len() + "utility-science-pack".len() + strings(&part.shares[0].arms);
    assert_eq!(part.heap_bytes(), strings(&part.outputs) + shares + strings(&part.absent_branches));
}

/// Through the trial loop: a mock of two gear machines, each fed from one infinity chest and putting into another, so
/// each machine's output inserter is a terminal branch of its own. Its second copy is a partial copy of `holds`.
mod through_the_trial {
    use crate::config::{self, RadiusTable};
    use crate::contracts::options::RunOptions;
    use crate::contracts::request::Members;
    use crate::run::{ClockResult, RunInput, clock_run};
    use serde_json::{Value, json};

    fn clocked(start: u32, end: u32, order: u32) -> Value {
        json!({"enable_control": {"mode": "CLOCKED", "ranges": [{"start": start, "end": end}], "window_cycle_ticks": 26.25,
            "decider_build_order": order, "latency_ticks": 2}})
    }

    fn request(holds: &[&str], membership_assumed: bool) -> (Value, Value) {
        let mut request: Value = serde_json::from_str(include_str!("../../tests/fixtures/fractional-loss.json")).unwrap();
        let gear = json!({"name": "iron-gear-wheel", "quality": "normal"});
        request["config"]["setpoint"]["copies"] = json!(1.5);
        request["config"]["setpoint"]["items_per_second"] = json!({"numerator": 32, "denominator": 7});
        request["config"]["machines"] = json!([1, 2].map(|id| json!({"id": id, "recipe": gear, "productivity": 0, "crafting_speed": 4, "prototype": "assembling-machine-3"})));
        request["config"]["inserters"] = json!([
            {"id": 1, "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 2, "overrides": clocked(14, 19, 0)},
            {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 2}, "stack_size": 1, "overrides": clocked(3, 11, 1)},
            {"id": 3, "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 2}, "stack_size": 2, "overrides": clocked(14, 19, 2)},
            {"id": 4, "source": {"type": "machine", "id": 2}, "sink": {"type": "chest", "id": 2}, "stack_size": 1, "overrides": clocked(3, 11, 3)},
        ]);
        request["config"]["chests"][1] = json!({"type": "infinity-chest", "id": 2, "item_filter": [], "remove_unfiltered_items": true});
        request["config"].as_object_mut().unwrap().remove("drills");
        let trial = &mut request["options"]["disturbance_trial"];
        trial["expected_output_items"] = json!(2);
        trial["places"] = json!([0]);
        trial["shares"] = json!([1]);
        trial["copies"] = if membership_assumed { json!({"lanes": [], "membership_assumed": true}) } else { json!({"lanes": []}) };
        request["options"]["build_copies"] = json!({"later": [holds]});
        let layout = json!({"rows": [], "copies": {"later": [holds]}});
        (request, layout)
    }

    fn trial(holds: &[&str], membership_assumed: bool) -> Value {
        let (request, layout) = request(holds, membership_assumed);
        let config = config::config_of_value(request["config"].clone()).unwrap();
        let options = RunOptions::parse(&request["options"].to_string()).unwrap();
        let copies = crate::copies::Copies::of(&serde_json::from_value(request["config"].clone()).unwrap(), &serde_json::from_value(layout).unwrap()).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let radius = RadiusTable::builtin();
        let input = RunInput { config: &config, options: &options, data: &data, radius: &radius, prepared: None,
            loss_series: false, members: Members::default(), copies: Some(&copies) };
        let ClockResult::Run(run) = clock_run(&input, None).unwrap() else { panic!("expected a clock run") };
        let answer: Value = serde_json::from_str(&crate::answer_text::outcome_text(&run, Members::default())).unwrap();
        answer["fields"]["disturbance_trial"]["trials"][0].clone()
    }

    const SECOND_MACHINE: [&str; 5] = ["machine:2", "inserter:3", "inserter:4", "chest:1", "chest:2"];

    #[test]
    fn a_partial_copy_is_judged_at_its_share_of_the_branches_it_holds() {
        let trial = trial(&SECOND_MACHINE, false);
        assert_eq!(trial["copies_not_judged"], Value::Null, "{trial}");
        let copies = trial["copies"].as_array().unwrap();
        assert_eq!(copies.iter().map(|c| c["copy"].as_f64().unwrap()).collect::<Vec<_>>(), [1.0, 2.0]);
        assert_eq!(copies[0]["part"], Value::Null, "a full copy carries no part");
        let part = &copies[1]["part"];
        assert_eq!(part["outputs"], json!(["inserter:4"]));
        assert_eq!(part["absent_branches"], json!(["machine:1"]));
        assert_eq!(part["shares"][0]["branch"], "machine:2");
        assert_eq!(part["shares"][0]["arms"], json!(["inserter:4"]));
        assert_eq!(part["shares"][0]["share"], 1.0);
        assert_eq!(part["expected_per_bin"], part["shares"][0]["per_bin"]);
        assert_eq!(copies[1]["recovers"], true, "{trial}");
        assert_eq!(trial["recovers"], true);
    }

    #[test]
    fn an_assumed_membership_leaves_a_partial_copy_unjudged() {
        let trial = trial(&SECOND_MACHINE, true);
        assert_eq!(trial["copies_not_judged"], json!([2.0]));
        assert_eq!(trial["copies_not_judged_reasons"], json!([{"copy": 2.0, "reason": "membership_unknown"}]));
        assert_eq!(trial["copies"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_partial_copy_with_no_output_inserter_is_named_a_missing_group() {
        let trial = trial(&["machine:2", "inserter:3", "chest:1"], false);
        assert_eq!(trial["copies_not_judged"], json!([2.0]), "{trial}");
        assert_eq!(trial["copies_not_judged_reasons"], json!([{"copy": 2.0, "reason": "missing_group"}]));
    }
}
