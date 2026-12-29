use super::{from_machine_to_machine, input_inserter_ranges, ControlKind, Factory, Fraction, Node, Plan, PlanBuild, Tree, World};
use crate::config::{build_for_run, config_of_value, world_of, Labels, RadiusTable};
use crate::plan::{plan_of, targets_of};
use crate::world::InserterPhase;
use serde_json::json;

fn direct_feed() -> (World, Labels, PlanBuild, Plan) {
    let config = config_of_value(json!({
        "setpoint": {"item": {"name": "transport-belt", "quality": "normal"}, "items_per_second": 1, "copies": 1},
        "belts": [],
        "machines": [
            {"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "crafting_speed": 1, "productivity": 0},
            {"id": 2, "recipe": {"name": "transport-belt", "quality": "normal"}, "crafting_speed": 1, "productivity": 0}
        ],
        "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
        "inserters": [
            {"id": 1, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 1,
                "source": {"type": "machine", "id": 1}, "sink": {"type": "machine", "id": 2}},
            {"id": 2, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 1,
                "source": {"type": "machine", "id": 2}, "sink": {"type": "chest", "id": 1}}
        ]
    })).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let build = build_for_run(&config, &data).unwrap();
    let (world, labels) = world_of(&build, &data, &RadiusTable::builtin(), false).unwrap();
    let b = build.plan_build();
    let (target, overrides) = targets_of(&config.setpoint, None).unwrap();
    let plan = plan_of(&b, &target, &overrides, &[1, 1], true, &mut || unreachable!()).unwrap();
    (world, labels, b, plan)
}

fn fractional_plan(plan: &mut Plan, cycle: Fraction, distribution: &[f64]) {
    plan.total_duration_ticks = cycle;
    plan.exact = Some((1.0, 1.0));
    plan.cycle_multiplier = Some(distribution.len() as f64);
    plan.swing_distribution = vec![("inserter:1".into(), distribution.to_vec())];
}

fn check_single_swings(numerator: i64, denominator: i64, expected_scale: Option<i64>) {
    let (mut world, labels, b, mut plan) = direct_feed();
    let distribution = [1.0, 0.0, 1.0];
    let cycle = Fraction::of(numerator as f64, denominator as f64).unwrap();
    fractional_plan(&mut plan, cycle, &distribution);

    let mut tree = Tree(Vec::new());
    let f = Factory { own_cycles: Vec::new(), world: &world, labels: &labels, b: &b, plan: &plan, cycle: cycle.to_decimal(), fractional: true, fill_late: false, belt_inputs_on_latch: false };
    let inserter = f.inserter("inserter:1").unwrap();
    let (source_index, source) = f.machine(&inserter.source).unwrap();
    let (sink_index, sink) = f.machine(&inserter.sink).unwrap();
    let arm_index = labels.inserters.iter().position(|(id, _)| *id == inserter.key).unwrap();
    assert_eq!(super::animation_total(inserter).unwrap(), 8.0);
    let root = from_machine_to_machine(&f, inserter, (source_index, source), (sink_index, sink), &mut tree).unwrap();
    let control = tree.control(root);
    assert!(!control.is_game_clock);
    let ControlKind::Planned(nodes) = &control.kind else { panic!("expected a composite planning control") };
    match expected_scale {
        Some(expected) => assert!(nodes.iter().any(|node| matches!(node, Node::Clock { scale, .. } if *scale == expected))),
        None => assert!(nodes.iter().any(|node| matches!(node, Node::FloatClock(_)))),
    }
    let arm = &mut world.inserters[arm_index];
    let item = world.machines[source_index].output_item.unwrap();
    assert_eq!(arm.items, [item]);
    assert_eq!(arm.hand_size_of[item], 1.0);
    arm.control = control;
    arm.phase = InserterPhase::Disabled;
    arm.status = InserterPhase::Disabled;
    arm.enabled = false;
    world.controls_changed();

    let mut moved = Vec::new();
    // Each period shifts the next period by 3 * numerator / denominator ticks.
    // The denominator is coprime to 3 * numerator, so denominator periods cover every tick phase.
    for sub_cycle in 0..3 * denominator {
        // Keep enough source stock and sink room for a second swing if allowed.
        world.machines[source_index].inventory.set(item, 20.0);
        world.machines[sink_index].inventory.set(item, 0.0);
        let before_pickup = world.inserters[arm_index].items_picked_up;
        let before_drop = world.inserters[arm_index].items_dropped;
        let last_tick = ((sub_cycle + 1) * numerator - 1) / denominator;
        while world.tick < last_tick {
            world.run_tick().unwrap();
        }
        let arm = &world.inserters[arm_index];
        moved.push((arm.items_picked_up - before_pickup, arm.items_dropped - before_drop));
    }
    assert_eq!(world.inserters[arm_index].items_picked_up, (2 * denominator) as f64, "total pickups");
    for (sub_cycle, ((picked, dropped), swings)) in moved.into_iter().zip(distribution.into_iter().cycle()).enumerate() {
        assert_eq!(picked, swings, "pickups in sub-cycle {sub_cycle}");
        assert_eq!(dropped, swings, "drops in sub-cycle {sub_cycle}");
    }
}

#[test]
fn single_swing_input_uses_each_active_whole_tick_sub_cycle() {
    check_single_swings(44, 1, Some(1));
}

#[test]
fn single_swing_input_uses_each_active_subtick_sub_cycle() {
    check_single_swings(89, 2, Some(2));
}

#[test]
fn single_swing_input_uses_each_active_float_clock_sub_cycle() {
    check_single_swings(44 * 1009 + 1, 1009, None);
}

fn input_ranges(cycle: f64, distribution: &[f64]) -> Vec<(f64, f64)> {
    let (world, labels, b, mut plan) = direct_feed();
    fractional_plan(&mut plan, Fraction::parse(cycle).unwrap(), distribution);
    let f = Factory { own_cycles: Vec::new(), world: &world, labels: &labels, b: &b, plan: &plan, cycle, fractional: true, fill_late: false, belt_inputs_on_latch: false };
    input_inserter_ranges(&f, f.inserter("inserter:1").unwrap()).unwrap()
}

#[test]
fn multiple_swing_input_ranges_keep_their_original_bounds() {
    assert_eq!(input_ranges(44.5, &[2.0, 0.0, 3.0]), vec![(26.5, 35.5), (106.5, 124.5)]);
}

#[test]
fn single_swing_input_at_zero_fits_tight_sub_cycles() {
    assert_eq!(input_ranges(2.0, &[1.0, 0.0]), vec![(0.0, 2.0)]);
    assert_eq!(input_ranges(10.5, &[1.0, 0.0]), vec![(0.0, 2.0)]);
}

#[test]
fn consecutive_single_swing_input_ranges_stay_disjoint() {
    for cycle in [2.5, 10.5, 44.5] {
        let ranges = input_ranges(cycle, &[1.0, 1.0, 1.0]);
        assert_eq!(ranges.len(), 3);
        assert!(ranges.windows(2).all(|pair| pair[0].1 < pair[1].0), "{ranges:?}");
    }
}
