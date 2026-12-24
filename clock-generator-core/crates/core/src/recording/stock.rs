//! What the machines and inserters held after each tick of the span (crafting/machine-stock.ts `StockRecorder`), kept
//! where the run asks for it (`run::Members::stock`), by the run's `stock_detail`: "full" (the default where the options
//! leave it out), "loop-windows", "wake-ups" and "hands".
#![forbid(unsafe_code)]

use super::series::Runs;
use crate::world::{shown_state, Drop, Item, World, InserterPhase};

/// A machine's series (`MachineStockSeries`)
#[derive(Debug, Clone)]
pub struct MachineSeries {
    /// The World's machine
    pub machine: usize,
    /// "full" only: per ingredient (the machine's inputs in their order), where the machine keeps it (apart from its
    /// output where the recipe also makes the item) and its quantity per tick (`ingress.ingredientQuantity`)
    pub inputs: Vec<(Item, bool, Runs<f64>)>,
    /// Per output item (the recipe's results, the main product first): its quantity per tick; empty where not recorded
    pub outputs: Vec<(Item, Runs<f64>)>,
    /// "full" only, a machine with a fuel slot: the fuel item and the items in the slot per tick (the series `fuel`)
    pub fuel_items: Option<(Item, Runs<f64>)>,
    /// "full" only: the crafting status per tick (the World's code, named by `states::machine_status_code`)
    pub status: Runs<u8>,
    pub products_finished: Runs<f64>,
    pub crafts_started: Runs<f64>,
    /// Cumulative measured fluid production after each tick, for a fluid producer.
    pub fluid_produced: Option<Runs<f64>>,
    /// A machine that places its results itself
    pub results_placed: Option<Runs<f64>>,
    /// A burner's (not in "hands"): fuel taken, fuel put in
    pub fuel: Option<(Runs<f64>, Runs<f64>)>,
    /// "full" only: the crafting bar and the bonus bar per tick, as `barOf` writes them
    pub crafting_progress: Runs<f64>,
    pub bonus_progress: Runs<f64>,
}

/// An inserter's series (`InserterHandSeries`)
#[derive(Debug, Clone)]
pub struct InserterSeries {
    pub held: Runs<f64>,
    /// The item in the hand (None while empty); recorded in "full", "loop-windows" and "wake-ups"
    pub held_item: Runs<Option<Item>>,
    /// "full" only: the phase per tick (the World's code, named by `states::inserter_status_code`)
    pub status: Runs<u8>,
    /// The state the game shows, with the inserter's listing; not in "hands"
    pub factorio_state: Runs<u8>,
    pub at_pickup: Runs<bool>,
    /// An inserter that drops on a belt, not in "hands": whether the lane had room where the hand rose
    pub drop_room: Option<Runs<bool>>,
}

/// A bar as the recorder writes it (machine-stock.ts `barOf`): rounded to four decimals, within 0 to 1
pub fn bar_of(progress: f64) -> f64 {
    // Math.floor(progress * 10000 + 0.5) / 10000, then Math.max(0, _) and Math.min(1, _)
    let rounded = (progress * 10000.0 + 0.5).floor() / 10000.0;
    libm::fminimum(1.0, libm::fmaximum(0.0, rounded))
}

/// A stock recording (`StockRecording`)
#[derive(Debug, Clone)]
pub struct Stock {
    pub ticks: u64,
    pub detail: &'static str,
    pub machines: Vec<MachineSeries>,
    pub inserters: Vec<InserterSeries>,
    /// Given at the run's end (`named`): each machine's id and recipe, each inserter's id, the World's item names
    pub machine_names: Vec<(String, String)>,
    pub inserter_ids: Vec<String>,
    pub items: Vec<crate::ItemRef>,
}

impl Stock {
    /// The names the caller reads the recording by
    pub fn named(mut self, labels: &crate::config::Labels, items: &[crate::ItemRef]) -> Stock {
        self.machine_names = self.machines.iter().map(|m| (labels.machines[m.machine].clone(), labels.recipes[m.machine].clone())).collect();
        self.inserter_ids = labels.inserters.iter().map(|a| a.0.clone()).collect();
        self.items = items.to_vec();
        self
    }

