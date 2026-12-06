//! The world of one run and its tick: a port of the TypeScript engine's subset that a chest-fed electric machine runs
//! through. Each function names the TypeScript it mirrors (files under clock-generator/src/simulation unless named);
//! the order of every step and every double operation is the TypeScript's.
#![forbid(unsafe_code)]

mod container;
mod control;
mod drill;
mod inserter;
mod machine;

pub use container::{Container, ContainerKind, SlotCell, SlotFilter};
pub use control::{
    clock_ask, next_change_after, next_due, Base, ChestInput, ClockMemo, Control, ControlKind, FloatClock,
    Node, NodeMemo,
};
pub use drill::{Drill, SuppliedBurner, DRILL_DISABLED_BY_CONTROL_BEHAVIOR, DRILL_WORKING};
pub use inserter::{
    hand_reason, inserter_end_of_tick, phase_rule, phase_step, shown_state, sleep_reason, Drop, Env,
    Inserter, InserterPhase, Pickup, SleepReason, Transition, DISABLED, DROP, IDLE, PICKUP, SWING, TARGET_FULL,
    WAITING_FOR_SINK,
};
pub use machine::{
    Burner, ByProduct, CraftNeed, InputView, InvKind, Machine, MachineStatus, Slot, FULL_OUTPUT, ITEM_INGREDIENT_SHORTAGE,
    NO_FUEL, WORKING,
};

pub(crate) use inserter::{drop_drop, pickup_pickup};
use inserter::{drop_room_for_stack, drop_takes_nothing, pickup_lines_still, pickup_waits_for_items};
#[cfg(feature = "wakecheck")]
use inserter::shown_enabled_unkept;
use crate::belts::Belts;
use crate::numbers::{js_max, js_min};
use crate::scheduling::{Scheduling, WaitList};

pub type Item = usize;

/// An inventory (state/inventory-state.ts InventoryState): one record per item in the order first written, a record of
/// 0 kept; or a constant one (state/constant-inventory-state.ts), whose writes do nothing
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Inventory {
    pub records: Vec<(Item, f64)>,
    pub constant: bool,
    /// The wake list's write count: one more at every add, set and remove that is not a constant inventory's (whatever
    /// it wrote, 0 included); a sleeping machine reads it to know nothing was written. No key or record reads it.
    pub writes: u32,
}

impl Inventory {
    /// One more write (wrapping: a sleeper compares it every tick, and no tick writes 2^32 times)
    fn wrote(&mut self) {
        self.writes = self.writes.wrapping_add(1);
    }

    pub fn record_of(&self, item: Item) -> Option<f64> {
        self.records.iter().find(|(i, _)| *i == item).map(|(_, q)| *q)
    }

    pub fn get(&self, item: Item) -> f64 {
        self.record_of(item).unwrap_or(0.0)
    }

    pub fn add(&mut self, item: Item, amount: f64) {
        if self.constant {
            return;
        }
        if amount < 0.0 {
            panic!("Cannot add negative amount: {amount}");
        }
        self.wrote();
        match self.records.iter_mut().find(|(i, _)| *i == item) {
            Some(record) => record.1 += amount,
            None => self.records.push((item, amount)),
        }
    }

    /// InventoryState.setQuantity (a constant inventory's writes do nothing)
    pub fn set(&mut self, item: Item, amount: f64) {
        if self.constant {
            return;
        }
        if amount < 0.0 {
            panic!("Cannot set negative amount: {amount}");
        }
        self.wrote();
        match self.records.iter_mut().find(|(i, _)| *i == item) {
            Some(record) => record.1 = amount,
            None => self.records.push((item, amount)),
        }
    }

    pub fn remove(&mut self, item: Item, amount: f64) {
        if self.constant {
            return;
        }
        if amount < 0.0 {
            panic!("Cannot remove negative amount: {amount}");
        }
        let current = self.get(item);
        if current < amount {
            panic!("Insufficient inventory: have {current}, need {amount} of item {item}");
        }
        self.wrote();
        match self.records.iter_mut().find(|(i, _)| *i == item) {
            Some(record) => record.1 -= amount,
            None => self.records.push((item, current - amount)),
        }
    }
}

/// Where a machine places its results (Placement's target): a machine through its placement port
/// (machine-placement-port.ts: per result, the inventory and the stop a placer fills the ingredient to, None for an item
/// it does not craft with) or a container through its own port
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum Target {
    Machine { machine: usize, inputs: Vec<Option<(InvKind, f64)>> },
    Container { container: usize },
}

/// The wake list's table: per inserter the next tick at which its Wakes or its control's
/// opening edge can change anything, kept lower than or at the true tick. A cache, not state: no key, record or
/// description reads it; empty (or of the wrong length) it means every inserter is due.
#[derive(Debug, Clone, Default)]
pub struct WakeTable {
    pub due: Vec<i64>,
    pub min_due: i64,
    /// Per machine, asleep: the write counts its visit read when it last wrote nothing; empty (or of
    /// the wrong length) every machine is awake
    pub machines: Vec<Option<MachineSeal>>,
    /// Per machine, working: the write counts its visit read when that visit ended with the machine working; equal
    /// again, its next visit reads the same inventories and may take the lean step of a craft going on
    /// (`Machine::lean_step`); emptied with `machines`
    pub crafting: Vec<Option<MachineSeal>>,
}

/// What a machine's visit reads that others write: the write counts of its three inventories, and of its result
/// target's (a machine's inventory and self-kept ingredients, a container's inventory). Equal to a sleeper's seal, its
/// visit reads what it read when it wrote nothing, and writes nothing again.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MachineSeal {
    own: [u32; 3],
    target: [u32; 2],
}

/// The pickups counted from the take (`PickupStartAtTheTake`, plan/unclocked-run.ts 3193-3236): a counter the engine
/// fills. It changes nothing in a run.
#[derive(Debug, Clone)]
pub struct Leads {
    /// Per machine: None where no hand from a belt drops into it; else the tick its output block was last taken down
    /// (-1 for none yet)
    pub lifted: Vec<Option<i64>>,
    /// Per machine: `outputBlockedAfterLastTick` at its last end of tick (false at build)
    pub blocked: Vec<bool>,
    /// Per inserter: the machine it drops into, where it takes from a belt and that machine is watched
    pub sink: Vec<Option<usize>>,
    pub given: u64,
}

impl Leads {
    /// The counter of a World before its first tick
    pub fn of(world: &World) -> Leads {
        let sink: Vec<Option<usize>> = world
            .inserters
            .iter()
            .map(|a| match (&a.pickup, &a.drop) {
                (Pickup::Belt { .. }, Drop::Machine { machine, .. }) => Some(*machine),
                _ => None,
            })
            .collect();
        let mut lifted = vec![None; world.machines.len()];
        for m in sink.iter().flatten() {
            lifted[*m] = Some(-1);
        }
        Leads { lifted, blocked: world.machines.iter().map(|m| m.output_blocked_after_last_tick).collect(), sink, given: 0 }
    }

    /// `leadOf`: a hand from a belt entering its pickup after a wait at its machine, whose block was taken down in the tick
    /// before: the lead in ticks (1, else 0)
    fn told(&mut self, inserter: usize, t: Transition, tick: i64) -> i64 {
        let Some(machine) = self.sink[inserter] else { return 0 };
        if t.to != PICKUP {
            return 0;
        }
        let waited = t.from == WAITING_FOR_SINK || (t.from == IDLE && t.waits_for_sink);
        if waited && self.lifted[machine] == Some(tick - 1) {
            self.given += 1;
            return 1;
        }
        0
    }

    /// `observerOf`: at the end of the machine's tick, after its Wakes
    fn end_of_tick(&mut self, machine: usize, now_blocked: bool, tick: i64) {
        if self.lifted[machine].is_none() {
            return;
        }
        if self.blocked[machine] && !now_blocked {
            self.lifted[machine] = Some(tick);
        }
        self.blocked[machine] = now_blocked;
    }
}

