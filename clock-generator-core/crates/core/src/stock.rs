//! What the machines and inserters held after each tick of the span (crafting/machine-stock.ts `StockRecorder`), kept
//! where the run asks for it (`run::Members::stock`), by the run's `stock_detail`: "loop-windows", "wake-ups" and
//! "hands". "full" (the default where the options leave it out) is refused by name: no run of the generator asks for it.
#![forbid(unsafe_code)]

use crate::world::{shown_state, Drop, Item, World, PICKUP};

/// A machine's series (`MachineStockSeries` of a lean recording)
#[derive(Debug, Clone)]
pub struct MachineSeries {
    /// The World's machine
    pub machine: usize,
    /// Per output item (the recipe's results, the main product first): its quantity per tick; empty where not recorded
    pub outputs: Vec<(Item, Vec<f64>)>,
    pub products_finished: Vec<f64>,
    pub crafts_started: Vec<f64>,
    /// A machine that places its results itself
    pub results_placed: Option<Vec<f64>>,
    /// A burner's (not in "hands"): fuel taken, fuel put in
    pub fuel: Option<(Vec<f64>, Vec<f64>)>,
}

/// An inserter's series (`InserterHandSeries` of a lean recording)
#[derive(Debug, Clone)]
pub struct InserterSeries {
    pub held: Vec<f64>,
    /// The item in the hand (None while empty); recorded in "loop-windows" and "wake-ups"
    pub held_item: Vec<Option<Item>>,
    /// The state the game shows, with the inserter's listing; not in "hands"
    pub factorio_state: Vec<u8>,
    pub at_pickup: Vec<bool>,
    /// An inserter that drops on a belt, not in "hands": whether the lane had room where the hand rose
    pub drop_room: Option<Vec<bool>>,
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
    pub items: Vec<String>,
}

impl Stock {
    /// The names the caller reads the recording by
    pub fn named(mut self, labels: &crate::config::Labels, items: &[String]) -> Stock {
        self.machine_names = self.machines.iter().map(|m| (labels.machines[m.machine].clone(), labels.recipes[m.machine].clone())).collect();
        self.inserter_ids = labels.inserters.iter().map(|a| a.0.clone()).collect();
        self.items = items.to_vec();
        self
    }

    /// The recorder of a World for a detail; None for a detail that is not ported (named)
    pub fn of(world: &World, detail: Option<&str>) -> Result<Stock, String> {
        let detail: &'static str = match detail {
            Some("loop-windows") => "loop-windows",
            Some("wake-ups") => "wake-ups",
            Some("hands") => "hands",
            None | Some("full") => return Err("the stock detail full (no run records it)".into()),
            Some(d) => return Err(format!("the stock detail {d}")),
        };
        let hands = detail == "hands";
        let machines = world
            .machines
            .iter()
            .enumerate()
            .filter(|(_, m)| !hands || m.places_results)
            .map(|(k, m)| MachineSeries {
                machine: k,
                // `places_results || items_seen`: every machine but in "hands", where only placers are kept
                outputs: m.results.iter().map(|&(item, _)| (item, Vec::new())).collect(),
                products_finished: Vec::new(),
                crafts_started: Vec::new(),
                results_placed: m.places_results.then(Vec::new),
                fuel: (!hands && m.burner.is_some()).then(|| (Vec::new(), Vec::new())),
            })
            .collect();
        let inserters = world
            .inserters
            .iter()
            .map(|a| InserterSeries {
                held: Vec::new(),
                held_item: Vec::new(),
                factorio_state: Vec::new(),
                at_pickup: Vec::new(),
                drop_room: (!hands && matches!(a.drop, Drop::Belt { .. })).then(Vec::new),
            })
            .collect();
        Ok(Stock { ticks: 0, detail, machines, inserters, machine_names: Vec::new(), inserter_ids: Vec::new(), items: Vec::new() })
    }

    /// `recordLean` after a tick of the span; inserter k's lane is asked for room (`roomForStack`) only where its hand
    /// rose after the first recorded tick (`roomIfRose`), which brings the lane's traffic up to the tick
    pub fn record(&mut self, world: &mut World) {
        let first = self.ticks == 0;
        self.ticks += 1;
        for s in &mut self.machines {
            let m = &world.machines[s.machine];
            for (item, series) in &mut s.outputs {
                series.push(m.inventory.get(*item));
            }
            if let (Some((taken, put_in)), Some(b)) = (&mut s.fuel, &m.burner) {
                taken.push(b.fuel_taken);
                put_in.push(b.fuel_put_in);
            }
            s.products_finished.push(m.products_finished as f64);
            s.crafts_started.push(m.crafts_started as f64);
            if let Some(placed) = &mut s.results_placed {
                placed.push(m.results_placed);
            }
        }
        let hands = self.detail == "hands";
        for (k, s) in self.inserters.iter_mut().enumerate() {
            let held = world.inserters[k].held.map_or(0.0, |(_, q)| q);
            let rose = !first && held > *s.held.last().expect("a tick before");
            s.held.push(held);
            if let Some(series) = &mut s.drop_room {
                series.push(!rose || world.drop_room_for_stack(k).expect("a belt drop's room"));
            }
            if !hands {
                let a = &world.inserters[k];
                s.factorio_state.push(shown_state(a, &world.machines, &world.containers, Some(world.sched.listing_of(k))));
                s.at_pickup.push(a.status == PICKUP);
                s.held_item.push(a.held.map(|(item, _)| item));
            }
        }
    }
}
