use crate::config::{self, RadiusTable};
use crate::contracts::options::RunOptions;
use crate::contracts::request::Members;
use crate::run::{ClockResult, Reader, RunInput, clock_run};
use serde_json::{Value, json};

fn gear_cut() -> Value {
    let mut request: Value = serde_json::from_str(include_str!("../../tests/fixtures/fractional-loss.json")).unwrap();
    request["config"]["chests"][1] = json!({"type":"infinity-chest", "id":2, "item_filter":[], "remove_unfiltered_items":true});
    request["config"].as_object_mut().unwrap().remove("drills");
    request["options"]["disturbance_trial"]["loss"]["item"]["name"] = json!("iron-gear-wheel");
    request["options"]["disturbance_trial"]["places"] = json!([0]);
    request["options"]["disturbance_trial"]["shares"] = json!([1]);
    request
}

fn answer(request: &Value, members: Members, layout: Option<Value>, record: bool, reader: Option<Reader<'_>>) -> Value {
    let config = config::config_of_value(request["config"].clone()).unwrap();
    let options = RunOptions::parse(&request["options"].to_string()).unwrap();
    let copies = layout.map(|layout| crate::copies::Copies::of(
        &serde_json::from_value(request["config"].clone()).unwrap(),
        &serde_json::from_value(layout).unwrap(),
    ).unwrap());
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let radius = RadiusTable::builtin();
    let input = RunInput { config: &config, options: &options, data: &data, radius: &radius, prepared: None,
        loss_series: record, members, copies: copies.as_ref() };
    let ClockResult::Run(run) = clock_run(&input, reader).unwrap() else { panic!("expected a clock run") };
    assert_eq!(run.loss_series.is_some(), record);
    serde_json::from_str(&crate::answer_text::outcome_text(&run, members)).unwrap()
}

fn assert_reason(answer: &Value, reason: &str) {
    let reasons = &answer["loop_ledger"]["cut_reasons"];
    assert_eq!(reasons[reason], 1, "expected one {reason} cut, got {reasons}");
}

fn assert_equal_except_ledger(mut left: Value, mut right: Value) {
    left.as_object_mut().unwrap().remove("loop_ledger");
    right.as_object_mut().unwrap().remove("loop_ledger");
    assert_eq!(left, right);
}

fn assert_tick_totals(answer: &Value) {
    let legacy = answer["loops"].as_object().unwrap();
    let mut total = 0;
    for (name, ticks) in legacy {
        let work = &answer["loop_ledger"][name];
        if ticks.is_null() {
            assert!(work.is_null(), "unexpected ledger row for {name}");
            continue;
        }
        let mut credited = work["stepped"].as_u64().unwrap() + work["credited"].as_u64().unwrap_or(0);
        if name == "loss" {
            credited += work["left_out"].as_u64().unwrap();
        }
        assert_eq!(*ticks, credited, "legacy ticks in {name}");
        total += credited;
    }
    assert_eq!(answer["ticks"], total);
}

#[test]
fn subtick_cut_jumps_and_keeps_the_restore_tail_and_tick_totals() {
    let mut request = gear_cut();
    // The limit is inside a clock cycle. A restore tail would reach the limit first.
    request["options"]["disturbance_trial"]["loss_limit_ticks"] = json!(2529);
    request["options"]["warmup_window_cycles"] = json!(100);
    let on = answer(&request, Members::default(), None, false, None);
    assert_reason(&on, "jumped");
    request["options"]["cut_wait_jump"] = json!(false);
    let off = answer(&request, Members::default(), None, false, None);
    assert_reason(&off, "not_keyed");
    let ledger = |answer: &Value, name: &str, field: &str| answer["loop_ledger"][name][field].as_u64().unwrap();
    let skipped = ledger(&on, "loss", "left_out");
    assert!(skipped > 0);
    assert_eq!(ledger(&off, "loss", "left_out"), 0);
    assert!(ledger(&on, "warm_up", "left_out") > 0);
    assert_eq!(ledger(&on, "loss", "stepped") + skipped, ledger(&off, "loss", "stepped"));
    assert_eq!(on["loops"]["loss"], ledger(&off, "loss", "stepped"));
    assert_eq!(on["loop_ledger"]["loss"]["proved"], true);
    assert_eq!(off["loop_ledger"]["loss"]["proved"], false);
    assert_eq!(on["loop_ledger"]["warm_up"]["proved"], true);
    assert_tick_totals(&on);
    assert_tick_totals(&off);
    assert_equal_except_ledger(on, off);
}

