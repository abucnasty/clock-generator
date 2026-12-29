use super::{controls_of, ControlKind, Fraction, Node};
use crate::config::{build_for_run, config_of_value, world_of, RadiusTable};
use crate::plan::{plan_of, targets_of};
use serde_json::json;

/// The width of the input's window into a machine that one inserter fills by `swings` swings of 8 ticks a window cycle of
/// 10,000 ticks, and whether the simulated machine takes the ingredient with each of the `held` amounts of its product
fn input_window_and_takes(recipe: &str, prototype: &str, speed: f64, (ingredient, product): (&str, &str), swings: f64, held: [f64; 2]) -> (i64, [bool; 2]) {
    let normal = |name: &str| json!({"name": name, "quality": "normal"});
    let config = config_of_value(json!({
        "setpoint": {"item": normal(product), "items_per_second": 1, "copies": 1}, "belts": [],
        "machines": [{"id": 1, "recipe": normal(recipe), "prototype": prototype, "crafting_speed": speed, "productivity": 0}],
        "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": normal(ingredient), "request_count": 100}]},
            {"id": 2, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
        "inserters": [
            {"id": 1, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 8,
                "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1}},
            {"id": 2, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 1,
                "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 2}}
        ]
    }))
    .unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let build = build_for_run(&config, &data).unwrap();
    let (mut world, labels) = world_of(&build, &data, &RadiusTable::builtin(), false).unwrap();
    let b = build.plan_build();
    let (target, overrides) = targets_of(&config.setpoint, None).unwrap();
    let mut plan = plan_of(&b, &target, &overrides, &[1, 1], true, &mut || unreachable!()).unwrap();
    plan.total_duration_ticks = Fraction::whole(10_000);
    plan.cycle_multiplier = None;
    plan.transfers.iter_mut().find(|t| t.entity == "inserter:1").unwrap().total = Fraction::parse(swings).unwrap();
    let controls = controls_of(&world, &labels, &b, &plan, &[], 0, Default::default(), &Default::default()).unwrap();
    let input = labels.inserters.iter().position(|(id, _)| id == "inserter:1").unwrap();
    let ControlKind::Planned(nodes) = &controls.inserters[input].kind else { panic!("a planned control") };
    let width = nodes.iter().find_map(|node| match node {
        Node::Clock { starts, ends, .. } => Some(ends[0] - starts[0]),
        _ => None,
    });
    let item = |name: &str| world.items.iter().position(|i| i.name == name).unwrap();
    let (ingredient, product) = (item(ingredient), item(product));
    let machine = &mut world.machines[0];
    let slot = machine.slot_of(ingredient);
    (width.expect("an input window"), held.map(|amount| {
        machine.inventory.set(product, amount);
        !machine.blocked_at(slot)
    }))
}

/// 3 crafts of 2 cables, 40 ticks each: the machine takes plates for 120 ticks
#[test]
fn an_input_of_a_recipe_of_two_items_a_craft_is_clocked_from_swings_longer_than_its_insertion_time() {
    let cable = |swings| input_window_and_takes("copper-cable", "assembling-machine-3", 0.75, ("copper-plate", "copper-cable"), swings, [5.0, 6.0]);
    let (open, takes) = cable(15.0);
    assert!(open > 9_000, "swings of 120 ticks have the rest of the window cycle, got a window of {open} ticks");
    assert_eq!(takes, [true, false]);
    assert_eq!(cable(16.0).0, 128, "swings of 128 ticks have a window of their own");
}

/// 5 circuits a craft of 75 ticks: the recycler stops at 196 of a stack of 200, after 2940 ticks
#[test]
fn a_recycler_has_the_insertion_time_of_the_amount_at_which_the_simulated_machine_stops() {
    let recycler = |swings| input_window_and_takes("processing-unit-recycling", "recycler", 0.5, ("processing-unit", "electronic-circuit"), swings, [195.0, 196.0]);
    let (open, takes) = recycler(367.0);
    assert!(open > 9_000, "swings of 2936 ticks have the rest of the window cycle, got a window of {open} ticks");
    assert_eq!(takes, [true, false]);
    assert_eq!(recycler(368.0).0, 2944, "swings of 2944 ticks have a window of their own");
}
