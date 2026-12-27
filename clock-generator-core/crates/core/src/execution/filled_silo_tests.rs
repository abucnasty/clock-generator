use super::*;
use crate::config::{self, RadiusTable};
use crate::execution::prepare::{prepare, prepare_controls, prepare_ticks};
use crate::world::CraftNeed;
use serde_json::{Value, json};

fn item(name: &str) -> Value {
    json!({"name": name, "quality": "normal"})
}

/// Iron ore by a drill, and the second cargo by a drill or from a chest, into silo 1, which machine 1 and 2 take them from
fn world_of(second: &str, by_drill: bool, recipe: &str) -> (World, Labels) {
    world_with(second, by_drill, recipe, |_| {})
}

/// The same with a change of its configuration
fn world_with(second: &str, by_drill: bool, recipe: &str, change: impl Fn(&mut Value)) -> (World, Labels) {
    let at = |kind: &str, id: u32| json!({"type": kind, "id": id});
    let arm = |source: Value, sink: Value| json!({"source": source, "sink": sink, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16});
    let machine = |id: u32, recipe: &str, kind: &str| json!({"id": id, "recipe": item(recipe), "crafting_speed": 86.18, "productivity": 50, "prototype": kind});
    let belt = |id: u32, made: &str| json!({"id": id, "type": "turbo-transport-belt", "lanes": [{"ingredient": item(made), "stack_size": 4}, {"ingredient": null, "stack_size": 4}]});
    let drill = |id: u32, ore: &str| json!({"id": id, "type": "big-mining-drill", "mined_item_name": item(ore), "speed_bonus": 17.5, "productivity": 80000, "target": at("chest", 1)});
    let mut build = json!({
        "setpoint": {"item": item("iron-plate"), "items_per_second": 40, "copies": 1},
        "machines": [machine(1, "iron-plate", "electric-furnace"), machine(2, recipe, if by_drill { "electric-furnace" } else { "assembling-machine-3" })],
        "belts": [belt(1, "iron-plate"), belt(2, recipe)],
        "chests": [{"id": 1, "type": "rocket-silo"}],
        "drills": {"configs": [drill(1, "iron-ore")]},
        "inserters": [arm(at("chest", 1), at("machine", 1)), arm(at("chest", 1), at("machine", 2)), arm(at("machine", 1), at("belt", 1)), arm(at("machine", 2), at("belt", 2))],
    });
    if by_drill {
        build["drills"]["configs"].as_array_mut().unwrap().push(drill(2, second));
    } else {
        build["chests"].as_array_mut().unwrap().push(json!({"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": item(second), "request_count": 200}]}));
        build["inserters"].as_array_mut().unwrap().push(arm(at("chest", 2), at("chest", 1)));
    }
    change(&mut build);
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let build = config::build_of(&config::config_of_value(build).unwrap(), &data).unwrap();
    config::world_of_in(&build, &data, &RadiusTable::builtin(), false, config::TakerOrder::of(None).unwrap(), &[]).unwrap()
}

#[test]
fn a_preparation_that_one_item_stops_ends_long_before_the_limit() {
    for (second, by_drill, recipe, filler, machine, missing) in [
        ("copper-ore", true, "copper-plate", "copper-ore", 1, "iron-ore"),
        ("copper-plate", false, "copper-cable", "iron-ore", 2, "copper-plate"),
    ] {
        let (mut world, labels) = world_of(second, by_drill, recipe);
        let form = json!({"silo": "chest:1", "items": [item(filler)], "machine": format!("machine:{machine}"), "missing": item(missing)});
        assert_eq!(prepare(&mut world, &labels).unwrap_err(), format!("silo_filled: {form}"));
        assert!(world.tick < 1000, "{} ticks", world.tick);
    }
}

