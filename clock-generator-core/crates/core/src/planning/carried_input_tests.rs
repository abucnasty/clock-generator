//! What a planning run's inserter waits for, asked of its control as a run asks it, with the stock of the machines set
use super::{controls_of, kind};
use crate::config::{build_for_run, config_of_value, world_of, Labels, RadiusTable};
use crate::plan::{plan_of, targets_of, unplanned_inserter_clocks};
use crate::world::{Control, ControlKind, Machine, Node, World};
use serde_json::{json, Value};

fn normal(name: &str) -> Value {
    json!({"name": name, "quality": "normal"})
}

fn machine(id: u32, recipe: &str, prototype: &str, crafting_speed: f64, productivity: f64) -> Value {
    json!({"id": id, "recipe": normal(recipe), "prototype": prototype, "crafting_speed": crafting_speed, "productivity": productivity})
}

/// An inserter with this hand, between ends written "chest:1"
fn arm(id: u32, source: &str, sink: &str, hand: u32, filters: &[&str]) -> Value {
    let end = |key: &str| json!({"type": kind(key), "id": key.split(':').nth(1).unwrap().parse::<u32>().unwrap()});
    let mut arm = json!({"id": id, "prototype": "stack-inserter", "quality": "legendary", "stack_size": hand, "source": end(source), "sink": end(sink)});
    if source.starts_with("belt") {
        arm["source"]["near_lane"] = json!(1);
    }
    if !filters.is_empty() {
        arm["filters"] = filters.iter().map(|name| normal(name)).collect();
    }
    arm
}

struct Planned {
    world: World,
    labels: Labels,
    controls: Vec<Control>,
    cycle: i64,
}

/// The planning run of a build: chest 1 stocks `stock`, chest 9 removes all, belt 1 has iron ore and coal
fn planned(item: &str, swings: u32, stock: &[&str], machines: &[Value], inserters: &[Value]) -> Planned {
    let filters: Vec<Value> = stock.iter().map(|name| json!({"item_name": normal(name), "request_count": 100})).collect();
    let lane = |name: &str| json!({"ingredient": normal(name), "stack_size": 2, "lane_end": {"kind": "dead_end"}});
    let config = config_of_value(json!({
        "setpoint": {"item": normal(item), "items_per_second": 0.5, "copies": 1}, "machines": machines, "inserters": inserters,
        "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [lane("iron-ore"), lane("coal")]}],
        "chests": [{"id": 1, "type": "infinity-chest", "item_filter": filters},
            {"id": 9, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}]
    }))
    .unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let build = build_for_run(&config, &data).unwrap();
    let (world, labels) = world_of(&build, &data, &RadiusTable::builtin(), false).unwrap();
    let b = build.plan_build();
    let (target, overrides) = targets_of(&config.setpoint, Some(&json!({"terminal_swing_count": swings}))).unwrap();
    let plan = plan_of(&b, &target, &overrides, &vec![1; machines.len()], false, &mut || unreachable!()).unwrap();
    let cycle = plan.total_duration_ticks.to_decimal();
    let unplanned = unplanned_inserter_clocks(&b, cycle, None, &[]).unwrap();
    let controls = controls_of(&world, &labels, &b, &plan, &unplanned, 0, Default::default(), &Default::default()).unwrap().inserters;
    Planned { world, labels, controls, cycle: cycle as i64 }
}

impl Planned {
    fn item(&self, name: &str) -> usize {
        self.world.items.iter().position(|item| item.name == name).unwrap()
    }

    fn control(&self, inserter: u32) -> Control {
        self.controls[self.labels.inserters.iter().position(|(key, _)| *key == format!("inserter:{inserter}")).unwrap()].clone()
    }

    /// Whether the inserter works in some tick of a window cycle, first asked with the machines' stock set like this
    fn works(&mut self, inserter: u32, stock: impl Fn(&mut [Machine])) -> bool {
        stock(&mut self.world.machines);
        let mut control = self.control(inserter);
        (0..self.cycle).any(|tick| control.ask(&self.world.machines, &self.world.containers, tick, 0.0))
    }