    /// The recorder of a World for a detail (none is "full"); an unknown detail is refused by name
    pub fn of(world: &World, detail: Option<&str>) -> Result<Stock, String> {
        let detail: &'static str = match detail {
            None | Some("full") => "full",
            Some("loop-windows") => "loop-windows",
            Some("wake-ups") => "wake-ups",
            Some("hands") => "hands",
            Some("hand-items") => "hand-items",
            Some("hand-inputs") => "hand-inputs",
            Some(d) => return Err(format!("the stock detail {d}")),
        };
        let hands = detail == "hands";
        let full = detail == "full";
        let input_only = detail == "hand-inputs";
        let hands_only = hands || matches!(detail, "hand-items" | "hand-inputs");
        let machines = world
            .machines
            .iter()
            .enumerate()
            .filter(|(_, m)| detail != "hand-items" && (!hands || m.places_results || m.fluid_produced().is_some()))
            .map(|(k, m)| MachineSeries {
                machine: k,
                inputs: if full || input_only { m.inputs.iter().map(|input| (input.item, input.self_kept, Runs::default())).collect() } else { Vec::new() },
                // `places_results || items_seen`, or "full": every machine but in "hands", where only placers are kept
                outputs: if input_only { Vec::new() } else { m.results.iter().map(|&(item, _)| (item, Runs::default())).collect() },
                // `state.machine.fuel_slot`: a burner's
                fuel_items: m.burner.as_ref().filter(|_| full).map(|b| (b.fuel_item, Runs::default())),
                status: Runs::default(),
                products_finished: Runs::default(),
                crafts_started: Runs::default(),
                fluid_produced: (!input_only && m.fluid_produced().is_some()).then(Runs::default),
                results_placed: (!input_only && m.places_results).then(Runs::default),
                fuel: (!hands_only && m.burner.is_some()).then(|| (Runs::default(), Runs::default())),
                crafting_progress: Runs::default(),
                bonus_progress: Runs::default(),
            })
            .collect();
        let inserters = world
            .inserters
            .iter()
            .map(|a| InserterSeries {
                held: Runs::default(),
                held_item: Runs::default(),
                status: Runs::default(),
                factorio_state: Runs::default(),
                at_pickup: Runs::default(),
                drop_room: (!hands_only && matches!(a.drop, Drop::Belt { .. })).then(Runs::default),
            })
            .collect();
        Ok(Stock { ticks: 0, detail, machines, inserters, machine_names: Vec::new(), inserter_ids: Vec::new(), items: Vec::new() })
    }

    /// The bytes its series take
    pub fn bytes(&self) -> usize {
        let of = |v: &Option<Runs<f64>>| v.as_ref().map_or(0, Runs::bytes);
        let machines: usize = self.machines.iter().map(|m| {
            m.inputs.iter().map(|(_, _, v)| v.bytes()).sum::<usize>() + m.outputs.iter().map(|(_, v)| v.bytes()).sum::<usize>()
                + m.fuel_items.as_ref().map_or(0, |(_, v)| v.bytes()) + m.fuel.as_ref().map_or(0, |(a, b)| a.bytes() + b.bytes())
                + m.status.bytes() + m.products_finished.bytes() + m.crafts_started.bytes() + of(&m.fluid_produced) + of(&m.results_placed)
                + m.crafting_progress.bytes() + m.bonus_progress.bytes()
        }).sum();
        let inserters: usize = self.inserters.iter().map(|a| a.held.bytes() + a.held_item.bytes() + a.status.bytes() + a.factorio_state.bytes()
            + a.at_pickup.bytes() + a.drop_room.as_ref().map_or(0, Runs::bytes)).sum();
        machines + inserters
    }

    /// Whether this is the full detail: every series, and no `detail` member in the recording
    pub fn full(&self) -> bool {
        self.detail == "full"
    }

    /// `record` (full) or `recordLean` after a tick of the span; inserter k's lane is asked for room (`roomForStack`)
    /// only where its hand rose after the first recorded tick (`roomIfRose`), which brings the lane's traffic up to the tick
    pub fn record(&mut self, world: &mut World) {
        let first = self.ticks == 0;
        self.ticks += 1;
        let full = self.full();
        let input_only = self.detail == "hand-inputs";
        for s in &mut self.machines {
            let m = &world.machines[s.machine];
            for (item, self_kept, series) in &mut s.inputs {
                series.push(if *self_kept { m.self_inventory.get(*item) } else { m.inventory.get(*item) });
            }
            if input_only { continue; }
            if full {
                if let Some((item, series)) = &mut s.fuel_items {
                    series.push(m.fuel_inventory.get(*item));
                }
                s.status.push(m.status as u8);
                s.crafting_progress.push(bar_of(m.seconds / m.recipe_seconds));
                s.bonus_progress.push(bar_of(m.bonus_progress));
            }
            for (item, series) in &mut s.outputs {
                series.push(m.inventory.get(*item));
            }
            if let (Some((taken, put_in)), Some(b)) = (&mut s.fuel, &m.burner) {
                taken.push(b.fuel_taken);
                put_in.push(b.fuel_put_in);
            }
            s.products_finished.push(m.products_finished as f64);
            s.crafts_started.push(m.crafts_started as f64);
            if let Some(produced) = &mut s.fluid_produced { produced.push(m.fluid_produced().expect("a fluid producer")); }
            if let Some(placed) = &mut s.results_placed {
                placed.push(m.results_placed);
            }
        }
        let hands = self.detail == "hands";
        let record_states = !matches!(self.detail, "hands" | "hand-items" | "hand-inputs");
        for (k, s) in self.inserters.iter_mut().enumerate() {
            let held = world.inserters[k].held.map_or(0.0, |(_, q)| q);
            let rose = !first && held > s.held.last().expect("a tick before");
            s.held.push(held);
            if let Some(series) = &mut s.drop_room {
                series.push(!rose || world.drop_room_for_stack(k).expect("a belt drop's room"));
            }
            if full {
                s.status.push(world.inserters[k].status as u8);
            }
            let a = &world.inserters[k];
            if record_states {
                s.factorio_state.push(shown_state(a, &world.machines, &world.containers, Some(world.sched.listing_of(k))));
                s.at_pickup.push(a.status == InserterPhase::Pickup);
            }
            if !hands {
                s.held_item.push(a.held.map(|(item, _)| item));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The bar's bounds are IEEE 754-2019 minimum and maximum: a NaN progress stays NaN, where `f64::min` and
    /// `f64::max` would give 0
    #[test]
    fn a_nan_progress_gives_a_nan_bar() {
        assert!(bar_of(f64::NAN).is_nan());
        assert_eq!(bar_of(-0.2).to_bits(), 0f64.to_bits());
        assert_eq!(bar_of(0.123456), 0.1235);
        assert_eq!(bar_of(7.0), 1.0);
    }
}
