//! Producer feed limits over the run's own repeat. Physical pool capacity is judged in balance.rs.

use std::collections::HashMap;

use super::{Boundary, Direction, Issue, Machine, Pool, balance::add_volumes, pacing::CastingPort};
use crate::fraction::{Exact, Fraction};
use crate::world::World;

#[derive(Clone, Copy, Debug)]
pub(crate) enum EventKind {
    Pickup { delivered: bool },
    Delivery,
    DirectDelivery,
    Start,
    OrdinaryPayout,
    BonusPayout,
}

#[derive(Clone, Debug)]
struct Event {
    tick: u32,
    machine: usize,
    kind: EventKind,
}

#[derive(Clone, Debug)]
enum Flow {
    Consumer { draw: Exact, free: Option<FreeCaster> },
    Producer { ordinary: Exact, bonus: Exact, limit: Exact },
}

#[derive(Clone, Debug)]
struct FreeCaster {
    ticks_per_craft: f64,
    waited_for_fluid: bool,
    starts: u32,
}

impl FreeCaster {
    fn phase_fixed(&self, period: u32) -> bool {
        let period = f64::from(period);
        let busy_ticks = f64::from(self.starts) * self.ticks_per_craft;
        // The full-rate caster can pick up a tick of rounding and recover it later in the
        // repeat. Keep its phase allowance when the craft count uses the whole period.
        self.waited_for_fluid && period - busy_ticks > period * 1e-9
    }
}

#[derive(Clone, Debug)]
struct Participant {
    pool: usize,
    live_pickup: bool,
    flow: Flow,
}

#[derive(Clone, Debug)]
struct Stock {
    boundary_per_tick: Exact,
    allowance: Exact,
    downstream_capacity: Exact,
    elapsed: u32,
    change: Exact,
    lowest_change: Exact,
    feed_excess: Option<Exact>,
}

impl Stock {
    fn new(downstream_capacity: Exact) -> Self {
        let zero = Exact::from(0_u32);
        Self {
            boundary_per_tick: zero.clone(),
            allowance: zero.clone(),
            downstream_capacity,
            elapsed: 0,
            change: zero.clone(),
            lowest_change: zero,
            feed_excess: None,
        }
    }

    fn advance_to(&mut self, elapsed: u32) {
        if self.elapsed != elapsed {
            self.change += &self.boundary_per_tick * Exact::from(elapsed - self.elapsed);
            self.elapsed = elapsed;
            self.note_lowest();
        }
    }

    fn note_lowest(&mut self) {
        if self.change < self.lowest_change {
            self.lowest_change = self.change.clone();
        }
    }

    fn note_feed(&mut self, limit: &Exact) {
        let excess = &self.change - limit;
        if self.feed_excess.as_ref().is_none_or(|previous| previous < &excess) {
            self.feed_excess = Some(excess);
        }
    }

    fn feeds_fit(&self) -> bool {
        // Negating the lowest change gives the smallest opening stock. Add the allowance for
        // consumers whose phase can still vary, then subtract downstream capacity.
        self.feed_excess.as_ref().is_none_or(|excess| {
            excess + &self.allowance < &self.lowest_change + &self.downstream_capacity
        })
    }
}

#[derive(Clone, Debug, Default)]
struct Hand {
    pickup: Option<usize>,
    delivered_from_opening: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct Timeline {
    tick: u32,
    current_machine: Option<usize>,
    machines: Vec<Option<Participant>>,
    pools: Vec<Stock>,
    events: Vec<Event>,
    hands: Vec<Hand>,
}

fn exact(amount: Fraction) -> Result<Exact, Issue> {
    amount.nonnegative_exact().ok_or(Issue::Precision)
}

impl Timeline {
    pub(crate) fn new(
        pools: &[Pool],
        machines: &[Machine],
        boundaries: &[Boundary],
        world: &World,
        labels: &[String],
        live: bool,
    ) -> Result<Self, Issue> {
        let pool_index = |id: &str| pools.iter().position(|pool| pool.id == id).ok_or(Issue::InvalidPort);
        let mut stocks = pools.iter().map(|pool| downstream_capacity(pool, machines).map(Stock::new))
            .collect::<Result<Vec<_>, _>>()?;
        let mut by_index = vec![None; labels.len()];
        for machine in machines {
            let index = labels.iter().position(|label| label == &machine.id).ok_or(Issue::InvalidPort)?;
            let (pool, flow) = if let Some(input) = machine.inputs.first() {
                let pool = pool_index(&input.pool)?;
                let draw = exact(input.amount)?;
                stocks[pool].allowance += &draw;
                let free = matches!(
                    world.casting.as_ref().and_then(|casting| casting.ports[index]),
                    Some(CastingPort::Consumer { free: true, .. })
                ).then(|| {
                    let caster = &world.machines[index];
                    FreeCaster {
                        ticks_per_craft: caster.recipe_seconds * 60.0 / caster.crafting_speed,
                        waited_for_fluid: false,
                        starts: 0,
                    }
                });
                (pool, Flow::Consumer { draw, free })
            } else {
                let output = machine.outputs.first().ok_or(Issue::InvalidPort)?;
                let actual = &world.machines[index];
                let multiplier = crate::build::overload_multiplier(actual.crafting_speed, actual.recipe_seconds);
                let ordinary = exact(output.ordinary)?;
                let limit = &ordinary * Exact::from(multiplier as u32);
                let bonus = exact(output.bonus)?;
                (pool_index(&output.pool)?, Flow::Producer { ordinary, bonus, limit })
            };
            let live_pickup = live && machine.outputs.iter().any(|output|
                machines.iter().flat_map(|m| &m.inputs).any(|input| input.pool == output.pool));
            by_index[index] = Some(Participant { pool, live_pickup, flow });
        }
        for boundary in boundaries {
            let rate = exact(boundary.units_per_tick.ok_or(Issue::UnresolvedBoundary)?)?;
            let stock = &mut stocks[pool_index(&boundary.pool)?];
            match boundary.direction {
                Direction::Input => stock.boundary_per_tick += rate,
                Direction::Output => stock.boundary_per_tick -= rate,
            }
        }
        Ok(Self {
            tick: 0, current_machine: None, machines: by_index, pools: stocks, events: Vec::new(), hands: vec![Hand::default(); world.inserters.len()],
        })
    }

