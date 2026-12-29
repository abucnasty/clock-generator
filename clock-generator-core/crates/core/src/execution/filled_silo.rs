//! The proof that a preparation never gets ready, since what fills a rocket silo keeps out the item that a machine waits
//! for: a starved machine, and a state of the whole build that comes back.
use crate::config::Labels;
use crate::keys::{self, StateKey};
use crate::world::{ContainerKind, ControlKind, Drop, Item, MachineStatus, Pickup, Target, World};
use std::mem::take;

/// A machine that lacks one item, which it gets only from a rocket silo that has no room for it
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Starved {
    machine: usize,
    silo: usize,
    item: Item,
}

/// The first starved machine in the order of the build
fn starved(world: &World) -> Option<Starved> {
    (0..world.machines.len()).find_map(|machine| {
        let m = &world.machines[machine];
        if m.output_item.is_none() || m.output_is_full() || m.status != MachineStatus::ItemIngredientShortage {
            return None;
        }
        let mut lacking = m.craft_needs.iter().filter(|need| m.inv(need.inventory).get(need.item) < need.required);
        let (Some(need), None) = (lacking.next(), lacking.next()) else { return None };
        let silo = only_silo_of(world, machine, need.item)?;
        let hub = &world.containers[silo];
        // whether it waits comes before the room: only an item that something puts in is sure to have a weight
        let kept_out = !hub.is_empty() && hub.inventory.get(need.item) == 0.0
            && waits_to_go_in(world, silo, need.item) && hub.is_full_for(need.item)
            // else a silo of its own would not take it either
            && matches!(&hub.kind, ContainerKind::Weight(empty) if empty.weights[need.item].is_some_and(|weight| weight <= empty.lift));
        kept_out.then_some(Starved { machine, silo, item: need.item })
    })
}

/// The rocket silo that every inserter with the item for the machine takes from; none where it can come another way
fn only_silo_of(world: &World, machine: usize, item: Item) -> Option<usize> {
    let mut targets = world.machines.iter().filter_map(|m| m.target.as_ref()).chain(world.drills.iter().map(|d| &d.target));
    if targets.any(|target| matches!(target, Target::Machine { machine: into, .. } if *into == machine)) {
        return None;
    }
    let mut sources = world.inserters.iter()
        .filter(|ins| matches!(ins.drop, Drop::Machine { machine: into, .. } if into == machine) && ins.items.contains(&item))
        .map(|ins| if let Pickup::Container { container, .. } = ins.pickup { Some(container) } else { None });
    let silo = sources.next()??;
    (matches!(world.containers[silo].kind, ContainerKind::Weight(_)) && sources.all(|source| source == Some(silo))).then_some(silo)
}

/// An empty hand fetches nothing for a full silo, so the item also waits in the place that the inserter takes it from
fn waits_to_go_in(world: &World, silo: usize, item: Item) -> bool {
    world.drills.iter().any(|d| matches!(d.target, Target::Container { container, .. } if container == silo) && d.held.get(item) > 0.0)
        || world.inserters.iter().filter(|ins| matches!(ins.drop, Drop::Container { container } if container == silo)).any(|ins| {
            ins.held.is_some_and(|(held, _)| held == item) || ins.items.contains(&item) && match ins.pickup {
                Pickup::Container { container, .. } => world.containers[container].current_quantity(item) > 0.0,
                Pickup::Machine { machine, .. } => world.machines[machine].inventory.get(item) > 0.0,
                Pickup::Belt { .. } => true,
            }
        })
}

/// The state of a build with its latches, every number to the bit: `key_into` rounds the progress of a craft and of a
/// bonus, and what it rounds away could add up. The bonus bars stand apart from the key.
type Exact = (StateKey, Vec<f64>);

struct Earlier<F> {
    found: F,
    state: Exact,
    ticks: u64,
    distance: u64,
}

/// Compares the build with one earlier state of it, replaced at growing distances, while the same is found in it
pub(super) struct StateWatch<F> {
    earlier: Option<Earlier<F>>,
    now: Exact,
}

impl<F> Default for StateWatch<F> {
    fn default() -> Self {
        StateWatch { earlier: None, now: Exact::default() }
    }
}

/// Watches a starved machine, with what was taken out of its silo
pub(super) type SiloWatch = StateWatch<(Starved, f64)>;

impl SiloWatch {
    /// Told after a tick: the starved machine once the state has come back with nothing taken out of its silo since
    pub fn stuck(&mut self, world: &mut World) -> Result<Option<Starved>, String> {
        let found = starved(world).map(|found| (found, world.inserters.iter()
            .filter(|ins| matches!(ins.pickup, Pickup::Container { container, .. } if container == found.silo))
            .map(|ins| ins.items_picked_up).sum()));
        Ok(if self.came_back(world, found)? { found.map(|(found, _)| found) } else { None })
    }
}

impl<F: PartialEq> StateWatch<F> {
    /// Told after a tick: whether the state has come back with the same found in the build
    pub fn came_back(&mut self, world: &mut World, found: Option<F>) -> Result<bool, String> {
        // no key holds the phase of a clock. A preparation has none, but for a diagnostic one with the drills on theirs
        let found = found.filter(|_| world.drills.iter().all(|d| matches!(d.control.kind, ControlKind::Always)));
        let Some(found) = found else {
            self.earlier = None;
            return Ok(false);
        };
        // a hand that waits counts its ticks for ever, and no rule reads the counts: the comparison leaves them out
        let waits: Vec<_> = world.inserters.iter_mut().map(|ins| (take(&mut ins.pickup_ticks), take(&mut ins.drop_ticks))).collect();
        keys::certificate_key_into(world, &mut self.now.0, &mut self.now.1)?;
        for (ins, wait) in world.inserters.iter_mut().zip(waits) {
            (ins.pickup_ticks, ins.drop_ticks) = wait;
        }
        let mut distance = 1;
        if let Some(earlier) = &mut self.earlier {
            if earlier.found == found && earlier.state == self.now {
                return Ok(true);
            }
            earlier.ticks += 1;
            if earlier.ticks < earlier.distance {
                return Ok(false);
            }
            distance = earlier.distance * 2;
        }
        self.earlier = Some(Earlier { found, state: take(&mut self.now), ticks: 0, distance });
        Ok(false)
    }
}

/// The refusal in the form that `filledSiloError` (clock-generator/src/crafting/plan/filled-silo.ts) reads: the entities by
/// the numbers of the configuration (a preparation has no later copies), and what is in the silo, the most weight first
pub(super) fn refusal(world: &World, labels: &Labels, found: Starved) -> String {
    let hub = &world.containers[found.silo];
    let ContainerKind::Weight(silo) = &hub.kind else { unreachable!("a starved machine waits for a rocket silo") };
    let weight = |&(item, count): &(Item, f64)| count * silo.weights[item].expect("cargo with a weight");
    let mut held: Vec<_> = hub.inventory.records.iter().copied().filter(|&(_, count)| count > 0.0).collect();
    held.sort_by(|a, b| weight(b).total_cmp(&weight(a)));
    let items: Vec<_> = held.iter().map(|&(item, _)| &world.items[item]).collect();
    format!("silo_filled: {}", serde_json::json!({
        "silo": labels.containers[found.silo].0, "items": items,
        "machine": labels.machines[found.machine], "missing": world.items[found.item],
    }))
}

#[cfg(test)]
#[path = "filled_silo_tests.rs"]
mod tests;