    /// The first and last tick of the enable window in the inserter's control
    fn window(&self, inserter: u32) -> (i64, i64) {
        let ControlKind::Planned(nodes) = self.control(inserter).kind else { panic!("a planned control") };
        nodes.iter().find_map(|node| match node {
            Node::Clock { starts, ends, .. } => Some((starts[0], ends[0])),
            _ => None,
        })
        .expect("an enable window")
    }
}

/// Whether the window of an input inserter whose hand is over the machine's limit lasts just its swings, 8 ticks each: it
/// does where those take longer than the machine works on what it holds, and else lasts to the end of the window cycle
fn lasts_its_swings(swings: u32, item: &str, ingredient: &str, crafting_speed: f64, productivity: f64) -> bool {
    let build = planned(item, swings, &[ingredient], &[machine(1, item, "assembling-machine-3", crafting_speed, productivity)],
        &[arm(1, "chest:1", "machine:1", 16, &[]), arm(2, "machine:1", "chest:9", 16, &[])]);
    build.window(1).1 < build.cycle
}

#[test]
fn the_time_a_machine_works_on_what_it_holds_counts_the_part_that_productivity_ignores() {
    // 9 crafts of a barrel take 86.4 ticks, and productivity adds none
    for productivity in [0.0, 100.0] {
        let barrels = |swings| lasts_its_swings(swings, "water-barrel", "barrel", 1.25, productivity);
        assert_eq!([barrels(10), barrels(11)], [false, true], "productivity {productivity}");
    }
}

#[test]
fn the_time_a_machine_works_on_what_it_holds_is_as_before_with_no_part_that_productivity_ignores() {
    // 4 gears take 120 ticks, or 60 at twice the products, for half the plates
    let gears = |swings, productivity| lasts_its_swings(swings, "iron-gear-wheel", "iron-plate", 1.0, productivity);
    assert_eq!([gears(7, 0.0), gears(8, 0.0)], [false, true]);
    assert_eq!([gears(7, 100.0), gears(8, 100.0)], [false, true]);
}

#[test]
fn an_inserter_with_ore_and_coal_from_one_belt_works_when_either_runs_low() {
    let mut furnace = machine(1, "iron-plate", "steel-furnace", 2.0, 0.0);
    furnace["fuel"] = normal("coal");
    let mut build = planned("iron-plate", 1, &[], &[furnace], &[arm(1, "belt:1", "machine:1", 2, &[]), arm(2, "machine:1", "chest:9", 2, &[])]);
    let (ore, coal) = (build.item("iron-ore"), build.item("coal"));
    let mut works = |ore_held: f64, coal_held: f64| {
        build.works(1, |machines| {
            machines[0].inventory.set(ore, ore_held);
            machines[0].fuel_inventory.set(coal, coal_held);
        })
    };
    assert!(works(50.0, 0.0), "an empty fuel slot and full ore");
    assert!(works(0.0, 50.0), "no ore and a full fuel slot");
    assert!(!works(50.0, 50.0), "both full");
    assert!(!works(50.0, 1.0), "a coal lasts more than two crafts, the start threshold of the fuel slot");
}

#[test]
fn an_inserter_between_machines_waits_on_the_by_products_it_carries() {
    let mut build = planned("speed-module", 1, &["bulk-inserter"],
        &[machine(1, "bulk-inserter-recycling", "recycler", 0.05, 0.0), machine(2, "speed-module", "assembling-machine-3", 2.0, 0.0)],
        &[arm(1, "chest:1", "machine:1", 2, &[]), arm(2, "machine:1", "machine:2", 4, &["electronic-circuit", "advanced-circuit"]),
            arm(3, "machine:1", "chest:9", 2, &["iron-gear-wheel", "fast-inserter"]), arm(4, "machine:2", "chest:9", 2, &[])]);
    let [gear, green, red] = ["iron-gear-wheel", "electronic-circuit", "advanced-circuit"].map(|name| build.item(name));
    let mut works = |made: usize, green_held: f64| {
        build.works(2, |machines| {
            [gear, green, red].iter().for_each(|&item| machines[0].inventory.set(item, if item == made { 8.0 } else { 0.0 }));
            machines[1].inventory.set(green, green_held);
        })
    };
    assert!(!works(gear, 0.0), "only the main product, which it does not carry");
    assert!(works(green, 0.0), "only the one by-product");
    assert!(works(red, 0.0), "only the other by-product");
    assert!(!works(green, 50.0), "only what the second machine is full of");
    assert!(works(red, 50.0), "the by-product that the second machine still needs");
}