#[test]
fn a_machine_is_starved_only_where_every_condition_holds() {
    let (mut world, _) = world_of("copper-plate", false, "copper-cable");
    prepare_controls(&mut world).unwrap();
    for _ in 0..400 {
        crate::step(&mut world).unwrap();
    }
    let index = |name: &str| world.items.iter().position(|i| i.name == name).unwrap();
    let (ore, plate) = (index("iron-ore"), index("copper-plate"));
    let found = Some(Starved { machine: 1, silo: 0, item: plate });
    assert_eq!(starved(&world), found);
    let filler = world.inserters.iter().position(|i| matches!(i.drop, Drop::Container { container: 0 })).unwrap();
    // its hand holds plates here: without them the plates still wait in the chest
    assert!(world.inserters[filler].held.take().is_some());
    assert_eq!(starved(&world), found);
    let after = |change: &dyn Fn(&mut World)| {
        let mut changed = world.clone();
        change(&mut changed);
        starved(&changed)
    };
    let taker = world.inserters.iter().position(|i| matches!(i.drop, Drop::Machine { machine: 1, .. })).unwrap();

    // 1: an item as output, not full, and a shortage of items
    assert_eq!(after(&|w| w.machines[1].output_item = None), None);
    assert_eq!(after(&|w| w.machines[1].status = MachineStatus::FullOutput), None);
    assert_eq!(after(&|w| w.machines[1].status = MachineStatus::NoFuel), None);
    // 2: exactly one item lacks
    let ore_too = CraftNeed { item: ore, ..world.machines[1].craft_needs[0].clone() };
    assert_eq!(after(&|w| w.machines[1].craft_needs.push(ore_too.clone())), None);
    assert_eq!(after(&|w| w.machines[1].inventory.set(plate, 100.0)), None);
    // 3: the item comes from this silo alone
    let another = |source: usize, carries: usize| after(&|w| {
        let mut other = w.inserters[taker].clone();
        other.items = vec![carries];
        if let Pickup::Container { container, .. } = &mut other.pickup { *container = source; }
        w.inserters.push(other);
    });
    assert_eq!(another(1, plate), None);
    assert_eq!((another(0, plate), another(1, ore)), (found, found));
    assert_eq!(after(&|w| { w.inserters.remove(taker); }), None);
    let into_machine = || Target::Machine { machine: 1, inputs: vec![None] };
    assert_eq!(after(&|w| w.machines[0].target = Some(into_machine())), None);
    assert_eq!(after(&|w| w.drills[0].target = into_machine()), None);
    // 4: a rocket silo with something in it, none of it the missing item, and no room
    assert_eq!(after(&|w| w.containers[0].kind = ContainerKind::Single { item: ore, capacity: 500.0 }), None);
    assert_eq!(after(&|w| w.containers[0].take(ore, 500.0).unwrap()), None);
    assert_eq!(after(&|w| { w.containers[0].take(ore, 100.0).unwrap(); w.containers[0].insert(plate, 1.0).unwrap(); }), None);
    assert_eq!(after(&|w| w.containers[0].take(ore, 100.0).unwrap()), None);
    let weighs = |weight: f64| after(&|w| if let ContainerKind::Weight(silo) = &mut w.containers[0].kind { silo.weights[plate] = Some(weight * silo.lift); });
    // an item that is too heavy for an empty silo is not kept out by what is in it
    assert_eq!((weighs(1.0), weighs(1.5)), (found, None));
    // 5: the item waits in the place that an inserter takes it from, in a hand or in a drill
    let empty = |w: &mut World| w.containers[1].inventory.records.clear();
    assert_eq!(after(&empty), None);
    assert_eq!(after(&|w| w.inserters[filler].items = vec![ore]), None);
    assert_eq!(after(&|w| { empty(w); w.inserters[filler].held = Some((plate, 1.0)); }), found);
    assert_eq!(after(&|w| { empty(w); w.inserters[filler].held = Some((ore, 1.0)); }), None);
    assert_eq!(after(&|w| { empty(w); w.drills[0].held.set(plate, 1.0); }), found);
}