    pub(crate) fn begin_tick(&mut self) {
        self.tick += 1;
    }

    pub(crate) fn visit_machine(&mut self, machine: usize) {
        self.current_machine = self.machines[machine].as_ref().map(|_| machine);
    }

    pub(crate) fn craft(&mut self, kind: EventKind) {
        if let Some(machine) = self.current_machine {
            self.events.push(Event { tick: self.tick, machine, kind });
        }
    }

    pub(crate) fn caster_waited_for_fluid(&mut self) {
        let Some(member) = self.current_machine.and_then(|index| self.machines[index].as_mut()) else {
            return;
        };
        if let Flow::Consumer { free: Some(caster), .. } = &mut member.flow {
            caster.waited_for_fluid = true;
        }
    }

    fn is_producer(&self, machine: usize) -> bool {
        matches!(self.machines[machine], Some(Participant { flow: Flow::Producer { .. }, .. }))
    }

    pub(crate) fn pickup(&mut self, arm: usize, machine: usize) {
        if self.is_producer(machine) && !self.machines[machine].as_ref().unwrap().live_pickup {
            self.hands[arm].pickup = Some(self.events.len());
            self.events.push(Event { tick: self.tick, machine, kind: EventKind::Pickup { delivered: false } });
        }
    }

    pub(crate) fn drop_hand(&mut self, arm: usize, machine: usize) {
        if self.is_producer(machine) && !self.machines[machine].as_ref().unwrap().live_pickup {
            let hand = &mut self.hands[arm];
            if let Some(pickup) = hand.pickup.take() {
                self.events[pickup].kind = EventKind::Pickup { delivered: true };
            } else {
                hand.delivered_from_opening = true;
            }
            self.events.push(Event { tick: self.tick, machine, kind: EventKind::Delivery });
        }
    }

    pub(crate) fn deliver(&mut self, machine: usize) {
        if self.is_producer(machine) {
            self.events.push(Event { tick: self.tick, machine, kind: EventKind::DirectDelivery });
        }
    }

    pub(crate) fn deliveries_fit(mut self) -> bool {
        // The opening hand was picked up in the preceding repeat. Its matching pickup
        // in this repeat belongs at the end, in its original order among fluid events.
        for hand in self.hands {
            if let Some(pickup) = hand.pickup.filter(|_| hand.delivered_from_opening) {
                self.events[pickup].kind = EventKind::Pickup { delivered: true };
            }
        }
        for Event { tick, machine, kind } in self.events {
            let member = self.machines[machine].as_mut().expect("recorded fluid participant");
            let stock = &mut self.pools[member.pool];
            // Boundary rates are uniform, credited after each tick's machine events.
            stock.advance_to(tick - 1);
            match (&mut member.flow, kind) {
                (Flow::Consumer { draw, free }, EventKind::Start) => {
                    if let Some(caster) = free {
                        caster.starts += 1;
                    }
                    stock.change -= &*draw;
                    stock.note_lowest();
                }
                (
                    Flow::Producer { limit, .. },
                    EventKind::Pickup { delivered: true } | EventKind::DirectDelivery,
                ) => stock.note_feed(limit),
                (Flow::Producer { ordinary, .. }, EventKind::OrdinaryPayout) => stock.change += &*ordinary,
                (Flow::Producer { bonus, .. }, EventKind::BonusPayout) => stock.change += &*bonus,
                _ => {}
            }
        }
        for member in self.machines.iter().flatten() {
            if let Flow::Consumer { draw, free: Some(caster) } = &member.flow {
                if caster.phase_fixed(self.tick) {
                    self.pools[member.pool].allowance -= draw;
                }
            }
        }
        self.pools.iter_mut().all(|stock| {
            stock.advance_to(self.tick);
            stock.feeds_fit()
        })
    }
}

pub(super) fn downstream_capacity(pool: &Pool, machines: &[Machine]) -> Result<Exact, Issue> {
    // All casters' boxes count as downstream. Multiple melters may share the excess in
    // the game, but the model compares all of that excess with each melter's limit.
    // This can refuse a clock the game would run.
    let producer_boxes = machines.iter().flat_map(|machine| &machine.outputs)
        .filter(|output| output.pool == pool.id)
        .map(|output| output.box_id.as_str())
        .collect::<std::collections::HashSet<_>>();
    let downstream_boxes = pool.boxes.iter().filter(|part| !producer_boxes.contains(part.id.as_str()));
    Ok(add_volumes(downstream_boxes, 0, &mut HashMap::new())?
        + add_volumes(&pool.segments, 0, &mut HashMap::new())?)
}

#[cfg(test)]
#[path = "timeline_tests.rs"]
mod tests;
