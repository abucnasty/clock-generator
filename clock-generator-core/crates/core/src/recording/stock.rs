//! What the machines and inserters held after each tick of the span (crafting/wake-ups/machine-stock.ts `StockRecorder`), kept
//! where the run asks for it (`run::Members::stock`), by the run's `stock_detail`: "full" (the default where the options
//! leave it out), "loop-windows", "wake-ups" and "hands".
#![forbid(unsafe_code)]

use super::series::Runs;
use crate::world::{shown_state, Drop, Inserter, InserterPhase, Item, Pickup, Target, World};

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
    /// The item in the hand (None while empty); in "hands" only for an inserter whose drops are
    /// counted by item (`dropped_by_item`)
    pub held_item: Runs<Option<Item>>,
    /// "full" only: the phase per tick (the World's code, named by `states::inserter_status_code`)
    pub status: Runs<u8>,
    /// The state the game shows, with the inserter's listing; not in "hands"
    pub factorio_state: Runs<u8>,
    pub at_pickup: Runs<bool>,
    /// An inserter that drops on a belt, not in "hands": whether the lane had room where the hand rose
    pub drop_room: Option<Runs<bool>>,
    /// An inserter that takes from a container drills drop into, not in the "hand" details: those drills (the World's), and
    /// the items they put in so far
    pub drill_drops: Option<(Vec<usize>, Runs<f64>)>,
    /// The same of the container it puts into
    pub sink_drill_drops: Option<(Vec<usize>, Runs<f64>)>,
    /// An inserter that takes from a container and puts into one that keeps its slots, not in the "hand" details: whether its
    /// hand is empty and that one has no room for anything it carries. It sleeps there for room then, and shows another state
    pub waits_for_room: Option<Runs<bool>>,
    /// Not in the "hand" details: its place in the order in which the inserters are wired to their deciders, by which the World
    /// updates those it switches on in one tick
    pub decider_build_order: Option<f64>,
    /// Not in the "hand" details: its place among the members of the update list, for one that a clock switches on. The World
    /// updates the later of two first where it does not sort a tick's switch-ons by their deciders
    pub scheduler_place: Option<f64>,
}

/// A bar as the recorder writes it (machine-stock.ts `barOf`): rounded to four decimals, within 0 to 1
pub fn bar_of(progress: f64) -> f64 {
    // Math.floor(progress * 10000 + 0.5) / 10000, then Math.max(0, _) and Math.min(1, _)
    let rounded = (progress * 10000.0 + 0.5).floor() / 10000.0;
    libm::fminimum(1.0, libm::fmaximum(0.0, rounded))
}

/// The drills that drop into a container at an end of an inserter (the World's), none where no drill does
fn drills_at(world: &World, end: Option<usize>) -> Option<Vec<usize>> {
    let end = end?;
    let drills: Vec<usize> = (0..world.drills.len())
        .filter(|&d| matches!(&world.drills[d].target, Target::Container { container, .. } if *container == end)).collect();
    (!drills.is_empty()).then_some(drills)
}

/// The containers an inserter takes from and puts into (the World's)
fn containers_of(a: &Inserter) -> [Option<usize>; 2] {
    [if let Pickup::Container { container, .. } = &a.pickup { Some(*container) } else { None },
        if let Drop::Container { container } = &a.drop { Some(*container) } else { None }]
}

