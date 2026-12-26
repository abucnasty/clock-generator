use super::*;

/// A legendary stack inserter that brings an electronic circuit machine cable and plates from one infinity chest, which
/// shows a single plate at each look, and another that takes the circuits. Returns the first one's index, cable and plate
fn circuits_from_one_chest() -> (World, usize, Item, Item) {
    let ref_of = |item: &str| serde_json::json!({"name": item, "quality": "normal"});
    let arm = |id: u32, source: (&str, u32), sink: (&str, u32)| serde_json::json!({
        "id": id, "source": {"type": source.0, "id": source.1}, "sink": {"type": sink.0, "id": sink.1},
        "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16,
    });
    let mut world = fixture_world(serde_json::json!({
        "setpoint": {"item": ref_of("electronic-circuit"), "items_per_second": 1, "copies": 1},
        "machines": [{"id": 1, "recipe": ref_of("electronic-circuit"), "prototype": "assembling-machine-3", "crafting_speed": 10, "productivity": 0}],
        "belts": [],
        "chests": [
            {"id": 1, "type": "infinity-chest", "item_filter": [
                {"item_name": ref_of("copper-cable"), "request_count": 100}, {"item_name": ref_of("iron-plate"), "request_count": 1}]},
            {"id": 2, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true},
        ],
        "inserters": [arm(1, ("chest", 1), ("machine", 1)), arm(2, ("machine", 1), ("chest", 2))],
    }));
    for arm in &mut world.inserters {
        crate::run::use_control(arm, Control::always(), false);
    }
    let arm = world.inserters.iter().position(|a| matches!(a.pickup, Pickup::Container { .. })).unwrap();
    let [cable, plate] = ["copper-cable", "iron-plate"].map(|name| world.items.iter().position(|i| i.name == name).unwrap());
    (world, arm, cable, plate)
}

/// What the hand's inventory counts, each item apart, where `held` names one item for all of it
fn counted(hand: &Inserter) -> Vec<(Item, f64)> {
    hand.items.iter().map(|&item| (item, hand.inventory.get(item))).filter(|held| held.1 > 0.0).collect()
}

#[test]
fn a_part_hand_at_an_infinity_chest_takes_only_more_of_its_item() {
    let (mut world, arm, cable, plate) = circuits_from_one_chest();
    // each hand as what is in it after each of its pickups
    let (mut hands, mut before): (Vec<Vec<(Item, f64)>>, _) = (vec![], None);
    for _ in 0..600 {
        let picked = world.inserters[arm].items_picked_up;
        world.run_tick().unwrap();
        let hand = &world.inserters[arm];
        if hand.items_picked_up > picked {
            assert_eq!(counted(hand), [hand.held.unwrap()], "tick {}", world.tick);
            if before.is_none() {
                hands.push(vec![]);
            }
            hands.last_mut().unwrap().extend(hand.held);
        }
        before = hand.held;
    }
    let plates: Vec<_> = (1..=16).map(|count| (plate, f64::from(count))).collect();
    assert!(hands.iter().filter(|hand| **hand == plates).count() >= 2, "{hands:?}");
    assert!(hands.iter().filter(|hand| **hand == [(cable, 16.0)]).count() >= 2, "{hands:?}");
}

#[test]
fn a_part_hand_that_finds_no_more_of_its_item_waits_with_it_at_an_infinity_chest_as_at_a_car() {
    for car in [false, true] {
        let (mut world, arm, cable, plate) = circuits_from_one_chest();
        let container = &mut world.containers[0];
        if car {
            *container = slot_chest(vec![(None, 0.0)]);
            if let ContainerKind::Slots { stack_sizes, .. } = &mut container.kind {
                *stack_sizes = vec![200; world.items.len()];
            }
            container.insert(cable, 100.0).unwrap();
        } else {
            container.inventory.records.retain(|&(item, _)| item != plate);
        }
        let hand = &mut world.inserters[arm];
        if let Pickup::Container { container, mixed, .. } = &mut hand.pickup {
            (*container, *mixed) = (0, car);
        }
        hand.held = Some((plate, 10.0));
        hand.inventory.set(plate, 10.0);
        (hand.phase, hand.status) = (InserterPhase::Pickup, InserterPhase::Pickup);
        for tick in 1..=50 {
            world.run_tick().unwrap();
            let hand = &world.inserters[arm];
            assert_eq!((counted(hand), hand.phase), (vec![(plate, 10.0)], InserterPhase::Pickup), "car: {car}, tick {tick}");
        }
    }
}