#[test]
fn a_silo_names_its_items_by_weight() {
    let (mut world, labels) = world_of("copper-plate", false, "copper-cable");
    let index = |name: &str| world.items.iter().position(|i| i.name == name).unwrap();
    let (ore, plate) = (index("iron-ore"), index("copper-plate"));
    // an ore weighs twice as much as a plate
    let named = |world: &mut World, ores: f64, plates: f64| {
        world.containers[0].insert(ore, ores).unwrap();
        world.containers[0].insert(plate, plates).unwrap();
        let text = refusal(world, &labels, Starved { machine: 1, silo: 0, item: plate });
        serde_json::from_str::<Value>(text.strip_prefix("silo_filled: ").unwrap()).unwrap()["items"].clone()
    };
    assert_eq!(named(&mut world.clone(), 20.0, 30.0), json!([item("iron-ore"), item("copper-plate")]));
    assert_eq!(named(&mut world, 20.0, 50.0), json!([item("copper-plate"), item("iron-ore")]));
}

/// One more cable machine, 3, at silo 1
fn cables_too(build: &mut Value, crafting_speed: f64) {
    let mut third = build["machines"][1].clone();
    third["id"] = json!(3);
    third["crafting_speed"] = json!(crafting_speed);
    build["machines"].as_array_mut().unwrap().push(third);
    let arms = build["inserters"].as_array_mut().unwrap();
    let (mut takes, mut gives) = (arms[1].clone(), arms[3].clone());
    takes["sink"]["id"] = json!(3);
    gives["source"]["id"] = json!(3);
    arms.extend([takes, gives]);
}

#[test]
fn the_numbers_are_those_of_the_configuration() {
    // a build of one copy may have numbers as large as those that the simulator gives to later copies
    let (mut world, labels) = world_with("copper-plate", false, "copper-cable", |build| {
        build["chests"][0]["id"] = json!(100_001);
        build["machines"][1]["id"] = json!(100_002);
        build["drills"]["configs"][0]["target"]["id"] = json!(100_001);
        for arm in build["inserters"].as_array_mut().unwrap() {
            for end in ["source", "sink"] {
                if arm[end] == json!({"type": "chest", "id": 1}) { arm[end]["id"] = json!(100_001); }
                if arm[end] == json!({"type": "machine", "id": 2}) { arm[end]["id"] = json!(100_002); }
            }
        }
    });
    let text = prepare(&mut world, &labels).unwrap_err();
    let named: Value = serde_json::from_str(text.strip_prefix("silo_filled: ").unwrap()).unwrap();
    assert_eq!((&named["silo"], &named["machine"]), (&json!("chest:100001"), &json!("machine:100002")));
}

#[test]
fn of_two_starved_machines_the_first_is_named() {
    let (mut world, labels) = world_with("copper-plate", false, "copper-cable", |build| cables_too(build, 86.18));
    let text = prepare(&mut world, &labels).unwrap_err();
    let named: Value = serde_json::from_str(text.strip_prefix("silo_filled: ").unwrap()).unwrap();
    assert_eq!((&named["machine"], &named["missing"]), (&json!("machine:2"), &item("copper-plate")));
    // the other one is starved too
    assert_eq!(starved(&world).unwrap().machine, 1);
    world.machines[1].output_item = None;
    assert_eq!(starved(&world).unwrap().machine, 2);
}

#[test]
fn a_slow_build_that_waits_for_room_in_the_silo_gets_ready() {
    // two furnaces take ore, so that a hand of plates finds room now and then, and a slow machine makes cable of them
    let (mut world, labels) = world_with("copper-plate", false, "iron-plate", |build| {
        cables_too(build, 0.1);
        build["machines"][2]["recipe"] = item("copper-cable");
        build["belts"].as_array_mut().unwrap().push(json!({"id": 3, "type": "turbo-transport-belt", "lanes": [{"ingredient": item("copper-cable"), "stack_size": 4}, {"ingredient": null, "stack_size": 4}]}));
        build["inserters"][6]["sink"]["id"] = json!(3);
    });
    prepare_controls(&mut world).unwrap();
    let (mut kept, mut times, mut before) = (0, 0, false);
    let ticks = prepare_ticks(&mut world, &labels, |world| {
        let now = starved(world).is_some();
        (kept, times, before) = (kept + i32::from(now), times + i32::from(now && !before), now);
    });
    // states were compared, more than once in a row, and none came back
    assert!(kept > times && times > 0, "{kept} ticks, {times} times");
    assert!(ticks.unwrap() > 1000);
}
