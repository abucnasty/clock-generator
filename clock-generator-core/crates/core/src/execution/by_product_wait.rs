//! A preparation that never gets ready by itself, since a machine waits for an item that is made only as a by-product:
//! nothing takes a main product away there, so what makes the by-product is full of it before it has made enough.
use super::filled_silo::StateWatch;
use crate::config::Labels;
use crate::world::{ContainerKind, Drop, Item, Machine, MachineStatus, Pickup, Target, World};

/// The refusal in the form that `byProductWaitError` (clock-generator/src/crafting/plan/by-product-wait.ts) reads, of the
/// first such machine in the order of the build; none where another reason can hold the preparation up
pub(super) fn refusal(world: &World, labels: &Labels) -> Option<String> {
    world.machines.iter().enumerate().filter(|(_, m)| m.output_item.is_some() && !m.output_is_full()).find_map(|(machine, m)| {
        let fuel = m.burner.as_ref().filter(|_| m.status == MachineStatus::NoFuel).map(|burner| burner.fuel_item);
        let lacking = m.craft_needs.iter().filter(|need| m.inv(need.inventory).get(need.item) < need.required).map(|need| need.item);
        lacking.chain(fuel).find_map(|item| {
            let makers = makers_of(world, Place::Machine(machine), item)?;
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

#[derive(Clone, Copy, PartialEq)]
enum Place { Machine(usize), Chest(usize) }

/// A place that gets an item from these machines alone, of which one or more make it as a by-product
struct Need { place: Place, item: Item, makers: Vec<usize> }

impl Need {
    /// Whether the place lacks the item, while what every maker holds of its other products keeps it from making more
    fn waits(&self, world: &World) -> bool {
        (match self.place {
            Place::Chest(chest) => !world.containers[chest].is_full(),
            Place::Machine(machine) => {
                let m = &world.machines[machine];
                !m.output_is_full() && (m.status == MachineStatus::NoFuel && m.burner.as_ref().is_some_and(|burner| burner.fuel_item == self.item)
                    || m.craft_needs.iter().any(|need| need.item == self.item && m.inv(need.inventory).get(self.item) < need.required))
            }
        }) && self.makers.iter().all(|&maker| {
            let m = &world.machines[maker];
            m.status == MachineStatus::FullOutput
                && !m.output_views.iter().any(|view| view.item == self.item && m.inventory.get(self.item) >= view.blocked_at)
        })
    }
}

/// Empties the makers of a by-product of their other products, once it is certain that the build never gets ready else
pub(super) struct ByProductWait {
    needs: Vec<Need>,
    watch: StateWatch<Vec<usize>>,
    empties: bool,
    /// Of the build as it waited, for one that does not get ready now either
    pub refusal: Option<String>,
}

impl ByProductWait {
    /// None in a build where nothing can wait like that. `buffers`: the chests that a preparation fills
    pub fn of(world: &World, buffers: &[usize]) -> Option<ByProductWait> {
        let of_machines = world.machines.iter().enumerate().filter(|(_, m)| m.output_item.is_some()).flat_map(|(machine, m)|
            m.craft_needs.iter().map(|need| need.item).chain(m.burner.as_ref().map(|burner| burner.fuel_item)).map(move |item| (Place::Machine(machine), item)));
        let of_chests = buffers.iter().flat_map(|&chest| world.inserters.iter()
            .filter(move |ins| matches!(ins.drop, Drop::Container { container } if container == chest))
            .flat_map(move |ins| ins.items.iter().map(move |&item| (Place::Chest(chest), item))));
        let needs: Vec<_> = of_machines.chain(of_chests).filter_map(|(place, item)| {
            let makers = makers_of(world, place, item)?;
            makers.iter().any(|&maker| world.machines[maker].output_item != Some(item)).then_some(Need { place, item, makers })
        }).collect();
        (!needs.is_empty()).then(|| ByProductWait { needs, watch: StateWatch::default(), empties: false, refusal: None })
    }

    /// Told after a tick that left the build not ready; whether it began to empty makers. `at_limit`: without more proof
    pub fn go_on(&mut self, world: &mut World, labels: &Labels, at_limit: bool) -> Result<bool, String> {
        let waiting: Vec<_> = (0..self.needs.len()).filter(|&at| self.needs[at].waits(world)).collect();
        let begins = !self.empties && {
            let found = (!waiting.is_empty()).then(|| waiting.clone());
            found.is_some() && at_limit || self.watch.came_back(world, found)?
        };
        if begins {
            self.refusal = refusal(world, labels);
            if waiting.iter().any(|&at| is_thrown_away(world, &self.needs[at])) {
                if let Some(refusal) = self.refusal.take() { return Err(refusal); }
            }
            self.empties = true;
        }
        for need in waiting.iter().filter(|_| self.empties).map(|&at| &self.needs[at]) {
            for &maker in &need.makers {
                world.machines[maker].empty_all_but(need.item, &mut world.sched);
            }
        }
        Ok(begins)
    }
}

/// Whether an inserter also takes the item from one of its makers into an infinity chest that no inserter takes it from: no
/// plan says how much that is, so none can say what is left for the place
fn is_thrown_away(world: &World, need: &Need) -> bool {
    let carries = || world.inserters.iter().filter(|ins| ins.items.contains(&need.item));
    carries().any(|ins| matches!((&ins.pickup, &ins.drop), (Pickup::Machine { machine, .. }, Drop::Container { container })
        if need.makers.contains(machine) && matches!(world.containers[*container].kind, ContainerKind::Constant)
            && !carries().any(|o| matches!(&o.pickup, Pickup::Container { container: from, .. } if from == container))))
}

/// Every machine that the item can come from, straight or through chests; none where it can also come from elsewhere
fn makers_of(world: &World, to: Place, item: Item) -> Option<Vec<usize>> {
    let mut makers = Vec::new();
    // the place, then the chests that the item reaches it through
    let mut places = vec![to];
    let mut at = 0;
    while let Some(&place) = places.get(at) {
        at += 1;
        let goes_in = |target: &Target| match *target {
            Target::Machine { machine, .. } => place == Place::Machine(machine),
            Target::Container { container, .. } => place == Place::Chest(container),
            _ => false,
        };
        if matches!(place, Place::Chest(chest) if matches!(world.containers[chest].kind, ContainerKind::Constant))
            || world.drills.iter().any(|drill| drill.item == item && goes_in(&drill.target)) {
            return None;
        }
        makers.extend((0..world.machines.len()).filter(|&maker| {
            let m = &world.machines[maker];
            m.target.as_ref().is_some_and(goes_in) && m.results.iter().any(|(result, _)| *result == item)
        }));
        for ins in world.inserters.iter().filter(|ins| ins.items.contains(&item)) {
            if !match ins.drop {
                Drop::Machine { machine, .. } => place == Place::Machine(machine),
                Drop::Container { container } => place == Place::Chest(container),
                _ => false,
            } { continue; }
            match ins.pickup {
                Pickup::Machine { machine: maker, .. } => makers.push(maker),
                Pickup::Container { container, .. } => if !places.contains(&Place::Chest(container)) { places.push(Place::Chest(container)) },
                // a lane always has its item in a preparation
                Pickup::Belt { .. } => return None,
            }
        }
    }
    (!makers.is_empty()).then_some(makers)
}
