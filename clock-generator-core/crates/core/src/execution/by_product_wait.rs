//! Why a preparation never gets ready where a machine waits for an item that is made only as a by-product: nothing takes a
//! main product away there, so what makes the by-product is full of its main product before it has made enough.
use crate::config::Labels;
use crate::world::{ContainerKind, Drop, Item, Machine, MachineStatus, Pickup, Target, World};

/// The refusal in the form that `byProductWaitError` (clock-generator/src/crafting/plan/by-product-wait.ts) reads, of the
/// first such machine in the order of the build; none where another reason can hold the preparation up
pub(super) fn refusal(world: &World, labels: &Labels) -> Option<String> {
    world.machines.iter().enumerate().filter(|(_, m)| m.output_item.is_some() && !m.output_is_full()).find_map(|(machine, m)| {
        let fuel = m.burner.as_ref().filter(|_| m.status == MachineStatus::NoFuel).map(|burner| burner.fuel_item);
        let lacking = m.craft_needs.iter().filter(|need| m.inv(need.inventory).get(need.item) < need.required).map(|need| need.item);
        lacking.chain(fuel).find_map(|item| {
            let makers = makers_of(world, machine, item)?;
            if !makers.iter().all(|&maker| is_full_of_its_main_product(&world.machines[maker], item)) { return None; }
            let maker = *makers.first()?;
            Some(format!("by_product_wait: {}", serde_json::json!({
                "machine": labels.machines[machine], "missing": world.items[item],
                "maker": labels.machines[maker], "main": world.machines[maker].output_item.map(|main| &world.items[main]),
            })))
        })
    })
}

fn is_full_of_its_main_product(maker: &Machine, by_product: Item) -> bool {
    maker.output_is_full() && maker.output_item.is_some_and(|main| main != by_product
        && maker.output_views.iter().any(|view| view.item == main && maker.inventory.get(main) >= view.blocked_at))
}

/// Every machine that the item can come from, straight or through chests; none where it can also come from elsewhere
fn makers_of(world: &World, machine: usize, item: Item) -> Option<Vec<usize>> {
    let mut makers = Vec::new();
    let into_machine = |target: &Target| matches!(target, Target::Machine { machine: into, .. } if *into == machine);
    let into_chest = |target: &Target, chest: usize| matches!(target, Target::Container { container, .. } if *container == chest);
    // the machine, then the chests that the item reaches it through
    let mut places = vec![None];
    let mut at = 0;
    while let Some(&place) = places.get(at) {
        at += 1;
        let goes_in = |target: &Target| place.map_or_else(|| into_machine(target), |chest| into_chest(target, chest));
        if place.is_some_and(|chest| matches!(world.containers[chest].kind, ContainerKind::Constant) || world.containers[chest].current_quantity(item) > 0.0)
            || world.drills.iter().any(|drill| drill.item == item && goes_in(&drill.target)) {
            return None;
        }
        makers.extend((0..world.machines.len()).filter(|&maker| {
            let m = &world.machines[maker];
            m.target.as_ref().is_some_and(goes_in) && m.results.iter().any(|(result, _)| *result == item)
        }));
        for ins in world.inserters.iter().filter(|ins| ins.items.contains(&item)) {
            if !match (&ins.drop, place) {
                (Drop::Machine { machine: into, .. }, None) => *into == machine,
                (Drop::Container { container }, Some(chest)) => *container == chest,
                _ => false,
            } { continue; }
            match ins.pickup {
                Pickup::Machine { machine: maker, .. } => makers.push(maker),
                Pickup::Container { container, .. } => if !places.contains(&Some(container)) { places.push(Some(container)) },
                // a lane always has its item in a preparation
                Pickup::Belt { .. } => return None,
            }
        }
    }
    Some(makers)
}