/// The transfers the run's history records (`InserterTransferTracker`, simulation/observers/inserter-transfer-tracker.ts),
/// reduced to what checkOutput reads of them (unclocked-run.ts 1652-1656): the amounts by inserter. A counter the engine
/// fills from every change of phase; it changes nothing in a run.
#[derive(Debug, Clone)]
pub struct Transfers {
    /// Per inserter: whether its hand has entered PICKUP (`entered[PICKUP]` is set)
    pub entered_pickup: Vec<bool>,
    /// Per inserter: what the hand held as it last left PICKUP (None: no item, or never left)
    pub left_pickup_with: Vec<Option<f64>>,
    /// `InventoryTransferHistory.recording`
    pub recording: bool,
    /// Per inserter: the amounts recorded since the last clear, summed in the order recorded
    pub recorded: Vec<f64>,
    /// The inserters in the order of their first record since the last clear (the history's Map order)
    pub first_recorded: Vec<usize>,
    /// Per inserter: a transfer recorded from a pickup the hand left empty (`handSizeFor(inserter, "")`): not ported
    pub from_an_empty_pickup: Vec<bool>,
    /// Per inserter: the relative tick of its last entry into PICKUP as the tracker wrote it (less the pickup lead)
    entered_pickup_at: Vec<i64>,
    /// Per inserter: the item its hand last left PICKUP with
    left_pickup_item: Vec<Option<Item>>,
    /// Where the relative ticks count from (`relative_tick.start`): the tracker's tick is the World's less this
    pub origin: i64,
    /// `InventoryTransferHistory.ticks_before_run`
    pub ticks_before_run: i64,
    /// The transfers themselves, per entity in the order recorded, where the caller asked for them (`Members`): the
    /// inserters `0..n`, then drill `d` at `n + d`
    pub log: Option<Vec<Vec<TransferRecord>>>,
    /// Per drill: its `DrillTransferTracker`'s amount, the stop of its port input (`miningDrillMaxInsertion`); None for a
    /// drill into a chest (no tracker), `Some(None)` for a port input of null (`getOrThrow` throws at a close)
    drill_stop: Vec<Option<Option<f64>>>,
    /// Per drill: `last_enabled_tick`, the relative tick it was last enabled at, until its run is closed
    drill_enabled_at: Vec<Option<i64>>,
    /// A drill's run was closed with no input of its item in the machine: TypeScript threw there
    pub drill_threw: bool,
}

/// One transfer as the tracker records it (`InventoryTransfer`): from the start of the pickup to the end of the swing
/// back, the item and the amount the hand left the pickup with, and a pickup read before the run (its tick in the run's
/// ticks, below 0) where it counts from the run's first tick. A drill's (`DrillTransferTracker`): an enabled run of it.
#[derive(Debug, Clone, PartialEq)]
pub struct TransferRecord {
    pub item: Item,
    pub start: i64,
    pub end: i64,
    pub amount: f64,
    /// `pickup_tick_before_run`: None where the record has no such key (a drill's), `Some(None)` where it is undefined
    pub before_run: Option<Option<i64>>,
}

impl Transfers {
    pub fn of(world: &World) -> Transfers {
        let n = world.inserters.len();
        let drill_stop = world
            .drills
            .iter()
            .map(|d| match &d.target {
                Target::Machine { inputs, .. } => Some(inputs[0].map(|(_, stop)| stop)),
                Target::Container { .. } => None,
            })
            .collect();
        Transfers { entered_pickup: vec![false; n], left_pickup_with: vec![None; n], recording: false, recorded: vec![0.0; n],
            first_recorded: Vec::new(), from_an_empty_pickup: vec![false; n], entered_pickup_at: vec![0; n],
            left_pickup_item: vec![None; n], origin: 0, ticks_before_run: 0, log: None,
            drill_stop, drill_enabled_at: vec![None; world.drills.len()], drill_threw: false }
    }

    /// The entities the log holds: every inserter, then every drill
    pub fn entities(&self) -> usize {
        self.entered_pickup.len() + self.drill_stop.len()
    }

    /// `DrillTransferTracker.onStatusChange` of drill `d` at the World's tick `tick` (in its control rule)
    pub fn drill_told(&mut self, d: usize, item: Item, from: u8, to: u8, tick: i64) {
        if self.drill_stop[d].is_none() {
            return;
        }
        if from == DRILL_DISABLED_BY_CONTROL_BEHAVIOR {
            self.drill_enabled_at[d] = Some(tick - self.origin);
        }
        if to == DRILL_DISABLED_BY_CONTROL_BEHAVIOR {
            self.close_drill_run(d, item, tick);
        }
    }

    /// `DrillTransferTracker.endRun` of every drill into a machine, at the span's end: a run still open is recorded to
    /// this tick and opened again from it
    pub fn end_run(&mut self, drills: &[Drill], tick: i64) {
        for (d, drill) in drills.iter().enumerate() {
            if self.drill_stop[d].is_none() || self.drill_enabled_at[d].is_none() {
                continue;
            }
            self.close_drill_run(d, drill.item, tick);
            self.drill_enabled_at[d] = Some(tick - self.origin);
        }
    }

    /// `closeRun`: an open run recorded from its enable (0 where that is a larger tick: the warm-up's) to now, as much as
    /// the drill puts in at most; closed whether the history records or not
    fn close_drill_run(&mut self, d: usize, item: Item, tick: i64) {
        let Some(enabled) = self.drill_enabled_at[d].take() else { return };
        let Some(stop) = self.drill_stop[d].flatten() else {
            self.drill_threw = true;
            return;
        };
        if !self.recording {
            return;
        }
        let now = tick - self.origin;
        let k = self.entered_pickup.len() + d;
        if !self.first_recorded.contains(&k) {
            self.first_recorded.push(k);
        }
        if let Some(log) = &mut self.log {
            log[k].push(TransferRecord { item, start: if enabled > now { 0 } else { enabled }, end: now, amount: stop, before_run: None });
        }
    }

    /// `InventoryTransferHistory.clear`
    pub fn clear(&mut self) {
        self.recorded.iter_mut().for_each(|r| *r = 0.0);
        self.from_an_empty_pickup.iter_mut().for_each(|e| *e = false);
        self.first_recorded.clear();
        if let Some(log) = &mut self.log {
            log.iter_mut().for_each(Vec::clear);
        }
    }

    /// `onStatusChange` at the World's tick `tick`, with the pickup lead `lead` (`leadOf`, 0 or 1): the slots of the
    /// phases left and entered written, and a transfer recorded where a swing ends in anything but the drop
    fn told(&mut self, inserter: usize, t: Transition, tick: i64, lead: i64) {
        let entered_before = self.entered_pickup[inserter];
        let last_pickup_tick = self.entered_pickup_at[inserter];
        let now = tick - self.origin;
        if t.from == PICKUP {
            self.left_pickup_with[inserter] = t.held.map(|h| h.1);
            self.left_pickup_item[inserter] = t.held.map(|h| h.0);
        }
        if t.to == PICKUP {
            self.entered_pickup[inserter] = true;
            self.entered_pickup_at[inserter] = now - lead;
        }
        if t.from != SWING || t.to == DROP || !entered_before || !self.recording {
            return;
        }
        match (self.left_pickup_with[inserter], self.left_pickup_item[inserter]) {
            (Some(amount), Some(item)) => {
                if !self.first_recorded.contains(&inserter) {
                    self.first_recorded.push(inserter);
                }
                self.recorded[inserter] += amount;
                if let Some(log) = &mut self.log {
                    // a pickup in the warm-up, whose relative ticks are larger, counts from the run's first tick
                    let before = last_pickup_tick > now;
                    log[inserter].push(TransferRecord {
                        item,
                        start: if before { 0 } else { last_pickup_tick },
                        end: now,
                        amount,
                        before_run: Some(before.then(|| last_pickup_tick - self.ticks_before_run)),
                    });
                }
            }
            _ => self.from_an_empty_pickup[inserter] = true,
        }
    }

    /// The log in the history's Map order (the entities in the order of their first record: inserter `k` as `k`, drill
    /// `d` as `n + d`), where it was asked for
    pub fn history(&self) -> Option<Vec<(usize, Vec<TransferRecord>)>> {
        let log = self.log.as_ref()?;
        Some(self.first_recorded.iter().map(|&k| (k, log[k].clone())).collect())
    }
}

/// `target.accepts(item, waiting, PLACER)` of a placer's target: a machine's port up to the input's stop (none for an item
/// it does not craft with), a container as far as it has room
fn placer_accepts(target: &Target, k: usize, item: Item, waiting: f64, machines: &[Machine], containers: &[Container]) -> f64 {
    match target {
        Target::Machine { machine, inputs } => match inputs[k] {
            None => 0.0,
            Some((kind, stop)) => js_min(waiting, js_max(0.0, stop - machines[*machine].inv(kind).get(item))),
        },
        // a slot storage by the room its slots have for the item
        Target::Container { container } => containers[*container].accepts_item(item, waiting),
    }
}

/// `target.insert(item, amount)` of a placer's target: into the machine's input inventory bare (no notification), into a
/// container's storage
fn placer_insert(target: &Target, k: usize, item: Item, amount: f64, machines: &mut [Machine], containers: &mut [Container]) -> Result<(), String> {
    match target {
        Target::Machine { machine, inputs } => {
            let (kind, _) = inputs[k].expect("a placer input");
            machines[*machine].inv_mut(kind).add(item, amount);
        }
        Target::Container { container } => containers[*container].insert(item, amount)?,
    }
    Ok(())
}

