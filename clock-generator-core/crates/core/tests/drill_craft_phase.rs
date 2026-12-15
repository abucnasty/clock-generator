use engine::config::{FactorioGameData, RadiusTable, build_of, parse_config, world_of};
use engine::world::{Control, Target, World};
use serde_json::{Value, json};

const DATA: &str = include_str!("../../../../clock-generator/resources/data-filtered.json");

fn world_from(config: Value) -> World {
    let data: FactorioGameData = serde_json::from_str(DATA).unwrap();
    let build = build_of(&parse_config(&config.to_string()).unwrap(), &data).unwrap();
    world_of(&build, &data, &RadiusTable::builtin(), false)
        .unwrap()
        .0
}

// Per row: craft starts, product finishes, ore dropped, and final stock.
type CraftRow = (i64, i64, f64, f64);

fn landfill_rows(productivity: f64, margin: Option<i64>, expected: &[(i64, CraftRow)]) {
    let mut target = json!({"type": "machine", "id": 1});
    if let Some(margin) = margin {
        target["stop_margin"] = json!(margin);
    }
    let mut world = world_from(json!({
        "setpoint": {"item": {"name": "landfill", "quality": "normal"}, "items_per_second": 1, "copies": 1},
        "machines": [{"id": 1, "recipe": {"name": "landfill", "quality": "normal"}, "prototype": "assembling-machine-1",
                      "quality": "normal", "crafting_speed": 0.5, "productivity": 0}],
        "chests": [], "inserters": [], "belts": [],
        "drills": {"configs": [{
            "id": 1, "type": "big-mining-drill", "mined_item_name": {"name": "stone", "quality": "normal"},
            "speed_bonus": 5, "productivity": productivity, "target": target
        }]}
    }));
    world.tick = 3;
    world.drills[0].control = Control::always();
    let stone = world.drills[0].item;
    let mut actual = Vec::new();
    for row in 4..=expected.last().unwrap().0 {
        let machine = &world.machines[0];
        let (started, finished) = (machine.crafts_started, machine.products_finished);
        let placed = world.drills[0].results_placed;
        world.run_tick().unwrap();
        if expected.iter().any(|&(tick, _)| tick == row) {
            let machine = &world.machines[0];
            actual.push((
                row,
                (
                    machine.crafts_started - started,
                    machine.products_finished - finished,
                    world.drills[0].results_placed - placed,
                    machine.inventory.get(stone),
                ),
            ));
        }
    }
    assert_eq!(actual, expected);
}

#[test]
fn landfill_with_save_force_productivity() {
    landfill_rows(
        79_990.0,
        None,
        &[
            (5, (0, 0, 199.0, 199.0)),
            (6, (1, 0, 65.0, 214.0)),
            (64, (0, 0, 0.0, 214.0)),
            (65, (1, 1, 50.0, 214.0)),
        ],
    );
}

#[test]
fn landfill_with_new_force_productivity() {
    landfill_rows(
        9_990.0,
        Some(20),
        &[
            (7, (0, 0, 25.0, 74.0)),
            (8, (1, 0, 26.0, 50.0)),
            (66, (0, 0, 0.0, 170.0)),
            (67, (1, 1, 6.0, 126.0)),
        ],
    );
}

fn grenade_config() -> Value {
    json!({
        "setpoint": {"item": {"name": "grenade", "quality": "normal"}, "items_per_second": 1, "copies": 1},
        "machines": [{"id": 1, "recipe": {"name": "grenade", "quality": "normal"}, "prototype": "assembling-machine-1",
                      "quality": "normal", "crafting_speed": 0.5, "productivity": 0}],
        "chests": [{"id": 1, "type": "infinity-chest",
                    "item_filter": [{"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 100}]}],
        "inserters": [{"id": 1, "source": {"type": "chest", "id": 1},
                       "sink": {"type": "machine", "id": 1}, "stack_size": 5,
                       "filters": [{"name": "iron-plate", "quality": "normal"}]}],
        "belts": []
    })
}

#[test]
fn inserter_delivery_starts_craft_and_drill_refills_on_that_tick() {
    let mut config = grenade_config();
    config["drills"] = json!({"configs": [{
        "id": 1, "type": "big-mining-drill", "mined_item_name": {"name": "coal", "quality": "normal"},
        "speed_bonus": 5, "productivity": 0, "target": {"type": "machine", "id": 1}
    }]});
    let mut world = world_from(config);
    let drill = &mut world.drills[0];
    let coal = drill.item;
    let Target::Machine { inputs, .. } = &drill.target else {
        panic!("expected a drill feeding the assembler");
    };
    let stop = inputs[0].unwrap().1;
    world.machines[0].inventory.set(coal, stop);
    drill.held.add(coal, 10.0);
    drill.control = Control::always();
    for _ in 0..200 {
        let delivered = world.inserters[0].items_dropped;
        let started = world.machines[0].crafts_started;
        let placed = world.drills[0].results_placed;
        world.run_tick().unwrap();
        if world.inserters[0].items_dropped > delivered {
            assert_eq!(world.machines[0].crafts_started - started, 1, "on delivery");
            assert_eq!(
                (
                    world.drills[0].results_placed - placed,
                    world.machines[0].inventory.get(coal)
                ),
                (10.0, stop),
                "refill on tick {}",
                world.tick,
            );
            return;
        }
    }
    panic!("inserter did not deliver the iron plates");
}

fn item(world: &World, name: &str) -> usize {
    world.items.iter().position(|item| item.name == name).unwrap()
}

#[test]
fn inserter_only_receiver() {
    let mut world = world_from(grenade_config());
    let coal = item(&world, "coal");
    let plate = item(&world, "iron-plate");
    world.machines[0].inventory.set(coal, 10.0);
    trace_first_craft(&mut world, 0, plate, "inserter-only", |world| {
        world.inserters[0].items_dropped
    });
}

#[test]
fn machine_output_only_receiver() {
    let mut world = world_from(json!({
        "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 1, "copies": 1},
        "machines": [
            {"id": 1, "recipe": {"name": "iron-gear-wheel-recycling", "quality": "normal"}, "prototype": "recycler",
             "quality": "normal", "crafting_speed": 1, "productivity": 0,
             "result_target": {"type": "machine", "id": 2}},
            {"id": 2, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "prototype": "assembling-machine-1",
             "quality": "normal", "crafting_speed": 0.5, "productivity": 0}
        ],
        "chests": [], "inserters": [], "belts": []
    }));
    let plate = item(&world, "iron-plate");
    world.machines[0].inventory.set(plate, 1.0);
    world.machines[1].inventory.set(plate, 1.0);
    trace_first_craft(&mut world, 1, plate, "machine-output-only", |world| {
        1.0 - world.machines[0].inventory.get(plate)
    });
}

fn trace_first_craft(
    world: &mut World,
    receiver: usize,
    item: usize,
    name: &str,
    delivered: impl Fn(&World) -> f64,
) {
    for _ in 0..1_000 {
        let before = delivered(world);
        world.run_tick().unwrap();
        let machine = &world.machines[receiver];
        let (started, finished) = (machine.crafts_started, machine.products_finished);
        let quantity = delivered(world);
        let stock = machine.inventory.get(item);
        println!(
            "{name} {} {quantity} {started} {finished} {stock}",
            world.tick
        );
        if before == 0.0 && quantity > 0.0 {
            assert_eq!(
                started, 1,
                "craft starts on delivery of the last ingredient"
            );
        }
        if finished > 0 {
            assert_eq!((started, finished), (1, 1));
            assert!(quantity > 0.0);
            return;
        }
    }
    panic!("{name} did not finish its first craft");
}