#[test]
fn a_quiet_cut_keeps_its_original_restore_tail() {
    let mut request = gear_cut();
    request["options"]["disturbance_trial"]["loss"]["item"]["name"] = json!("iron-plate");
    let on = answer(&request, Members::default(), None, false, None);
    assert_reason(&on, "no_repeat");
    request["options"]["cut_wait_jump"] = json!(false);
    let off = answer(&request, Members::default(), None, false, None);
    assert_equal_except_ledger(on, off);
}

#[test]
fn a_copy_trial_can_jump_without_a_live_copy_member() {
    let mut request = gear_cut();
    request["config"]["setpoint"]["copies"] = json!(2);
    request["config"]["setpoint"]["items_per_second"]["numerator"] = json!(32);
    request["options"]["disturbance_trial"]["copies"] = json!({"lanes":[]});
    request["options"]["build_copies"] = json!({"later": ["whole"]});
    let layout = json!({"rows": [], "copies": {"later": ["whole"]}});
    let on = answer(&request, Members::default(), Some(layout.clone()), false, None);
    assert_reason(&on, "jumped");
    let members = Members { copies: true, ..Members::default() };
    let observed = answer(&request, members, Some(layout.clone()), false, None);
    assert_reason(&observed, "not_keyed");
    assert!(!observed["copies"].is_null());
    request["options"]["cut_wait_jump"] = json!(false);
    assert_equal_except_ledger(on, answer(&request, Members::default(), Some(layout.clone()), false, None));
    assert_equal_except_ledger(observed, answer(&request, members, Some(layout), false, None));
}

#[test]
fn a_loss_series_alone_keeps_every_cut_tick() {
    assert_reason(&answer(&gear_cut(), Members::default(), None, true, None), "not_keyed");
}

#[test]
fn a_reader_alone_keeps_every_cut_tick() {
    assert_reason(&answer(&gear_cut(), Members::default(), None, false, Some(&mut |_, _| {})), "not_keyed");
}

#[test]
fn orbit_judging_keeps_every_cut_tick() {
    let mut request = gear_cut();
    request["options"]["orbit_judging"] = json!(true);
    assert_reason(&answer(&request, Members::default(), None, false, None), "not_keyed");
}

#[test]
fn the_final_hand_count_keeps_every_drop_during_the_cut() {
    let mut request = gear_cut();
    request["options"]["final_hand_drops"] = json!("inserter:2");
    let on = answer(&request, Members::default(), None, false, None);
    assert_reason(&on, "not_keyed");
    assert!(on["final_hand_drops"].as_f64().unwrap() > 100.0);
    request["options"]["cut_wait_jump"] = json!(false);
    assert_equal_except_ledger(on, answer(&request, Members::default(), None, false, None));
}