#[test]
fn an_inserter_between_machines_that_carries_the_main_product_waits_on_it() {
    let mut build = planned("electronic-circuit", 1, &["electronic-circuit"],
        &[machine(1, "electronic-circuit-recycling", "recycler", 2.0, 0.0), machine(2, "electronic-circuit", "assembling-machine-3", 2.0, 0.0)],
        &[arm(1, "chest:1", "machine:1", 2, &[]), arm(2, "machine:1", "machine:2", 2, &[]), arm(3, "machine:2", "chest:9", 2, &[])]);
    let (cable, plate) = (build.item("copper-cable"), build.item("iron-plate"));
    let mut works = |cables: f64, plates: f64| {
        build.works(2, |machines| {
            machines[0].inventory.set(cable, cables);
            machines[0].inventory.set(plate, plates);
        })
    };
    assert!(!works(0.0, 16.0));
    assert!(works(16.0, 0.0));
}

#[test]
fn an_inserter_from_a_chest_counts_an_ingredient_that_the_machine_also_makes_apart_from_its_products() {
    let stock = ["bioflux", "nutrients", "iron-bacteria"];
    let mut inserters: Vec<Value> = (1..4).map(|id| arm(id, "chest:1", "machine:1", 16, &stock[id as usize - 1..id as usize])).collect();
    inserters.push(arm(4, "machine:1", "chest:9", 16, &[]));
    let mut build = planned("iron-bacteria", 1, &stock, &[machine(1, "iron-bacteria-cultivation", "biochamber", 10.0, 50.0)], &inserters);
    let bacteria = build.item("iron-bacteria");
    let mut works = |ingredient: f64, product: f64| {
        build.works(3, |machines| {
            machines[0].self_inventory.set(bacteria, ingredient);
            machines[0].inventory.set(bacteria, product);
        })
    };
    assert!(works(0.0, 50.0), "none for the next craft, many made");
    assert!(!works(50.0, 0.0), "many for the next craft, none made");
}

#[test]
fn an_inserter_between_machines_waits_on_the_fuel_and_on_the_by_product_it_carries() {
    // carbon is the main product of the crusher and the fuel of the furnace, sulfur a by-product and the ingredient
    let mut furnace = machine(2, "explosives", "steel-furnace", 2.0, 0.0);
    furnace["fuel"] = normal("carbon");
    let mut build = planned("explosives", 1, &["carbonic-asteroid-chunk", "coal"], &[machine(1, "advanced-carbonic-asteroid-crushing", "crusher", 2.0, 0.0), furnace],
        &[arm(1, "chest:1", "machine:1", 2, &[]), arm(2, "machine:1", "machine:2", 2, &["carbon", "sulfur"]),
            arm(3, "chest:1", "machine:2", 2, &["coal"]), arm(4, "machine:2", "chest:9", 2, &[]), arm(5, "machine:1", "chest:9", 2, &["carbon"])]);
    let [carbon, sulfur] = ["carbon", "sulfur"].map(|name| build.item(name));
    let mut works = |carbon_held: f64, sulfur_held: f64| {
        build.works(2, |machines| {
            machines[0].inventory.set(carbon, 50.0);
            machines[0].inventory.set(sulfur, 50.0);
            machines[1].fuel_inventory.set(carbon, carbon_held);
            machines[1].inventory.set(sulfur, sulfur_held);
        })
    };
    assert_eq!([works(0.0, 50.0), works(50.0, 0.0), works(50.0, 50.0)], [true, true, false]);
}
