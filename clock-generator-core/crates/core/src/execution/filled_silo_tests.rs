use super::*;
use crate::config::{self, RadiusTable};
use crate::execution::prepare::{prepare, prepare_controls};
use crate::world::CraftNeed;
use serde_json::{Value, json};

fn item(name: &str) -> Value {
    json!({"name": name, "quality": "normal"})
}

/// Iron ore by a drill, and the second cargo by a drill or from a chest, into silo 1, which machine 1 and 2 take them from
fn world_of(second: &str, by_drill: bool, recipe: &str) -> (World, Labels) {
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
        let (mut world, mut labels) = world_of(second, by_drill, recipe);
        // the numbers of a later copy are those of the configuration
        labels.containers[0].0 = "chest:300001".into();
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