/// The container an inserter with an empty hand can wait at for room without showing it: it keeps its slots, and the hand
/// comes from a container (what the game does with one that comes from a machine is not recorded)
fn room_hidden_at(world: &World, a: &Inserter) -> Option<usize> {
    let [Some(_), Some(sink)] = containers_of(a) else { return None };
    world.containers[sink].slots().is_some().then_some(sink)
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
    /// Per inserter with `waits_for_room`: the write count of the container it puts into when its room was last asked, and
    /// whether it had any. The room changes only with a write, and asking for it reads every slot
    pub room_seen: Vec<Option<(u32, bool)>>,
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
            .enumerate()
            .map(|(index, a)| {
                let [drill_drops, sink_drill_drops] = containers_of(a)
                    .map(|end| drills_at(world, end).filter(|_| !hands_only).map(|drills| (drills, Runs::default())));
                InserterSeries {
                    held: Runs::default(),
                    held_item: Runs::default(),
                    status: Runs::default(),
                    factorio_state: Runs::default(),
                    at_pickup: Runs::default(),
                    drop_room: (!hands_only && matches!(a.drop, Drop::Belt { .. })).then(Runs::default),
                    drill_drops,
                    sink_drill_drops,
                    waits_for_room: room_hidden_at(world, a).filter(|_| !hands_only).map(|_| Runs::default()),
                    decider_build_order: a.control.decider_build_order.filter(|_| !hands_only),
                    scheduler_place: Some(world.sched.member_of[index]).filter(|&member| !hands_only && a.control.looks_ahead && member != usize::MAX)
                        .map(|member| member as f64),
                }
            })
            .collect();
        Ok(Stock { ticks: 0, detail, machines, room_seen: vec![None; world.inserters.len()], inserters, machine_names: Vec::new(), inserter_ids: Vec::new(), items: Vec::new() })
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
            for (drills, series) in [&mut s.drill_drops, &mut s.sink_drill_drops].into_iter().flatten() {
                series.push(drills.iter().map(|&d| world.drills[d].results_placed).sum());
            }
            if full {
                s.status.push(world.inserters[k].status as u8);
            }
            let a = &world.inserters[k];
            if record_states {
                s.factorio_state.push(shown_state(a, &world.machines, &world.containers, Some(world.sched.listing_of(k))));
                s.at_pickup.push(a.status == InserterPhase::Pickup);
            }
            if let (Some(series), Drop::Container { container }) = (&mut s.waits_for_room, &a.drop) {
                let sink = &world.containers[*container];
                series.push(a.held.is_none() && !match self.room_seen[k] {
                    Some((writes, has_room)) if writes == sink.inventory.writes => {
                        debug_assert_eq!(has_room, sink.accepts_hand(None, &a.items), "the room changed without a write");
                        has_room
                    }
                    _ => {
                        let has_room = sink.accepts_hand(None, &a.items);
                        self.room_seen[k] = Some((sink.inventory.writes, has_room));
                        has_room
                    }
                });
            }
            // a hand whose drops are counted by item
            if !hands || !a.dropped_by_item.is_empty() {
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

    /// Two inserters at a car that a drill fills: one takes from it, one puts into it, and each records the drill's drops
    #[test]
    fn records_what_a_drill_drops_for_an_inserter_that_puts_into_that_container_too() {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        use serde_json::json;
        let ore = json!({"name": "stone", "quality": "normal"});
        let at = |id: u32| json!({"type": "chest", "id": id});
        let arm = |id: u32, from: u32, to: u32| json!({"id": id, "source": at(from), "sink": at(to), "stack_size": 16, "filters": [ore]});
        let config = config_of_value(json!({
            "setpoint": {"item": ore, "items_per_second": 1, "copies": 1}, "machines": [], "belts": [],
            "chests": [{"id": 1, "type": "car"}, {"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": ore, "request_count": 200}]},
                {"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
            "inserters": [arm(1, 2, 1), arm(2, 1, 3), arm(3, 2, 3)],
            "drills": {"configs": [{"id": 1, "type": "electric-mining-drill", "mined_item_name": ore, "speed_bonus": 15, "productivity": 100, "target": at(1)}]},
        })).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let mut world = world_of(&build_of(&config, &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap().0;
        let mut stock = Stock::of(&world, Some("wake-ups")).unwrap();
        world.drills[0].results_placed = 0.0;
        stock.record(&mut world);
        world.drills[0].results_placed = 7.0;
        stock.record(&mut world);
        let series = |drops: &Option<(Vec<usize>, Runs<f64>)>| drops.as_ref().map(|(_, totals)| totals.iter().map(|(total, _)| total).collect::<Vec<_>>());
        let recorded = stock.inserters.iter().map(|it| (series(&it.drill_drops), series(&it.sink_drill_drops))).collect::<Vec<_>>();
        assert_eq!(recorded, [(None, Some(vec![0.0, 7.0])), (Some(vec![0.0, 7.0]), None), (None, None)]);
        assert!(Stock::of(&world, Some("hands")).unwrap().inserters.iter().all(|it| it.sink_drill_drops.is_none()));
    }

    /// An empty hand at a car: the recorded room follows each write of the car, also where nothing wrote in between
    #[test]
    fn records_the_room_of_a_car_after_every_write() {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        use serde_json::json;
        let ore = json!({"name": "stone", "quality": "normal"});
        let at = |id: u32| json!({"type": "chest", "id": id});
        let config = config_of_value(json!({
            "setpoint": {"item": ore, "items_per_second": 1, "copies": 1}, "machines": [], "belts": [],
            "chests": [{"id": 1, "type": "car"}, {"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": ore, "request_count": 200}]},
                {"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
            "inserters": [{"id": 1, "source": at(2), "sink": at(1), "stack_size": 16, "filters": [ore]},
                {"id": 2, "source": at(1), "sink": at(3), "stack_size": 16, "filters": [ore]}],
        })).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let mut world = world_of(&build_of(&config, &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap().0;
        let mut stock = Stock::of(&world, Some("wake-ups")).unwrap();
        let (hand, car) = world.inserters.iter().enumerate().find_map(|(k, a)| room_hidden_at(&world, a).map(|car| (k, car))).unwrap();
        let item = world.inserters[hand].items[0];
        world.inserters[hand].held = None;
        stock.record(&mut world);
        let room = world.containers[car].space_for(item);
        world.containers[car].insert(item, room).unwrap();
        stock.record(&mut world);
        stock.record(&mut world);
        world.containers[car].take(item, 1.0).unwrap();
        stock.record(&mut world);
        world.containers[car].insert(item, 1.0).unwrap();
        stock.record(&mut world);
        let waits: Vec<bool> = stock.inserters[hand].waits_for_room.as_ref().unwrap().ticks().collect();
        assert_eq!(waits, [false, true, true, false, true]);
    }
}
