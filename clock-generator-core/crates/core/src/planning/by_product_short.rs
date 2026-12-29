//! The refusal of a build in which a machine needs more of a by-product than its maker makes: the maker stops when it is full
//! of its main product, and the plan takes too little of that away.
use super::{per_craft, unused_machines::reach, Fraction, MachineItems, PlanBuild, PlanMachine, Transfer};
use crate::ItemRef;

/// In the form that `byProductWaitError` (clock-generator/src/crafting/plan/by-product-wait.ts) reads, with items a second; none
/// where an inserter that the plan does not hold takes the main product away, or where the by-product can come from elsewhere
pub(super) fn refusal(b: &PlanBuild, made: &MachineItems, transfers: &[Transfer], cycle_ticks: &Fraction) -> Option<String> {
    let made_of = |m: &PlanMachine| made.iter().find(|(key, _)| *key == m.key).map_or(0.0, |(_, items)| items.to_decimal());
    let per_craft_of = |m: &PlanMachine, at: usize| per_craft(&m.outputs[at], m.productivity).map_or(0.0, |amount| amount.to_decimal());
    let a_second = 60.0 / cycle_ticks.to_decimal();
    b.machines.iter().filter(|m| m.target.is_none() && m.outputs[0].stack.is_some() && made_of(m) > 0.0).find_map(|maker| {
        let mut taken = 0.0;
        for a in b.inserters.iter().filter(|a| a.source == maker.key && a.carries(maker.main())) {
            let Some(planned) = transfers.iter().find(|t| t.entity == a.key) else {
                // a chest that nothing empties stays full
                if b.finite_chests.contains(&a.sink) && !b.inserters.iter().any(|o| o.source == a.sink && o.carries(maker.main())) { continue; }
                return None;
            };
            taken += planned.items.iter().filter(|(item, _)| item == maker.main()).map(|(_, hands)| hands.to_decimal() * a.hand_for(maker.main())).sum::<f64>();
        }
        let crafts = taken / per_craft_of(maker, 0);
        (1..maker.outputs.len()).find_map(|at| {
            let item = &maker.outputs[at].item;
            // what the machines take of it that get it from this one alone, with their fuel as they burn it
            let mut needed = 0.0;
            let mut machines = Vec::new();
            for user in b.machines.iter().filter(|user| only_from(b, user, item, maker)) {
                let fuel = user.fuel.as_ref().filter(|fuel| fuel.item == *item).map_or(0.0, |fuel| fuel.per_craft);
                let used = made_of(user) / per_craft_of(user, 0) * (fuel + user.ingredients.iter().filter(|(i, _)| i == item).map(|(_, amount)| amount).sum::<f64>());
                if used > 0.0 {
                    needed += used;
                    machines.push(&user.key);
                }
            }
            let makes = crafts * per_craft_of(maker, at);
            (needed > makes * (1.0 + 1e-9)).then(|| format!("by_product_short: {}", serde_json::json!({
                "machines": machines, "item": item, "needed": needed * a_second, "maker": maker.key, "makes": makes * a_second,
                "main": maker.main(), "taken": taken * a_second,
            })))
        })
    })
}

/// Whether every inserter that brings the item takes it from `maker`, straight or out of chests that nothing else fills with it. A
/// belt can have it from outside
fn only_from(b: &PlanBuild, user: &PlanMachine, item: &ItemRef, maker: &PlanMachine) -> bool {
    let mut places = vec![user.key.as_str()];
    let mut at = 0;
    while let Some(&place) = places.get(at) {
        at += 1;
        if place != user.key && (!b.finite_chests.iter().any(|chest| chest == place))
            || b.drills.iter().any(|d| d.target == place && d.item == *item)
            || b.machines.iter().any(|m| m.target.as_deref() == Some(place) && m.outputs.iter().any(|o| o.item == *item)) {
            return false;
        }
        for a in b.inserters.iter().filter(|a| a.sink == place && a.carries(item) && a.source != maker.key) {
            if b.is_machine(&a.source) { return false; }
            if !places.contains(&a.source.as_str()) { places.push(&a.source); }
        }
    }
    b.inserters.iter().any(|a| a.source == maker.key && a.carries(item) && reach(b, &a.sink, Some(a), item).machines.contains(&user.key))
}