#[test]
fn a_reused_preparation_is_credited_but_its_ticks_are_stepped_only_once() {
    let mut request = gear_cut();
    request["options"].as_object_mut().unwrap().remove("disturbance_trial");
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let mut session = crate::session::Session::new(data, RadiusTable::builtin());
    let run = |session: &mut crate::session::Session, request: &Value| -> Value {
        serde_json::from_str(&session.run(&request["config"].to_string(), &request["options"].to_string(), None, Members::default()).unwrap()).unwrap()
    };
    let first = run(&mut session, &request);
    let cached = run(&mut session, &request);
    request["options"]["warmup_window_cycles"] = json!(4);
    let reused = run(&mut session, &request);
    let credited = first["loops"]["prepare"].as_u64().unwrap();
    assert!(credited > 0);
    assert_eq!(reused["loops"]["prepare"], credited);
    assert_eq!(first["loop_ledger"]["prepare"]["stepped"], credited);
    assert_eq!(reused["loop_ledger"]["prepare"]["stepped"], 0);
    assert_eq!(reused["loop_ledger"]["prepare"]["credited"], credited);
    assert_eq!(cached["loop_ledger"]["span"]["stepped"], 0);
    for answer in [&first, &cached, &reused] { assert_tick_totals(answer); }
    assert_equal_except_ledger(first, cached);
}

#[test]
fn no_proof_stride_keeps_the_cut_unkeyed() {
    let mut request = gear_cut();
    request["config"]["inserters"][0]["overrides"]["enable_control"]["window_cycle_ticks"] = json!(27.5);
    let on = answer(&request, Members::default(), None, false, None);
    assert_reason(&on, "not_keyed");
    request["options"]["cut_wait_jump"] = json!(false);
    assert_equal_except_ledger(on, answer(&request, Members::default(), None, false, None));
}

#[test]
fn drop_records_and_loss_trials_are_refused_before_preparation() {
    let request = gear_cut();
    let config = config::config_of_value(request["config"].clone()).unwrap();
    let options = RunOptions::parse(&request["options"].to_string()).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let radius = RadiusTable::builtin();
    let members = Members { drops: true, ..Members::default() };
    let input = RunInput { config: &config, options: &options, data: &data, radius: &radius, prepared: None,
        loss_series: false, members, copies: None };
    let error = clock_run(&input, Some(&mut |stage, _| panic!("loss and drops reached {stage}"))).err();
    assert_eq!(error.as_deref(), Some("drops: a run with loss trials (no reader records one)"));
}

#[test]
fn a_live_timetable_keeps_every_cut_tick() {
    let mut request = gear_cut();
    request["options"]["record_timetable"] = json!(true);
    let on = answer(&request, Members::default(), None, false, None);
    assert_reason(&on, "not_keyed");
    assert!(!on["timetable"].is_null());
    request["options"]["cut_wait_jump"] = json!(false);
    assert_equal_except_ledger(on, answer(&request, Members::default(), None, false, None));
}

#[test]
fn output_lines_observation_keeps_the_live_timeline() {
    let mut request = gear_cut();
    let members = Members { output_lines: Some(true), ..Members::default() };
    let on = answer(&request, members, None, false, None);
    assert_reason(&on, "not_keyed");
    assert!(!on["output_lines"].is_null());
    request["options"]["cut_wait_jump"] = json!(false);
    assert_equal_except_ledger(on, answer(&request, members, None, false, None));
}

#[test]
fn an_output_block_replay_starts_from_the_unabridged_world() {
    let mut request = gear_cut();
    request["options"]["exact_window_cycle"] = json!({"numerator": 28, "denominator": 1});
    request["options"]["disturbance_trial"]["window_cycle_ticks"] = json!(28);
    for inserter in request["config"]["inserters"].as_array_mut().unwrap() {
        inserter["overrides"]["enable_control"]["window_cycle_ticks"] = json!(28);
    }
    let without_trace = answer(&request, Members::default(), None, false, None);
    assert_reason(&without_trace, "jumped");
    request["options"]["output_block_trace"] = json!({
        "settle_ticks": 1, "clock_place": 0, "stock_item": crate::ItemRef::normal("iron-gear-wheel"),
        "ingredient_item": crate::ItemRef::normal("iron-plate"), "rows": 4, "cut_after_row": 1, "restore_after_row": 2,
        "seeds": [{"machine":"machine:1", "output_inserter":"inserter:2", "stock":2, "ingredient":2, "progress":0, "bonus_progress":0}],
    });
    let on = answer(&request, Members::default(), None, false, None);
    assert_reason(&on, "not_keyed");
    assert_eq!(on["output_block_rows"].as_array().unwrap().len(), 4);
    request["options"]["cut_wait_jump"] = json!(false);
    assert_equal_except_ledger(on, answer(&request, Members::default(), None, false, None));
}

