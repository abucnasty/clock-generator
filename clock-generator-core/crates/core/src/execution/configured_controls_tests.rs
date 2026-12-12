use super::*;
use super::super::prepare::prepared;

#[test]
fn a_recorded_span_does_not_repeat_before_a_delayed_drill_starts() {
    let mut value: Value = serde_json::from_str(include_str!(
        "../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.json"
    )).unwrap();
    value.as_object_mut().unwrap().remove("format");
    for lane in value["belts"][0]["lanes"].as_array_mut().unwrap() {
        lane["lane_end"] = serde_json::json!({"kind":"infinite"});
    }
    value["inserters"][0]["overrides"] = serde_json::json!({"enable_control":{"mode":"ALWAYS"}});
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let radius = RadiusTable::builtin();
    let options = RunOptions {
        cold_start: Some(true),
        warmup_window_cycles: Some(0.0),
        simulate_window_cycles: Some(120.0),
        detect_repeat: Some(true),
        ..Default::default()
    };
    let input = |config| RunInput {
        config, options: &options, data: &data, radius: &radius, prepared: None,
        loss_series: false, members: Members::default(), copies: None,
    };
    let plain = config::config_of_value(value.clone()).unwrap();
    let bin = prepared(&input(&plain)).unwrap().plan.total_duration_ticks.to_decimal() as i64;
    let latency = 3 * bin - 1;
    value["drills"]["configs"][0]["overrides"] = serde_json::json!({"enable_control":{
        "mode":"CLOCKED", "ranges":[{"start":0,"end":bin}], "window_cycle_ticks":bin,
        "latency_ticks":latency, "decider_build_order":7
    }});
    let config = config::config_of_value(value).unwrap();
    let ClockResult::Run(result) = clock_run(&input(&config), None).unwrap() else {
        panic!("expected a clock run");
    };
    assert!(result.fields.state_repeat.is_none_or(|repeat|
        repeat.from_bin * repeat.bin_ticks >= latency as f64), "repeat started during drill darkness");
}

#[test]
fn configured_controls_keep_the_own_clock_window_across_a_fractional_period() {
    let clock = plan::InserterClock {
        inserter: "inserter:11".into(),
        kind: "by-product",
        modulus: 1280.0 / 9.0,
        own_clock: false,
        start: 6.0,
        end: 10.0,
    };
    let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
    world.inserters[0].control = planning::unplanned_clock(&clock).unwrap();
    let control = &mut world.inserters[0].control;
    assert!(control.is_game_clock && control.looks_ahead);
    let ControlKind::Clock {
        window_cycle_ticks,
        scale,
        starts,
        ends,
        ..
    } = &control.kind
    else {
        panic!("expected ninth-tick positions")
    };
    assert_eq!(
        (*window_cycle_ticks, *scale, starts.as_slice(), ends.as_slice()),
        (1280, 9, &[54][..], &[90][..])
    );
    assert_eq!(crate::world::next_due(control, 0), 5);
    let opens = [
        (6, 10),
        (149, 152),
        (291, 294),
        (433, 436),
        (575, 578),
        (718, 721),
        (860, 863),
        (1002, 1005),
        (1144, 1147),
    ];
    let enabled = |tick: i64| opens.iter().any(|&(lo, hi)| (lo..=hi).contains(&(tick % 1280)));
    for tick in 0..=1287 {
        assert_eq!(control.enabled_in(tick, 0), enabled(tick), "tick {tick}");
    }
    for runs_through in [false, true] {
        let mut world = world.clone();
        world.tick = 137;
        reset_clocks(&mut world, false, runs_through, &[0, 0]);
        for elapsed in 0..160 {
            let now = 137 + elapsed;
            assert_eq!(
                world.inserters[0].control.enabled_in(now, 0),
                enabled(if runs_through { now } else { elapsed }),
                "tick {now}, runs through {runs_through}"
            );
        }
    }
}

#[test]
fn configured_controls_install_the_drills_implicit_period_latency_and_order() {
    let mut value: Value = serde_json::from_str(include_str!(
        "../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.json"
    ))
    .unwrap();
    value.as_object_mut().unwrap().remove("format");
    for lane in value["belts"][0]["lanes"].as_array_mut().unwrap() {
        lane["lane_end"] = serde_json::json!({"kind":"infinite"});
    }
    value["inserters"][0]["overrides"] = serde_json::json!({"enable_control":{"mode":"ALWAYS"}});
    value["drills"]["configs"][0]["overrides"] = serde_json::json!({"enable_control":{
        "mode":"CLOCKED", "ranges":[{"start":0,"end":10000}], "latency_ticks":2, "decider_build_order":7
    }});
    let config = config::config_of_value(value).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let radius = RadiusTable::builtin();
    for cold_start in [false, true] {
        let options = RunOptions {
            cold_start: Some(cold_start),
            ..Default::default()
        };
        let input = RunInput {
            config: &config,
            options: &options,
            data: &data,
            radius: &radius,
            prepared: None,
            loss_series: false,
            members: Members::default(),
            copies: None,
        };
        let prepared = prepared(&input).unwrap();
        let period = prepared.plan.total_duration_ticks.to_decimal() as i64;
        let input = RunInput {
            prepared: Some(&prepared),
            ..input
        };
        let mut seen = false;
        let mut check = |stage: &str, world: &World| {
            if stage != "warmup_start" {
                return;
            }
            seen = true;
            assert!(matches!(world.inserters[0].control.kind, ControlKind::Always));
            let control = &world.drills[0].control;
            assert_eq!(control.decider_build_order, Some(7.0));
            assert!(control.is_game_clock && control.looks_ahead);
            let ControlKind::Clock {
                window_cycle_ticks,
                scale,
                starts,
                ends,
                ..
            } = &control.kind
            else {
                panic!("expected whole drill clock")
            };
            assert_eq!(
                (*window_cycle_ticks, *scale, starts.as_slice(), ends.as_slice()),
                (period, 1, &[0][..], &[period][..])
            );
            assert!(!control.enabled_in(world.tick, 1));
            assert!(control.enabled_in(world.tick, 2));
        };
        clock_run(&input, Some(&mut check)).unwrap();
        assert!(seen);
    }
}