/// The world of one run (world.ts World, with the context's lists)
#[derive(Debug, Clone)]
pub struct World {
    pub tick: i64,
    pub items: Vec<String>,
    pub containers: Vec<Container>,
    pub machines: Vec<Machine>,
    /// In the context's order (the state key's)
    pub inserters: Vec<Inserter>,
    /// World.inserters: takers first, the order of the tick observers and Wakes
    pub world_inserter_order: Vec<usize>,
    /// World.drills, in the state registry's order
    pub drills: Vec<Drill>,
    pub sched: Scheduling,
    pub belts: Belts,
    /// Entry closes and opens of shared lanes, (tick, lane, open), applied after the tick they name
    pub disturb: Vec<(i64, usize, bool)>,
    /// The pickups counted from the take, where a run counts them (run.rs)
    pub leads: Option<Leads>,
    /// The transfers the run's history records, where a run counts them (run.rs)
    pub transfers: Option<Transfers>,
    /// The state transitions the run's history records, where the run asks for them (states.rs)
    pub states: Option<crate::states::States>,
    /// What the lanes verdict reads of a run of the copies, where the run asks for it (copies_record.rs)
    pub copies_record: Option<Box<crate::copies_record::CopiesRecord>>,
    /// What the lane check's run of one copy alone reads, where the run asks for it (drops_record.rs)
    pub drops_record: Option<Box<crate::drops_record::DropsRecord>>,
    pub timetable: Option<Vec<crate::timetable::Record>>,
    /// The wake list's due ticks (a cache, not state)
    pub wakes: WakeTable,
}

impl World {
    /// Every control and status may have changed outside the tick (a swap, a reset of the clocks): every inserter is due
    /// at the next tick. Called wherever the run writes a control.
    pub fn controls_changed(&mut self) {
        self.wakes.due.clear();
        self.machines_changed();
    }

    /// A machine or a container may have changed outside the tick other than by an inventory's write (a gate of a
    /// container): every machine wakes. Called wherever the run writes one so.
    pub fn machines_changed(&mut self) {
        self.wakes.machines.clear();
        self.wakes.crafting.clear();
    }

    /// The write counts machine `m`'s visit reads (`MachineSeal`)
    fn seal_of(&self, m: usize) -> MachineSeal {
        let a = &self.machines[m];
        let target = match &a.target {
            Some(Target::Machine { machine, .. }) => [self.machines[*machine].inventory.writes, self.machines[*machine].self_inventory.writes],
            Some(Target::Container { container }) => [self.containers[*container].inventory.writes, 0],
            None => [0, 0],
        };
        MachineSeal { own: [a.inventory.writes, a.self_inventory.writes, a.fuel_inventory.writes], target }
    }

    /// The table sized to the inserters, every one due, where it is not
    fn wakes_ready(&mut self) {
        if self.wakes.due.len() != self.inserters.len() {
            self.wakes.due.clear();
            self.wakes.due.resize(self.inserters.len(), i64::MIN);
            self.wakes.min_due = i64::MIN;
        }
    }

    /// After the tick's last reader of the table: each inserter due now gets its next due tick
    fn reschedule_wakes(&mut self) {
        let now = self.tick;
        let mut min = i64::MAX;
        for (due, ins) in self.wakes.due.iter_mut().zip(self.inserters.iter_mut()) {
            if *due <= now {
                *due = next_due(&mut ins.control, now);
            }
            min = min.min(*due);
        }
        self.wakes.min_due = min;
    }

    /// `hand.drop.roomForStack?.()` of inserter `i` asked between ticks (the stock recorder's `drop_room`): none where it
    /// drops on no belt; on a belt it brings the lane's traffic up to the tick that stands
    pub fn drop_room_for_stack(&mut self, i: usize) -> Option<bool> {
        let World { inserters, machines, containers, sched, tick, belts, .. } = self;
        let mut env = Env { machines, containers, belts, sched, rule_read: None, tick: *tick };
        drop_room_for_stack(&inserters[i], &mut env)
    }

    /// SharedLane.closeEntry / openEntry for the schedule's entries of the tick that stands
    pub fn apply_disturbances(&mut self) {
        for &(tick, lane, open) in &self.disturb {
            if tick != self.tick {
                continue;
            }
            let lane = &mut self.belts.shared_lanes[lane];
            if open {
                lane.open_entry(tick);
            } else {
                lane.close_entry(tick);
            }
        }
    }

    /// InserterScheduling.completeUpdate (nobody observes). `linesStill` and `roomForStack` advance lanes, so they are
    /// asked only where the TypeScript's conditions reach them, in its order.
    fn complete_update(&mut self, i: usize) {
        let World { inserters, machines, containers, sched, tick, belts, .. } = self;
        let ins = &mut inserters[i];
        let member = sched.member_of[i];
        let picked = sched.updating == Some(member) && ins.items_picked_up > sched.updating_pickups_before;
        sched.updating = None;
        if !ins.control.looks_ahead {
            return;
        }
        let mut env = Env { machines, containers, belts, sched, rule_read: None, tick: *tick };
        let reason = sleep_reason(ins, &env);
        let Some(reason) = reason else {
            env.sched.members[member].leaving = false;
            return;
        };
        // both read the machines only, which nothing above changed: asked only where a reason is given
        let takes_nothing = drop_takes_nothing(ins, &env);
        let waits_for_items = pickup_waits_for_items(ins, &env);
        // refusedOnMovingLines: an empty hand from a belt its machine refuses stays while a line it takes from moves
        if reason == SleepReason::DestinationRefused
            && env.sched.members[member].machine_source.is_none()
            && ins.held.is_none()
            && takes_nothing == Some(false)
            && pickup_lines_still(ins, &mut env) == Some(false)
        {
            env.sched.members[member].leaving = false;
            return;
        }
        let polling_sink = env.sched.members[member].polling_sink;
        let source = env.sched.members[member].machine_source;
        let leaves_now = !(env.sched.leaves_next_update && !env.sched.members[member].leaving);
        // the partial take's test of the drop (its only lane-moving ask here), before the list is touched
        if leaves_now && reason == SleepReason::SourceEmpty && source.is_some() && picked && polling_sink
            && drop_room_for_stack(ins, &mut env) != Some(true)
        {
            env.sched.members[member].leaving = false;
            return;
        }
        let sched = &mut *env.sched;
        if sched.leaves_next_update && !sched.members[member].leaving {
            let m = &sched.members[member];
            let waits_with = match reason {
                SleepReason::SourceEmpty => m.machine_source.is_some(),
                SleepReason::DestinationRefused => m.machine_sink.is_some(),
                SleepReason::ControlDisabled => true,
                SleepReason::DestinationFull => false,
            };
            if waits_with {
                sched.members[member].leaving = true;
            }
            return;
        }
        sched.members[member].leaving = false;
        let sink = sched.members[member].machine_sink;
        if reason == SleepReason::SourceEmpty && source.is_some() {
            // a partial take into a polled sink sleeps only with room for a stack at its drop (asked above)
            let list = if picked { WaitList::Both } else { WaitList::Source };
            sched.register_entry_of(member, list);
            sched.deactivate_node(member);
        } else if reason == SleepReason::DestinationRefused && sink.is_some() {
            let mut list = WaitList::Sink;
            if source.is_some() && ins.held.is_none() && takes_nothing == Some(false) {
                list = if waits_for_items == Some(true) { WaitList::Source } else { WaitList::Both };
            }
            sched.register_entry_of(member, list);
            sched.deactivate_node(member);
        } else if reason == SleepReason::ControlDisabled {
            sched.clear_entry(member);
            sched.deactivate_node(member);
        }
    }