#[test]
fn a_partial_cut_that_proves_a_repeat_still_records_quiet_stretches() {
    let request = gear_cut();
    let config = config::config_of_value(request["config"].clone()).unwrap();
    let options = RunOptions::parse(&request["options"].to_string()).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let radius = RadiusTable::builtin();
    let build = config::build_for_run(&config, &data).unwrap();
    let (world, labels) = options.world_of(&build, &data, &radius, true, &[]).unwrap();
    let mut trial = crate::loss::TrialOptions::parse(options.disturbance_trial.as_ref().unwrap()).unwrap();
    trial.skipped_trials = vec![crate::loss::Skipped { plan_index: 0, stopped_after_ticks: Some(3000.0) }];
    trial.shares = Some(vec![0.5]);
    // Make inactivity shorter than the clock, to exercise the check across the proof boundary.
    let args = crate::loss::Args { bin_ticks: 105, window_cycles: 4, quiet_ticks: 2.0, proof_stride: Some(1),
        terminal_branches: vec![], clock_counts_one_at: None, start_tick: world.tick,
        output_ids: vec!["inserter:2".into()], output_arms: vec![], fluid_output: false, watched_exports: vec![], output_takers: None };
    let plan = build.plan_build();
    let run = |jump| super::loss_trials_with_jump(&mut world.clone(), &labels, &plan, &[1], &trial, &args,
        None, false, false, &mut |_, _| {}, jump).unwrap().0;
    let on = run(true);
    let off = run(false);
    assert!(on.cut_work.proved);
    assert_eq!(on.cut_work.reasons.refused_quiet, 1);
    assert!(on.trials[0].stopped_after_ticks.is_some());
    assert_eq!(on.trials[0].stopped_after_ticks, off.trials[0].stopped_after_ticks);
    assert_eq!(serde_json::to_value(&on).unwrap(), serde_json::to_value(&off).unwrap());
}

#[test]
fn a_copy_trial_preserves_the_requested_belt_key_and_lanes() {
    let mut request = gear_cut();
    request["config"]["inserters"][1]["sink"] = json!({"type": "belt", "id": 1});
    request["config"]["belts"] = json!([{
        "id": 1, "type": "turbo-transport-belt", "flow_direction": 4,
        "lanes": [{"ingredient": null, "stack_size": 4},
            {"ingredient": crate::ItemRef::normal("iron-gear-wheel"), "stack_size": 4, "lane_end": {"kind":"infinite"}}],
    }]);
    request["config"]["output_belt"] = json!({"stretches":[{"points":[
        {"drop":1,"lane":"right"}, {"tiles":4,"lane_end":{"kind":"infinite"}}
    ]}]});
    request["options"]["disturbance_trial"]["copies"] = json!({"lanes":[]});
    request["options"]["build_copies"] = json!({"later": []});
    let layout = json!({"rows": [], "copies": {"later": []}, "read_output_key": true,
        "lane_observation":{"full_warmup":false}});
    let unobserved = answer(&request, Members::default(), Some(layout.clone()), false, None);
    assert_reason(&unobserved, "jumped");
    let members = Members { copies: true, ..Members::default() };
    let on = answer(&request, members, Some(layout.clone()), false, None);
    assert_reason(&on, "not_keyed");
    assert_eq!(on["copies"]["output_key"]["occurrences"], 1);
    assert!(on["copies"]["lanes"].is_array());
    request["options"]["cut_wait_jump"] = json!(false);
    assert_equal_except_ledger(on, answer(&request, members, Some(layout), false, None));
}
