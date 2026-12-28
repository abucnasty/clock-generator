//! The fuel and ammunition slots that a car or a tank has beside its trunk. A vehicle gets them where an item that is
//! brought to it fits one, so that every other build stays as it is without them.

use super::{Chest, Drill, Inserter};
use crate::contracts::config::Config;
use crate::game_data::FactorioGameData;
use crate::ItemRef;
use serde_json::Value;

/// Gives each car and tank its fuel slots, then its ammunition slots, each with the items it takes of those that the
/// inserters into the vehicle carry (and at a car the drills). What a source offers and the vehicle refuses does not
/// count: a slot would wait for it for ever
pub(super) fn give(config: &Config, data: &FactorioGameData, chests: &mut [(u64, Chest)], inserters: &[Inserter], drills: &[Drill]) {
    for (number, chest) in chests {
        let Some(slots) = chest.slots.as_mut().filter(|slots| slots.silo.is_none()) else { continue };
        let Some(kind) = config.chests.iter().flatten().find(|c| c.id == *number).map(|c| c.kind.as_str()) else { continue };
        let Some(vehicle) = data.entry("container", kind) else { continue };
        // recorded at a car alone
        slots.drills_fill_own = kind == "car";
        let into = |sink: &(String, u64)| sink.0 == "chest" && sink.1 == *number;
        let mined = drills.iter().filter(|d| slots.drills_fill_own && into(&d.target)).map(|d| &d.item);
        let mut brought: Vec<&ItemRef> = Vec::new();
        for item in inserters.iter().filter(|a| into(&a.sink)).flat_map(|a| &a.items).chain(mined) {
            if !brought.contains(&item) {
                brought.push(item);
            }
        }
        let own = slots_of(data, vehicle, &brought);
        if own.iter().any(|takes| !takes.is_empty()) {
            slots.own = own;
        }
    }
}

fn slots_of(data: &FactorioGameData, vehicle: &Value, brought: &[&ItemRef]) -> Vec<Vec<ItemRef>> {
    let lists = |categories: &Value, category: &Value| categories.as_array().is_some_and(|all| all.contains(category));
    let takes = |fits: &dyn Fn(&Value) -> bool| -> Vec<ItemRef> {
        brought.iter().filter(|item| data.entry("item_prototype", &item.name).is_some_and(fits)).map(|&item| item.clone()).collect()
    };
    let fuel = takes(&|item| item["fuel_categories"].as_array().is_some_and(|own| own.iter().any(|c| lists(&vehicle["burner_fuel_categories"], c))));
    let mut own = vec![fuel; vehicle["fuel_slots"].as_u64().unwrap_or(0) as usize];
    own.extend(vehicle["ammo_slots"].as_array().into_iter().flatten().map(|gun| takes(&|item| lists(gun, &item["ammo_category"]))));
    own
}
