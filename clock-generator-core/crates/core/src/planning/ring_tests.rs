//! What the plan gives inserters that pass an item around a ring of chests and belts
use super::{plan_of, targets_of};
use crate::config::{build_for_run, config_of_value};
use serde_json::{json, Value};

/// The plan's hands a cycle of 32 gears, 4 hands of plates. Machine 1 makes gears from the plates; chest 1 and chest 11
/// stock them, chests 2 to 5 are steel chests, chest 9 takes the gears, belt 1 has plates. `arms`: (id, from, to).
fn hands(arms: &[(u32, &str, &str)]) -> Vec<(u32, f64)> {
    planned(gears(arms), 2).unwrap().into_iter().filter(|(id, _)| *id != 90).collect()
}

fn gears(arms: &[(u32, &str, &str)]) -> Value {
    let normal = |name: &str| json!({"name": name, "quality": "normal"});
    let end = |key: &str| {
        let (kind, id) = key.split_once(':').unwrap();
        json!({"type": kind, "id": id.parse::<u32>().unwrap()})
    };
    let arm = |&(id, from, to): &(u32, &str, &str)| {
        let mut arm = json!({"id": id, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16, "source": end(from), "sink": end(to)});
        if from.starts_with("belt") {
            arm["source"]["pickup_length"] = json!(1);
        }
        arm
    };
    let stock = |id: u32| json!({"id": id, "type": "infinity-chest", "item_filter": [{"item_name": normal("iron-plate"), "request_count": 100}]});
    let steel = |id: u32| json!({"id": id, "type": "buffer-chest", "storage_size": 48, "item_filter": normal("iron-plate")});
    json!({
        "setpoint": {"item": normal("iron-gear-wheel"), "items_per_second": 2, "copies": 1},
        "machines": [{"id": 1, "recipe": normal("iron-gear-wheel"), "prototype": "assembling-machine-3", "crafting_speed": 5, "productivity": 0}],
        "inserters": arms.iter().chain(&[(90, "machine:1", "chest:9")]).map(arm).collect::<Vec<_>>(),
        "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [{"ingredient": normal("iron-plate"), "stack_size": 4}, {"ingredient": null, "stack_size": 4}]}],
        "chests": [stock(1), stock(11), steel(2), steel(3), steel(4), steel(5), {"id": 9, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
    })
}

/// Every inserter's hands a cycle of `swings` output swings, by its number
fn planned(config: Value, swings: u32) -> Result<Vec<(u32, f64)>, String> {
    let config = config_of_value(config).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let build = build_for_run(&config, &data).unwrap();
    let (target, overrides) = targets_of(&config.setpoint, Some(&json!({"terminal_swing_count": swings}))).unwrap();
    let crafts = vec![1; config.machines.len()];
    let plan = plan_of(&build.plan_build(), &target, &overrides, &crafts, false, &mut || unreachable!())?;
    let mut hands: Vec<_> = plan.transfers.iter().map(|t| (t.entity.trim_start_matches("inserter:").parse().unwrap(), t.total.to_decimal())).collect();
    hands.sort_by_key(|(id, _)| *id);
    Ok(hands)
}

#[test]
fn the_inserter_that_brings_plates_back_around_a_ring_has_no_share() {
    // chest 2 and chest 3 give each other the plates that chest 1 stocks: the same 4 hands on every step
    assert_eq!(hands(&[(1, "chest:1", "chest:2"), (2, "chest:2", "chest:3"), (3, "chest:3", "chest:2"), (4, "chest:3", "machine:1")]),
        [(1, 4.0), (2, 4.0), (4, 4.0)]);
    // three chests, then four
    assert_eq!(hands(&[(1, "chest:1", "chest:2"), (2, "chest:2", "chest:3"), (3, "chest:3", "chest:4"), (5, "chest:4", "chest:2"), (4, "chest:4", "machine:1")]),
        [(1, 4.0), (2, 4.0), (3, 4.0), (4, 4.0)]);
    assert_eq!(hands(&[(1, "chest:1", "chest:2"), (2, "chest:2", "chest:3"), (3, "chest:3", "chest:4"), (5, "chest:4", "chest:5"), (6, "chest:5", "chest:2"),
        (4, "chest:5", "machine:1")]), [(1, 4.0), (2, 4.0), (3, 4.0), (4, 4.0), (5, 4.0)]);
}

#[test]
fn what_enters_a_ring_is_what_leaves_it() {
    // two stocks into chest 2 share the 4 hands
    assert_eq!(hands(&[(1, "chest:1", "chest:2"), (11, "chest:11", "chest:2"), (2, "chest:2", "chest:3"), (3, "chest:3", "chest:2"), (4, "chest:3", "machine:1")]),
        [(1, 2.0), (2, 4.0), (4, 4.0), (11, 2.0)]);
    // the machine takes from both chests: chest 3 passes on half
    assert_eq!(hands(&[(1, "chest:1", "chest:2"), (2, "chest:2", "chest:3"), (3, "chest:3", "chest:2"), (4, "chest:3", "machine:1"), (5, "chest:2", "machine:1")]),
        [(1, 4.0), (2, 2.0), (4, 2.0), (5, 2.0)]);
    // a stock into each chest: 1 hand from chest 2 to chest 3 and 1 back, both of new plates
    assert_eq!(hands(&[(1, "chest:1", "chest:2"), (11, "chest:11", "chest:3"), (2, "chest:2", "chest:3"), (3, "chest:3", "chest:2"), (4, "chest:3", "machine:1"),
        (5, "chest:2", "machine:1")]), [(1, 2.0), (2, 1.0), (3, 1.0), (4, 2.0), (5, 2.0), (11, 2.0)]);
}

#[test]
fn a_ring_that_no_inserter_fills_from_elsewhere_is_planned_once_around() {
    // nothing fills either chest from elsewhere: chest 3 gets its plates from chest 2
    assert_eq!(hands(&[(2, "chest:2", "chest:3"), (3, "chest:3", "chest:2"), (4, "chest:3", "machine:1")]), [(2, 4.0), (4, 4.0)]);
    // chest 1 stocks plates of its own
    assert_eq!(hands(&[(2, "chest:1", "chest:3"), (3, "chest:3", "chest:1"), (4, "chest:3", "machine:1")]), [(2, 4.0), (4, 4.0)]);
}

#[test]
fn a_ring_keeps_the_rules_for_an_inserter_that_carries_nothing_and_for_a_chest_that_nothing_fills() {
    // inserter 5 keeps its even share, though chest 11 gives nothing. Inserter 3 makes a ring of chests 2 and 3
    let idle = [(1, "chest:1", "chest:2"), (2, "chest:2", "chest:3"), (4, "chest:3", "machine:1"), (5, "chest:11", "chest:2")];
    for ring in [&[][..], &[(3, "chest:3", "chest:2")]] {
        let mut config = gears(&[&idle[..], ring].concat());
        config["chests"][1]["item_filter"][0]["request_count"] = json!(0);
        assert_eq!(planned(config, 2).unwrap(), [(1, 2.0), (2, 4.0), (4, 4.0), (90, 2.0)]);
    }
    // chest 3 counts as supplied. Inserters 3 and 4 make a ring of chests 3 and 4 that nothing else fills
    let unfilled = [(1, "chest:1", "chest:2"), (2, "chest:3", "chest:2"), (5, "chest:2", "machine:1")];
    assert_eq!(hands(&unfilled), [(1, 2.0), (2, 2.0), (5, 4.0)]);
    assert_eq!(hands(&[&unfilled[..], &[(3, "chest:4", "chest:3"), (4, "chest:3", "chest:4")]].concat()), [(1, 2.0), (2, 2.0), (3, 2.0), (5, 4.0)]);
}

#[test]
fn a_ring_gets_the_plates_of_a_stock_chest_in_it() {
    // inserter 3 brings plates back into chest 1, which stocks them
    let from_stock = [(1, "chest:1", "belt:1"), (2, "belt:1", "chest:2"), (4, "chest:2", "machine:1")];
    assert_eq!(hands(&[&from_stock[..], &[(3, "chest:2", "chest:1")]].concat()), [(1, 4.0), (2, 4.0), (4, 4.0)]);
    // by way of chest 3 too, which gets no plates then
    assert_eq!(hands(&[&from_stock[..], &[(3, "chest:2", "chest:3"), (5, "chest:3", "chest:1")]].concat()), [(1, 4.0), (2, 4.0), (4, 4.0)]);
}

#[test]
fn an_inserter_that_brings_plates_back_onto_a_belt_is_refused() {
    let ring = [(1, "belt:1", "chest:2"), (2, "chest:2", "belt:1")];
    for machine_from in ["belt:1", "chest:2"] {
        let refused = planned(gears(&[ring[0], ring[1], (4, machine_from, "machine:1")]), 2).unwrap_err();
        assert_eq!(refused, "Inserter 2 passes iron-plate around a ring, and the clock generator cannot clock it there. Remove an inserter of that ring or let one drop into another place.");
    }
}

#[test]
fn a_build_with_a_ring_of_three_chests_off_the_main_way_is_planned() {
    let config = serde_json::from_str(include_str!("../../tests/fixtures/ring-of-three-chests.json")).unwrap();
    let hands = planned(config, 2).unwrap();
    let of = |id| hands.iter().find(|(k, _)| *k == id).map(|(_, hands)| *hands);
    // inserter 26 takes 2 hands of plates out of the ring at chest 12, which inserter 24 fills
    assert_eq!((of(26), of(24)), (Some(2.0), Some(2.0)));
    // half of them come into the ring at chest 11 from recycler 7, half from chest 10
    assert_eq!((of(21), of(23)), (Some(1.0), Some(1.0)));
    // chest 10 gets its half from recycler 7 and chest 5; inserter 25 only brings back what chest 10 gave
    assert_eq!((of(22), of(25)), (Some(0.5), None));
}

/// `gears` with inserter 5 from chest 11 onto belt 2, which a splitter joins to belt 1 before inserter 1
fn joined(arms: &[(u32, &str, &str)]) -> Value {
    let mut config = gears(&[arms, &[(5, "chest:11", "belt:2")]].concat());
    let mut belt = config["belts"][0].clone();
    belt["id"] = json!(2);
    config["belts"].as_array_mut().unwrap().push(belt);
    let inserter = config["inserters"].as_array_mut().unwrap().iter_mut().find(|a| a["id"] == 1).unwrap();
    inserter["source"]["splitter_feeds"] = json!([{"inserter": 5, "belt": 2, "lane": 1, "item": {"name": "iron-plate", "quality": "normal"}}]);
    config
}

#[test]
fn a_pickup_behind_a_splitter_brings_new_plates_into_the_ring_whatever_the_order_of_the_inserters() {
    // inserters 1 and 6 take from belt 1, and only inserter 1 gets the plates of belt 2 too
    let (first, second) = ((1, "belt:1", "chest:2"), (6, "belt:1", "chest:2"));
    let ring = [(2, "chest:2", "chest:3"), (3, "chest:3", "belt:1"), (7, "belt:1", "machine:1")];
    for pickups in [[first, second], [second, first]] {
        assert_eq!(planned(joined(&[&pickups[..], &ring, &[(4, "chest:3", "machine:1"), (8, "chest:1", "chest:3")]].concat()), 2).unwrap(),
            [(1, 2.0), (2, 2.0), (3, 2.0), (4, 2.0), (5, 2.0), (7, 2.0), (8, 2.0), (90, 2.0)]);
        // the plates of belt 2 are the only new ones, and the machine takes from belt 1 alone
        assert_eq!(planned(joined(&[&pickups[..], &ring].concat()), 2).unwrap(), [(1, 4.0), (2, 4.0), (3, 4.0), (5, 4.0), (7, 4.0), (90, 2.0)]);
    }
}

#[test]
fn an_inserter_that_only_passes_plates_around_a_ring_through_a_splitter_is_refused() {
    // inserter 5 puts plates of chest 2 onto belt 2, and they come back to chest 2 by way of inserter 1
    for (arms, inserter) in [(&[(1, "belt:1", "chest:2"), (4, "chest:2", "machine:1")][..], 5),
        (&[(1, "belt:1", "chest:2"), (3, "chest:2", "belt:1"), (7, "belt:1", "machine:1")][..], 3)] {
        let mut config = joined(arms);
        let feeder = config["inserters"].as_array_mut().unwrap().iter_mut().find(|a| a["id"] == 5).unwrap();
        feeder["source"]["id"] = json!(2);
        let refused = planned(config, 2).unwrap_err();
        assert!(refused.starts_with(&format!("Inserter {inserter} passes iron-plate around a ring, and the clock generator cannot clock it there. ")), "{refused}");
    }
}

#[test]
fn a_feeder_through_a_splitter_that_brings_no_plates_is_not_followed() {
    // chest 11 has nothing, then another item
    for stock in [json!([{"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 0}]),
        json!([{"item_name": {"name": "copper-plate", "quality": "normal"}, "request_count": 100}])] {
        let mut config = joined(&[(1, "belt:1", "chest:2"), (2, "chest:2", "chest:3"), (3, "chest:3", "chest:2"), (4, "chest:3", "machine:1")]);
        config["chests"][1]["item_filter"] = stock;
        let refused = planned(config, 2).unwrap_err();
        assert!(refused.starts_with("Inserter 5 puts "), "{refused}");
    }
}