    /// InserterScheduling.finishControls (nobody observes), on the wake list: only the members whose control is due can
    /// have an opening edge; the others are passed over as the loop passes over a member with no edge.
    /// Then each member due now gets its next due tick.
    fn finish_controls(&mut self) {
        self.wakes_ready();
        #[cfg(feature = "wakecount")]
        crate::wakecount::finish(self, self.wakes.min_due <= self.tick);
        #[cfg(feature = "wakecheck")]
        let full = self.opening_of(false);
        if self.wakes.min_due > self.tick {
            #[cfg(feature = "wakecheck")]
            assert!(full.is_none(), "tick {}: an opening edge while no control is due: {full:?}", self.tick);
            return;
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_OPENING);
        let opening = {
            self.opening_of(true)
        };
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_OTHER);
        #[cfg(feature = "wakecheck")]
        assert_eq!(full, opening, "tick {}: the wake list's opening edges differ from the full walk's", self.tick);
        if let Some(opening) = opening {
            for member in opening {
                self.sched.alarm_by(member, crate::scheduling::CAUSE_CONTROL_EDGE);
            }
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_DUE);
        self.reschedule_wakes();
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_OTHER);
    }

    /// finishControls' members to alarm, in order (None for none): over the members whose control is due (`due_only`),
    /// a clock answering from its kept stretches; or over every member, worked out without them (check mode)
    fn opening_of(&mut self, due_only: bool) -> Option<Vec<usize>> {
        let now = self.tick;
        let mut opening: Vec<usize> = Vec::new();
        let mut ordered = true;
        #[cfg(feature = "wakecount")]
        let mut visits = 0u64;
        let World { sched, wakes, inserters, .. } = self;
        for member in 0..sched.members.len() {
            let m = &sched.members[member];
            if due_only && wakes.due[m.inserter] > now {
                continue;
            }
            #[cfg(feature = "wakecount")]
            {
                visits += 1;
            }
            let control = &mut inserters[m.inserter].control;
            // observed, every member is stirred (`this.observing`): its Alarm changes nothing but is told
            let stirred = sched.events.is_some() || !sched.nodes[member].active || m.waits_on_anything() || m.leaving;
            let unordered = control.decider_build_order.is_none();
            if !stirred && (!ordered || !unordered) {
                continue;
            }
            let opens = control.looks_ahead
                && if due_only {
                    control.enabled_kept(now, 1) && !control.enabled_kept(now, 0)
                } else {
                    control.enabled_in(now, 1) && !control.enabled_in(now, 0)
                };
            if !opens {
                continue;
            }
            if unordered {
                ordered = false;
            }
            if stirred {
                opening.push(member);
            }
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::finish_visits(self, visits);
        if opening.is_empty() {
            return None;
        }
        if ordered {
            // a stable sort, ascending by decider build order (a - b in the TypeScript)
            let order = |member: &usize| self.inserters[self.sched.members[*member].inserter].control.decider_build_order.unwrap();
            opening.sort_by(|a, b| {
                let d = order(a) - order(b);
                if d < 0.0 {
                    std::cmp::Ordering::Less
                } else if d > 0.0 {
                    std::cmp::Ordering::Greater
                } else {
                    std::cmp::Ordering::Equal
                }
            });
        }
        Some(opening)
    }

    /// tick-phases.ts runTick: tick + 1, the update list (phase rule, phase step, completeUpdate), every inserter's
    /// Wakes in the World's order, the machines in config order, then finishControls (no after-inserters hooks). The
    /// drills first, in their order (runDrills): control rule, then mining, then their tick observers (the state history's
    /// trackers, where the run asks for transitions).
    pub fn run_tick(&mut self) -> Result<(), String> {
        self.tick += 1;
        {
            for d in 0..self.drills.len() {
                self.run_drill(d)?;
            }
        }
        {
            self.sched.begin_updates();
        }
        loop {
            let next = {
                self.sched.next_update_node()
            };
            let Some(member) = next else { break };
            let i = self.sched.members[member].inserter;
            let status_before = self.inserters[i].status;
            #[cfg(feature = "wakecount")]
            let counted = (self.inserters[i].phase, self.inserters[i].items_picked_up, self.inserters[i].items_dropped);
            #[cfg(feature = "wakecount")]
            let snapshot = (self.inserters[i].clone(), self.sched.members[member].clone(), self.sched.nodes[member].clone());
            #[cfg(feature = "wakecount")]
            let mid_swing = self.inserters[i].phase == InserterPhase::Swing
                && self.inserters[i].swing_entered_tick.is_some_and(|e| self.tick - e < self.inserters[i].swing_ticks);
            #[cfg(feature = "wakecount")]
            crate::wakecount::site(crate::wakecount::SITE_RULE);
            self.sched.updating = Some(member);
            self.sched.updating_pickups_before = self.inserters[i].items_picked_up;
            // a hand mid-swing before its end tick, with no swap to clear and not leaving, writes nothing in its update
            // but the two fields above: its rule stays (no status, no observer), its step has nothing to do in a swing,
            // and completeUpdate gives no reason to sleep in a swing; it ends with nothing updating
            let passes = {
                let a = &self.inserters[i];
                a.phase == InserterPhase::Swing
                    && !a.after_swap
                    && !self.sched.members[member].leaving
                    && a.swing_entered_tick.is_some_and(|e| self.tick - e < a.swing_ticks)
            };
            #[cfg(not(feature = "wakecheck"))]
            if passes {
                #[cfg(feature = "wakecount")]
                crate::wakecount::passed_over();
                self.sched.updating = None;
                continue;
            }
            // check mode runs the whole update and asks that it wrote nothing
            #[cfg(feature = "wakecheck")]
            let passed = passes.then(|| (self.inserters[i].clone(), self.sched.members[member].clone(), self.sched.nodes[member].clone()));
            {
                let World { inserters, machines, containers, sched, tick, belts, leads, transfers, states, .. } = self;
                let mut env = Env { machines, containers, belts, sched, rule_read: None, tick: *tick };
                let read = std::cell::Cell::new(0);
                env.rule_read = self.timetable.as_ref().map(|_| &read);
                let told = phase_rule(&mut inserters[i], &mut env);
                env.rule_read = None;
                if let Some(records) = &mut self.timetable { records[i].read = read.get(); }
                if let Some(t) = told {
                    // the transfer tracker, which asks the pickup lead (inserter-transfer-tracker.ts 43-50)
                    let lead = leads.as_mut().map_or(0, |leads| leads.told(i, t, *tick));
                    if let Some(transfers) = transfers.as_mut() {
                        transfers.told(i, t, *tick, lead);
                    }
                    // the state transition tracker, added after it; the reason is made only while the history records
                    if let Some(states) = states.as_mut().filter(|s| s.recording) {
                        match hand_reason(&inserters[i], &env, t) {
                            Some(reason) => states.inserter_changed(i, *tick, t.from, t.to, reason),
                            None => states.unexplained(i, *tick, t.from, t.to),
                        }
                    }
                }
                #[cfg(feature = "wakecount")]
                crate::wakecount::site(crate::wakecount::SITE_STEP);
                phase_step(&mut inserters[i], &mut env)?;
            }
            {
                #[cfg(feature = "wakecount")]
                crate::wakecount::site(crate::wakecount::SITE_COMPLETE);
                self.complete_update(i);
            }
            #[cfg(feature = "wakecheck")]
            if let Some(before) = passed {
                assert!(
                    self.inserters[i] == before.0
                        && self.sched.members[member] == before.1
                        && self.sched.nodes[member] == before.2
                        && self.sched.updating.is_none(),
                    "tick {}: inserter {i}, passed over mid-swing, wrote in its update",
                    self.tick
                );
            }
            #[cfg(feature = "wakecount")]
            {
                crate::wakecount::site(crate::wakecount::SITE_OTHER);
                let a = &self.inserters[i];
                let idle = a.phase == counted.0 && a.items_picked_up == counted.1 && a.items_dropped == counted.2;
                crate::wakecount::update(self, idle, counted.0 as u8);
                let control = match &snapshot.0.control.kind {
                    ControlKind::Clock { .. } | ControlKind::FloatClock(_) if snapshot.0.control.is_game_clock && snapshot.0.control.looks_ahead => 0,
                    ControlKind::Clock { .. } | ControlKind::FloatClock(_) => 1,
                    ControlKind::Always => 2,
                    ControlKind::Never => 3,
                    ControlKind::Latch { .. } => 4,
                    ControlKind::Planned(_) => 5,
                };
                let same = *a == snapshot.0 && self.sched.members[member] == snapshot.1 && self.sched.nodes[member] == snapshot.2;
                let wrote = if a.phase != counted.0 {
                    1
                } else if !same {
                    2
                } else if mid_swing {
                    3
                } else {
                    0
                };
                crate::wakecount::update_class(counted.0 as u8, control, wrote);
            }
            // a change of status can change what its Wakes write only where it enters or leaves
            // DISABLED under a control that is no look-ahead clock of the game (`shown_enabled` reads the status only so;
            // the opening edge never): due now there, and the due tick it has stays good elsewhere
            if self.inserters[i].status != status_before && self.wakes.due.len() == self.inserters.len() {
                let (a, c) = (&self.inserters[i], &self.inserters[i].control);
                let shown = (a.status == InserterPhase::Disabled) != (status_before == InserterPhase::Disabled) && !(c.looks_ahead && c.is_game_clock);
                #[cfg(feature = "wakecount")]
                crate::wakecount::status_mark(self, self.wakes.due[i] > self.tick, shown);
                if shown {
                    self.wakes.due[i] = self.tick;
                    self.wakes.min_due = self.wakes.min_due.min(self.tick);
                }
            }
        }
        {
            self.sched.end_updates();
        }
        self.wakes_ready();
        let game_states = self.states.as_ref().is_some_and(|s| s.game_states);
        if game_states {
            for k in 0..self.world_inserter_order.len() {
                let i = self.world_inserter_order[k];
                // the tick observers (the game's state, `FactorioStateTracker`), then the Wakes
                let state = shown_state(&self.inserters[i], &self.machines, &self.containers, None);
                self.states.as_mut().expect("states").inserter_state(i, self.tick, state);
                inserter_end_of_tick(&mut self.inserters[i], self.tick);
            }
        } else {
            // the Wakes on the wake list: only an inserter whose control or status is due can show another answer
            #[cfg(feature = "wakecount")]
            crate::wakecount::wakes(self);
            #[cfg(feature = "wakecount")]
            crate::wakecount::site(crate::wakecount::SITE_WAKES);
            if self.wakes.min_due <= self.tick {
                for k in 0..self.world_inserter_order.len() {
                    let i = self.world_inserter_order[k];
                    if self.wakes.due[i] <= self.tick {
                        #[cfg(feature = "wakecount")]
                        crate::wakecount::wakes_visit(self);
                        inserter_end_of_tick(&mut self.inserters[i], self.tick);
                    }
                }
            }
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::site(crate::wakecount::SITE_OTHER);
        #[cfg(feature = "wakecheck")]
        for &i in &self.world_inserter_order {
            let full = shown_enabled_unkept(&self.inserters[i], self.tick);
            assert_eq!(self.inserters[i].enabled, full, "tick {}: inserter {i}'s Wakes would have changed while asleep", self.tick);
        }
        // the context's `after_inserters` (the lanes verdict's recorders), where the run asks for them
        if let Some(mut record) = self.copies_record.take() {
            record.tick(self);
            self.copies_record = Some(record);
        }
        if let Some(records) = &mut self.timetable {
            for (record, hand) in records.iter_mut().zip(&self.inserters) { record.tick(hand, self.tick); }
        }
        if let Some(mut record) = self.drops_record.take() {
            record.tick(self);
            self.drops_record = Some(record);
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::machines(self);
        if self.wakes.machines.len() != self.machines.len() || self.wakes.crafting.len() != self.machines.len() {
            self.wakes.machines.clear();
            self.wakes.machines.resize(self.machines.len(), None);
            self.wakes.crafting.clear();
            self.wakes.crafting.resize(self.machines.len(), None);
        }
        for m in 0..self.machines.len() {
            if self.machines[m].status == MachineStatus::Working {
                // a working machine whose inventories and target's were not written since its last visit, which ended
                // working: a craft going on through the tick takes the lean step
                if self.wakes.crafting[m] == Some(self.seal_of(m)) && self.machines[m].window_opening_take_decider.is_none() {
                    #[cfg(not(feature = "wakecheck"))]
                    if self.machines[m].lean_step() {
                        #[cfg(feature = "wakecount")]
                        crate::wakecount::machine_lean(self, true);
                        self.machine_observed(m);
                        continue;
                    }
                    // check mode: the lean step on a copy, the whole visit for real; both must leave the machine alike
                    #[cfg(feature = "wakecheck")]
                    {
                        let mut lean = self.machines[m].clone();
                        if lean.lean_step() {
                            self.run_machine(m)?;
                            assert!(self.machines[m] == lean, "tick {}: machine {m}'s lean step differs from its visit", self.tick);
                            continue;
                        }
                    }
                }
                #[cfg(feature = "wakecount")]
                crate::wakecount::machine_lean(self, false);
                // a working machine does not sleep after this visit (it would have to stay not working): no sleep seal
                #[cfg(not(feature = "wakecount"))]
                {
                    self.run_machine(m)?;
                    self.wakes.crafting[m] = (self.machines[m].status == MachineStatus::Working).then(|| self.seal_of(m));
                    continue;
                }
            }
            let seal = self.seal_of(m);
            if self.wakes.machines[m] == Some(seal) && self.machines[m].window_opening_take_decider.is_none() {
                // asleep: its visit would write nothing; what watches it each tick still does
                #[cfg(not(feature = "wakecheck"))]
                {
                    self.machine_observed(m);
                    continue;
                }
                #[cfg(feature = "wakecheck")]
                {
                    let before = self.machine_and_target(m);
                    self.run_machine(m)?;
                    assert!(self.machine_and_target(m) == before, "tick {}: machine {m}'s visit wrote while asleep", self.tick);
                    continue;
                }
            }
            let marks = self.visit_marks(m);
            #[cfg(feature = "wakecount")]
            let before = (self.machines[m].status, self.machines[m].results_placed, self.machines[m].craft_count);
            #[cfg(feature = "wakecount")]
            let still_before = self.machine_and_target(m);
            self.run_machine(m)?;
            #[cfg(feature = "wakecount")]
            {
                let a = &self.machines[m];
                let idle = a.status == before.0 && a.status != MachineStatus::Working && a.results_placed == before.1 && a.craft_count == before.2;
                crate::wakecount::machine_visit(self, idle);
                if self.machine_and_target(m) == still_before {
                    crate::wakecount::machine_still(self);
                }
            }
            // it sleeps where this visit wrote nothing: not working, no inventory of its own or of its target written,
            // nothing else a visit of a machine not working can write changed
            let still = self.machines[m].status != MachineStatus::Working && self.seal_of(m) == seal && self.visit_marks(m) == marks;
            self.wakes.machines[m] = still.then_some(seal);
            self.wakes.crafting[m] = (self.machines[m].status == MachineStatus::Working).then(|| self.seal_of(m));
        }
        self.finish_controls();
        Ok(())
    }

    /// What a visit of a machine not working can write other than an inventory (the status; held products, finished
    /// products, the bonus bar, crafted and placed totals; its Wakes), f64 by their bits
    fn visit_marks(&self, m: usize) -> ([u64; 5], i64, i64, i64, MachineStatus, [bool; 4]) {
        let a = &self.machines[m];
        (
            [a.pending_output.to_bits(), a.bonus_progress.to_bits(), a.total_crafted.to_bits(), a.results_placed.to_bits(), a.carry.first().map_or(0, |c| c.to_bits())],
            a.products_finished,
            a.crafts_seen,
            a.starts_seen,
            a.status,
            [a.finished_craft_in_last_tick, a.started_craft_in_last_tick, a.output_blocked_after_last_tick, a.window_opening_take_decider.is_some()],
        )
    }

    /// A copy of the machine and of its result target (measuring and checking builds: whether a visit wrote anything)
    #[cfg(any(feature = "wakecount", feature = "wakecheck"))]
    fn machine_and_target(&self, m: usize) -> (Machine, Option<Machine>, Option<Container>) {
        let machine = self.machines[m].clone();
        match &machine.target {
            Some(Target::Machine { machine: t, .. }) => (machine.clone(), Some(self.machines[*t].clone()), None),
            Some(Target::Container { container }) => (machine.clone(), None, Some(self.containers[*container].clone())),
            None => (machine, None, None),
        }
    }

    /// tick-phases.ts runMachines for one machine: place, held products to the output, status rule, status step, place
    /// again (so a tick's crafts reach the target in that tick), the Wakes
    pub(crate) fn run_machine(&mut self, m: usize) -> Result<(), String> {
        self.place(m)?;
        let from = self.machines[m].status;
        let to = self.machines[m].status_change(&mut self.sched);
        if to != from {
            // the state transition tracker, told between the status rule and its step; the reason only while recording
            if let Some(states) = self.states.as_mut().filter(|s| s.recording) {
                let target = match &self.machines[m].target {
                    Some(Target::Machine { machine, .. }) => Some((true, *machine)),
                    Some(Target::Container { container }) => Some((false, *container)),
                    None => None,
                };
                states.machine_changed(m, self.tick, from as u8, to as u8, self.machines[m].reason_of(from, to, target));
            }
        }
        self.machines[m].status_step(&mut self.sched);
        self.place(m)?;
        self.machines[m].wakes_end_of_tick();
        self.machine_observed(m);
        Ok(())
    }

    /// A machine's tick observers, after its Wakes: the pickups counted from the take, the game's state of it (where
    /// tracked). They run for a sleeping machine too.
    fn machine_observed(&mut self, m: usize) {
        if let Some(leads) = self.leads.as_mut() {
            leads.end_of_tick(m, self.machines[m].output_blocked_after_last_tick, self.tick);
        }
        if let Some(states) = self.states.as_mut().filter(|s| s.game_states) {
            states.machine_state(m, self.tick, crate::states::machine_game_state(self.machines[m].status as u8));
        }
    }

    /// runDrills for one drill at the tick that stands: control rule, then mining, then its tick observers
    pub(crate) fn run_drill(&mut self, d: usize) -> Result<(), String> {
        let changed = self.drills[d].tick(&mut self.machines, &mut self.containers, self.tick)?;
        if let Some((from, to)) = changed {
            self.drill_changed(d, from, to);
        }
        self.drill_observed(d);
        Ok(())
    }

    /// A drill's change of status in its control rule, before it drops or mines (same-tick rule 17): what watches it is
    /// told here (the state transition tracker, while the history records)
    fn drill_changed(&mut self, d: usize, from: u8, to: u8) {
        // the transfer tracker of a drill into a machine first (added first), then the state transition tracker
        if let Some(transfers) = self.transfers.as_mut() {
            transfers.drill_told(d, self.drills[d].item, from, to, self.tick);
        }
        if let Some(states) = self.states.as_mut().filter(|s| s.recording) {
            states.drill_changed(d, self.tick, from, to);
        }
    }

    /// A drill's tick observers, after its mining: the game's state of it (`DrillStateTracker`), where tracked
    fn drill_observed(&mut self, d: usize) {
        let Some(states) = self.states.as_mut().filter(|s| s.game_states) else { return };
        let drill = &self.drills[d];
        // `Placement.blocked`: it holds an item its target takes less of than it holds
        let waiting = drill.held.get(drill.item);
        let blocked = waiting > 0.0 && placer_accepts(&drill.target, 0, drill.item, waiting, &self.machines, &self.containers) < waiting;
        let shown = if blocked { crate::states::GAME_WAITING_FOR_SPACE } else { crate::states::GAME_WORKING };
        states.drill_tick(d, self.tick, drill.status == DRILL_DISABLED_BY_CONTROL_BEHAVIOR, shown);
    }

    /// Placement.place: each result waiting in the machine's output into its target, as far as the target takes it from
    /// a placer (MachinePlacementPort: an ingredient up to its stop; a container: as far as it has room). The take goes
    /// through the output port (it tells the machine's input subscribers); the put into the target tells nobody.
    fn place(&mut self, m: usize) -> Result<(), String> {
        if self.machines[m].target.is_none() { return Ok(()) }
        for k in 0..self.machines[m].results.len() {
            let item = self.machines[m].results[k].0;
            let waiting = self.machines[m].inventory.get(item);
            if waiting <= 0.0 {
                continue;
            }
            let target = self.machines[m].target.as_ref().unwrap();
            let amount = placer_accepts(target, k, item, waiting, &self.machines, &self.containers);
            if amount > 0.0 {
                if let Target::Container { container } = target {
                    self.containers[*container].check_insert(item, amount)?;
                }
                let target = self.machines[m].target.take().unwrap();
                self.machines[m].take_output(item, amount, &mut self.sched);
                let put = placer_insert(&target, k, item, amount, &mut self.machines, &mut self.containers);
                self.machines[m].target = Some(target);
                put?;
                self.machines[m].results_placed += amount;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    mod physical_slots;

    pub(super) fn game_clock(window_cycle_ticks: i64, starts: Vec<i64>, ends: Vec<i64>, offset: i64) -> Control {
        Control {
            is_game_clock: true,
            looks_ahead: true,
            decider_build_order: None,
            kind: ControlKind::Clock { window_cycle_ticks, scale: 1, starts, ends, offset, dark_until: 0, memo: ClockMemo::default() },
        }
    }

    fn fixture_world(config: serde_json::Value) -> World {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        let config = config_of_value(config).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let radius = RadiusTable::parse(include_str!("../../../../data/pickup-radius.json")).unwrap();
        world_of(&build_of(&config, &data).unwrap(), &data, &radius, false).unwrap().0
    }

    pub(crate) fn belt_machine(recipe: &str, stack_size: u8) -> World {
        fixture_world(serde_json::json!({
            "setpoint":{"item":recipe,"items_per_second":1,"copies":1},
            "machines":[{"id":1,"recipe":recipe,"crafting_speed":1,"productivity":0}],
            "belts":[{"id":1,"type":"turbo-transport-belt","flow_direction":4,
                      "lanes":[{"ingredient":"iron-plate","stack_size":4,"lane_end":{"kind":"dead_end"}}]},
                     {"id":2,"type":"turbo-transport-belt","flow_direction":4,
                      "lanes":[{"ingredient":recipe,"stack_size":4}]}],
            "inserters":[{"id":1,"source":{"type":"belt","id":1,"pickup_length":1},"sink":{"type":"machine","id":1},
                          "stack_size":stack_size,"filters":["iron-plate"]},
                         {"id":2,"source":{"type":"machine","id":1},"sink":{"type":"belt","id":2},
                          "stack_size":16,"filters":[recipe]}]
        }))
    }

    #[test]
    fn swapping_control_mid_pickup_retains_the_hand_arm_and_lane_stock() {
        let raw = include_str!("../../../../../clock-generator/tests/game/mechanics/belt-pickup/fixtures/different-items/config.json");
        let mut config: serde_json::Value = serde_json::from_str(raw).unwrap();
        config.as_object_mut().unwrap().remove("format"); // the file loader strips the envelope field
        let mut w = fixture_world(config);
        let k = w.inserters.iter().position(|ins| ins.from_belt).unwrap();
        while w.tick < 600 && (w.inserters[k].status != InserterPhase::Pickup || w.inserters[k].held.is_none()) { w.run_tick().unwrap(); }
        let ins = &mut w.inserters[k];
        assert_eq!(ins.status, InserterPhase::Pickup);
        let held = ins.held.expect("a hand in pickup");
        let arm = ins.arm.as_ref().expect("the pickup arm");
        let position = (arm.extension, arm.radius, arm.last_move_tick);
        let Pickup::Belt {stocks, ..} = &ins.pickup else { unreachable!() };
        let lanes = stocks.clone();
        let before: Vec<_> = lanes.iter().map(|&s| w.belts.stocks[s].moving_snapshot(w.tick)).collect();
        ins.pickup_ticks = 3;
        ins.window_opened = true;
        ins.ticks_in_pickup = 4;
        ins.belt_grab_decided = false;
        ins.drop_ticks = 5;
        ins.saw_sink_blocked = true;
        ins.window_opens = true;
        ins.swing_entered_tick = Some(7);
        ins.swing_from = Some(InserterPhase::Pickup);
        crate::run::use_control(ins, Control::always(), false);
        assert_eq!((ins.phase, ins.status, ins.held), (InserterPhase::Idle, InserterPhase::Pickup, Some(held)));
        assert!(ins.after_swap && ins.belt_grab_decided);
        assert_eq!((ins.pickup_ticks, ins.ticks_in_pickup, ins.drop_ticks), (0,0,0));
        assert!(!ins.window_opened && !ins.saw_sink_blocked && !ins.window_opens);
        assert_eq!((ins.swing_entered_tick, ins.swing_from), (None,None));
        let arm = ins.arm.as_ref().unwrap();
        assert_eq!((arm.extension, arm.radius, arm.last_move_tick), position);
        let Pickup::Belt {stocks, ..} = &ins.pickup else { unreachable!() };
        assert_eq!(stocks, &lanes);
        assert_eq!(stocks.iter().map(|&s| w.belts.stocks[s].moving_snapshot(w.tick)).collect::<Vec<_>>(), before);
    }

    /// The 2.1.21 machine-unblock cases from hand.test.ts. Each call asks the idle rule again, keeping its
    /// scratch as in the original observation: the preceding machine tick and the earlier taker's update
    /// are supplied explicitly, so neither a subsequent phase nor an extra world tick moves the observation.
    pub(super) fn clearing_a_machine(from_belt: bool) -> World {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        use serde_json::json;
        let config = config_of_value(json!({
            "setpoint": {"item":"transport-belt","items_per_second":1,"copies":1},
            "machines":[{"id":1,"recipe":"iron-gear-wheel","crafting_speed":1,"productivity":0},
                        {"id":2,"recipe":"transport-belt","crafting_speed":1,"productivity":0}],
            "belts":[{"id":1,"type":"turbo-transport-belt","flow_direction":4,
                "lanes":[{"ingredient":"iron-plate","stack_size":4,"lane_end":{"kind":"dead_end"}}]}],
            "inserters":[{"id":1,"source":{"type": if from_belt {"belt"} else {"machine"},"id":1},
                "sink":{"type":"machine","id":2},"stack_size":16,"filters":["iron-gear-wheel"]}]
        })).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let radius = RadiusTable::parse(include_str!("../../../../data/pickup-radius.json")).unwrap();
        let build = build_of(&config, &data).unwrap();
        let mut w = world_of(&build, &data, &radius, false).unwrap().0;
        let gear = w.machines[0].output_item;
        w.machines[0].inventory.set(gear, 50.0);
        w.inserters[0].notification_scheduling = false;
        w
    }

    /// The wake list's write count: every add, set and remove counts one, whatever it writes; a
    /// constant inventory's writes count none
    #[test]
    fn every_write_of_an_inventory_is_counted() {
        let mut a = Inventory { records: vec![], constant: false, writes: 0 };
        a.add(0, 2.0);
        a.add(0, 0.0);
        a.set(1, 0.0);
        a.remove(0, 0.0);
        a.remove(0, 2.0);
        assert_eq!(a.writes, 5);
        let mut c = Inventory { records: vec![(0, 5.0)], constant: true, writes: 0 };
        c.add(0, 1.0);
        c.set(0, 1.0);
        c.remove(0, 1.0);
        assert_eq!((c.writes, c.get(0)), (0, 5.0));
    }

    /// A machine asleep: one short of its ingredients, after one visit that wrote nothing it sleeps (its seal is kept);
    /// a hand's write into its inventory wakes it, and its next visit starts the craft as the full walk does
    #[test]
    fn a_machine_sleeps_until_its_inventory_is_written() {
        let mut m = gear_machine(1.0, 0.0);
        m.inventory.set(0, 1.0);
        let mut world = world_of(vec![m], vec![]);
        world.run_tick().unwrap();
        world.run_tick().unwrap();
        assert!(world.wakes.machines[0].is_some(), "a machine short of its ingredients sleeps");
        assert_eq!(world.machines[0].status, MachineStatus::ItemIngredientShortage);
        world.run_tick().unwrap();
        assert_eq!(world.machines[0].status, MachineStatus::ItemIngredientShortage);
        world.machines[0].inventory.add(0, 1.0);
        world.run_tick().unwrap();
        assert_eq!(world.machines[0].status, MachineStatus::Working);
        assert!(world.wakes.machines[0].is_none());
    }

    /// A run of the copies with no taker (the reference run of `judgedOnOutputBelt`, shared-lane-verdict.ts 1156):
    /// `copiesRunOf` reads its ticker's tick, the last tick run; `copyLaneTakes`' `last_tick`, the takers' latest, is 0
    #[test]
    fn a_copies_record_with_no_taker_keeps_the_runs_last_tick() {
        let mut world = world_of(vec![], vec![]);
        world.copies_record = Some(Box::new(crate::copies_record::CopiesRecord::ticker_only()));
        for _ in 0..7 {
            world.run_tick().unwrap();
        }
        let value = world.copies_record.take().unwrap().value(&world.items);
        assert_eq!((value["last_tick"].as_i64(), value["run_last_tick"].as_i64()), (Some(0), Some(7)));
        assert_eq!(world.tick, 7);
    }

    /// A world can be shared between threads: no cache in it needs a shared write
    #[test]
    fn a_world_can_be_shared_between_threads() {
        fn shared<T: Send + Sync>() {}
        shared::<World>();
    }

    pub(super) fn electric_machine() -> Machine {
        Machine {
            inventory: Inventory { records: vec![(1, 0.0), (0, 0.0), (2, 0.0)], constant: false, writes: 0 },
            fuel_inventory: Inventory { records: vec![], constant: false, writes: 0 },
            self_inventory: Inventory { records: vec![], constant: false, writes: 0 },
            seconds: 0.0, craft_count: 0, crafts_started: 0, total_crafted: 0.0, status: MachineStatus::ItemIngredientShortage,
            recipe_seconds: 10.0, crafting_speed: 90.372, powered_share: 1.0, burner: None,
            craft_needs: vec![CraftNeed { inventory: InvKind::Inventory, item: 1, required: 20.0 }, CraftNeed { inventory: InvKind::Inventory, item: 0, required: 2.0 }],
            craft_takes: vec![CraftNeed { inventory: InvKind::Inventory, item: 1, required: 20.0 }, CraftNeed { inventory: InvKind::Inventory, item: 0, required: 2.0 }],
            pending_output: 0.0, products_finished: 0, bonus_progress: 0.0, carry: vec![-1.0], output_item: 2, output_amount: 1.0,
            output_stack_size: 100.0, amount_per_bonus: 1.0, bonus_per_craft: 3.0, ingredients_blocked_at: 12.0,
            output_by_chance: None, places_results: false, discards_overflow: false, results: vec![(2, 100.0)], by_products: vec![],
            target: None, counts_own_output: false,
            inputs: vec![InputView { item: 1, limit: 240.0, self_kept: false }, InputView { item: 0, limit: 24.0, self_kept: false }],
            output_views: vec![(2, 12.0)], slots: vec![Slot::Ingredient(0), Slot::Ingredient(1)], slot_of: vec![(1, 0), (0, 1)], self_ingredients: vec![],
            output_blocked_after_last_tick: false, finished_craft_in_last_tick: false, started_craft_in_last_tick: false,
            window_opening_take_decider: None, crafts_seen: 0, starts_seen: 0, results_placed: 0.0,
            input_subscribers: vec![], output_subscribers: vec![],
        }
    }

    pub(super) fn no_scheduling() -> Scheduling {
        Scheduling::new(vec![], 0, 0, &[], 0, false, false)
    }

    // ---- mirrored from src/simulation/components/energy.test.ts ("BurnerEnergy") ----
    // a tick of work takes 1/120 MJ; a nutrient (item 3) is 2 MJ. The crafting's answers: a craft underway keeps the
    // machine working; with none underway and no ingredients it does not
    pub(super) const PER_TICK: f64 = 1.0 / 120.0;
    pub(super) const BUFFER_TICKS: f64 = 16.0 / 15.0;

    pub(super) fn burner_machine(nutrients: f64) -> Machine {
        let mut m = electric_machine();
        m.fuel_inventory.add(3, nutrients);
        m.burner = Some(Burner {
            energy_remaining_mj: 0.0, energy_buffer_mj: 0.0, fuel_taken: 0.0, fuel_put_in: 0.0, fuel_item: 3, fuel_value_mj: 2.0,
            energy_per_tick: PER_TICK, buffer_ticks: BUFFER_TICKS, fuel_limit: 2.0,
        });
        m
    }

    pub(super) fn keeps_working(m: &mut Machine, keeps: bool) {
        m.seconds = if keeps { 1.0 } else { 0.0 };
    }

    /// iron gear wheels: 2 plates a craft, 0.5 s (items 0 plate, 1 gear); the bar fed productivity / 100 a craft
    pub(super) fn gear_machine(crafting_speed: f64, productivity: f64) -> Machine {
        let mut m = electric_machine();
        m.inventory = Inventory { records: vec![(0, 0.0), (1, 0.0)], constant: false, writes: 0 };
        m.recipe_seconds = 0.5;
        m.crafting_speed = crafting_speed;
        m.craft_needs = vec![CraftNeed { inventory: InvKind::Inventory, item: 0, required: 2.0 }];
        m.craft_takes = m.craft_needs.clone();
        m.output_item = 1;
        m.bonus_per_craft = productivity / 100.0;
        m.inputs = vec![InputView { item: 0, limit: 4.0, self_kept: false }];
        m.output_views = vec![(1, 6.0)];
        m.slots = vec![Slot::Ingredient(0)];
        m.slot_of = vec![(0, 0)];
        m
    }

    // ---- mirrored from container-storage.test.ts and placement.test.ts ----

    pub(super) fn buffer_chest(capacity: f64) -> Container {
        Container { kind: ContainerKind::Single { item: 0, capacity }, inventory: Inventory { records: vec![(0, 0.0)], constant: false, writes: 0 }, withheld: vec![], refused: vec![] }
    }

    pub(super) fn slot_chest(slots: Vec<(Option<Item>, f64)>) -> Container {
        let mut chest = Container {
            kind: ContainerKind::Slots {
                slots: slots.iter().map(|&(item, count)| SlotCell { filter: SlotFilter::Free, item, count: SlotCell::count_of(count).unwrap() }).collect(),
                stack_sizes: vec![50, 50],
                put_in: vec![],
                gives: vec![],
            },
            inventory: Inventory { records: vec![], constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        };
        for (item, count) in slots {
            if let Some(item) = item {
                chest.inventory.add(item, count);
            }
        }
        chest
    }

    /// A machine places into a slot chest as far as its slots have room for the item (`SlotStorage.accepts`,
    /// slot-storage.ts 66-68): the room of the item, not of the chest
    #[test]
    fn places_into_a_slot_chest_by_the_room_of_its_slots() {
        let mut source = gear_machine(1.0, 0.0);
        source.inventory.add(1, 70.0);
        source.results = vec![(1, 50.0)];
        source.target = Some(Target::Container { container: 0 });
        let mut world = world_of(vec![source], vec![slot_chest(vec![(Some(1), 30.0), (None, 0.0)])]);
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(1), world.containers[0].inventory.get(1), world.machines[0].results_placed), (0.0, 100.0, 70.0));
        world.machines[0].inventory.add(1, 5.0);
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(1), world.machines[0].results_placed), (5.0, 70.0));
    }

    #[test]
    fn repeat_key_relations_keep_numeric_order_and_control_projections() {
        use std::hash::{DefaultHasher, Hash, Hasher};

        let relation = |mut a: World, mut b: World, fill: bool, equal: bool| {
            let mut left = Default::default();
            let mut right = Default::default();
            crate::keys::key_into(&mut a, fill, &mut left).unwrap();
            crate::keys::key_into(&mut b, fill, &mut right).unwrap();
            assert_eq!(left == right, equal);
            if equal {
                let (mut x, mut y) = (DefaultHasher::new(), DefaultHasher::new());
                left.hash(&mut x);
                right.hash(&mut y);
                assert_eq!(x.finish(), y.finish());
            }
        };
        let sample = |pending, bar, inventory, self_inventory| {
            let mut m = gear_machine(1.0, 0.0);
            m.pending_output = pending;
            m.bonus_progress = bar;
            m.inventory.records = inventory;
            m.self_inventory.records = self_inventory;
            world_of(vec![m], vec![])
        };
        let plain = |x| sample(x, 0.0, vec![], vec![]);
        relation(plain(-0.0), plain(0.0), true, true);
        relation(plain(f64::NAN), plain(f64::from_bits(0x7ff8_0000_0000_0031)), false, true);
        relation(plain(f64::NAN), plain(f64::INFINITY), false, false);
        relation(plain(f64::NEG_INFINITY), plain(f64::INFINITY), false, false);
        let quantity = |x| sample(0.0, 0.0, vec![(0, x)], vec![]);
        relation(quantity(f64::NEG_INFINITY), quantity(f64::NAN), false, true);
        relation(quantity(f64::INFINITY), quantity(f64::NEG_INFINITY), true, true);
        let bar = |x| sample(0.0, x, vec![], vec![]);
        relation(bar(0.0), bar(0.49e-9), false, true);
        relation(bar(0.0), bar(0.51e-9), false, false);
        let items = vec![(0, 0.0), (1, 9.0)];
        let reversed = vec![(1, 9.0), (0, 0.0)];
        let inventory = |v| sample(0.0, 0.0, v, vec![]);
        relation(inventory(items.clone()), inventory(reversed.clone()), false, true);
        relation(inventory(items.clone()), inventory(vec![(1, 9.0)]), false, false);
        let self_inventory = |v| sample(0.0, 0.0, vec![], v);
        relation(self_inventory(items), self_inventory(reversed), false, false);
        let controlled = |latched, span| {
            let mut world = belt_machine("iron-gear-wheel", 16);
            world.inserters[0].control.kind = ControlKind::Planned(vec![
                Node::All(vec![1, 4]), Node::Latched { latched, base: 2, release: 3 },
                Node::Fixed(true), Node::Fixed(false),
                Node::SpanBudget { items: 1.0, span_ticks: 1.0, slack: 0.0, span: Some(span), allowed: 0.0, start: 0 },
            ]);
            world
        };
        relation(controlled(false, 4.0), controlled(true, 244.0), true, true);
        relation(controlled(false, 4.0), controlled(true, 4.0), false, false);
        relation(controlled(false, 4.0), controlled(false, 244.0), false, false);
    }

    /// The key splits states the totals do not: two slot layouts of the same 60 items (slotKey), two carries of a
    /// machine otherwise alike; the same layout and carry give the same key
    #[test]
    fn the_key_holds_the_slot_layout_and_the_carry() {
        let key = |world: &mut World| {
            let mut out = Default::default();
            crate::keys::key_into(world, false, &mut out).unwrap();
            out
        };
        let mut a = world_of(vec![], vec![slot_chest(vec![(Some(0), 50.0), (Some(0), 10.0), (None, 0.0)])]);
        let mut b = world_of(vec![], vec![slot_chest(vec![(Some(0), 10.0), (Some(0), 50.0), (None, 0.0)])]);
        let mut c = world_of(vec![], vec![slot_chest(vec![(Some(0), 50.0), (Some(0), 10.0), (None, 0.0)])]);
        assert_eq!(a.containers[0].inventory.get(0), b.containers[0].inventory.get(0));
        assert_ne!(key(&mut a), key(&mut b));
        assert_eq!(key(&mut a), key(&mut c));
        let carrying = |carry: f64| {
            let mut m = gear_machine(1.0, 0.0);
            m.carry = vec![carry];
            world_of(vec![m], vec![])
        };
        assert_ne!(key(&mut carrying(0.25)), key(&mut carrying(0.5)));
        assert_eq!(key(&mut carrying(0.25)), key(&mut carrying(0.25)));
    }

    /// A rocket silo's key, as the TypeScript gives it: no slot and one emptied slot key alike (`slotKey` "" both, the totals `[["lithium",0]]`
    /// both); two emptied slots key apart from one ("|")
    #[test]
    fn a_silo_keys_no_slot_as_one_empty_slot() {
        let key = |world: &mut World| {
            let mut out = Default::default();
            crate::keys::key_into(world, false, &mut out).unwrap();
            out
        };
        let silo = || Container {
            kind: ContainerKind::Weight(crate::silo::WeightSlots {
                slots: vec![],
                stack_sizes: vec![50, 100],
                weights: vec![Some(2500.0 * 65536.0), Some(1000.0 * 65536.0)],
                lift: 1_000_000.0 * 65536.0,
                used: 0.0,
                put_in: vec![0, 1],
                gives: vec![0, 1],
                slot_cap: 0,
            }),
            inventory: Inventory { records: vec![(0, 0.0), (1, 0.0)], constant: false, writes: 0 },
            withheld: vec![],
            refused: vec![],
        };
        let mut new = world_of(vec![], vec![silo()]);
        let mut one_empty = world_of(vec![], vec![silo()]);
        one_empty.containers[0].insert(0, 10.0).unwrap();
        one_empty.containers[0].take(0, 10.0).unwrap();
        let mut two_empty = world_of(vec![], vec![silo()]);
        two_empty.containers[0].insert(1, 10.0).unwrap();
        two_empty.containers[0].insert(0, 10.0).unwrap();
        two_empty.containers[0].take(0, 10.0).unwrap();
        two_empty.containers[0].take(1, 10.0).unwrap();
        let ContainerKind::Weight(w) = &two_empty.containers[0].kind else { unreachable!() };
        assert_eq!(w.slots.len(), 2);
        assert_eq!(key(&mut new), key(&mut one_empty));
        assert_ne!(key(&mut one_empty), key(&mut two_empty));
    }

    fn world_of(machines: Vec<Machine>, containers: Vec<Container>) -> World {
        World {
            tick: 0, items: vec![], containers, machines, inserters: vec![], world_inserter_order: vec![], drills: vec![],
            sched: no_scheduling(), belts: Belts::default(), disturb: vec![], leads: None, transfers: None, states: None, copies_record: None,
            drops_record: None,
        timetable: None,
            wakes: WakeTable::default(),
        }
    }

    /// "places what waits at its source as far as the target accepts it, and counts what it placed": into a machine up to
    /// the stop; at the stop nothing more goes in
    #[test]
    fn ts_places_into_a_machine_up_to_the_stop() {
        let mut source = gear_machine(1.0, 0.0);
        source.inventory.add(1, 30.0);
        source.target = Some(Target::Machine { machine: 1, inputs: vec![Some((InvKind::Inventory, 64.0))] });
        source.results = vec![(1, 200.0)];
        let mut target = gear_machine(1.0, 0.0);
        target.inventory.add(1, 52.0);
        let mut world = world_of(vec![source, target], vec![]);
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(1), world.machines[1].inventory.get(1), world.machines[0].results_placed), (18.0, 64.0, 12.0));
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(1), world.machines[0].results_placed), (18.0, 12.0));
    }

    /// "places into a container through its drop port, each result in its order, as far as it has room"; "places nothing
    /// without a target"
    #[test]
    fn ts_places_into_a_container_as_far_as_it_has_room() {
        let mut source = gear_machine(1.0, 0.0);
        source.inventory.add(0, 7.0);
        source.results = vec![(0, 200.0), (1, 200.0)];
        source.target = Some(Target::Container { container: 0 });
        let mut world = world_of(vec![source], vec![buffer_chest(5.0)]);
        world.place(0).unwrap();
        assert_eq!((world.machines[0].inventory.get(0), world.containers[0].inventory.get(0), world.machines[0].results_placed), (2.0, 5.0, 5.0));
        world.machines[0].target = None;
        world.place(0).unwrap();
        assert_eq!(world.machines[0].inventory.get(0), 2.0);
    }

    #[test]
    fn the_output_block_stops_the_inserters_not_the_craft() {
        let mut m = electric_machine();
        m.inventory.add(2, 12.0);
        assert!(m.output_blocked());
        assert!(m.blocked_at(0) && m.blocked_at(1) && m.takes_nothing());
        m.inventory.add(1, 40.0);
        m.inventory.add(0, 4.0);
        assert_eq!(m.status_rule(), MachineStatus::Working);
    }
}
