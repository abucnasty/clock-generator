use crate::world::{Drill, Drop, Item, Pickup, Target, Transition, World, DRILL_DISABLED_BY_CONTROL_BEHAVIOR, DROP, IDLE, PICKUP, SWING, WAITING_FOR_SINK};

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

    pub(crate) fn warmup_clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::slice_bytes;
        slice_bytes(&self.lifted) + slice_bytes(&self.blocked) + slice_bytes(&self.sink)
    }

    /// `leadOf`: a hand from a belt entering its pickup after a wait at its machine, whose block was taken down in the tick
    /// before: the lead in ticks (1, else 0)
    pub(crate) fn told(&mut self, inserter: usize, t: Transition, tick: i64) -> i64 {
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
    pub(crate) fn end_of_tick(&mut self, machine: usize, now_blocked: bool, tick: i64) {
        if self.lifted[machine].is_none() {
            return;
        }
        if self.blocked[machine] && !now_blocked {
            self.lifted[machine] = Some(tick);
        }
        self.blocked[machine] = now_blocked;
    }
}

/// Output-only transfer counts kept for non-orbit repeat checks when full history recording is off.
#[derive(Debug, Clone)]
struct OutputTransferCounts {
    slot_of: Vec<Option<usize>>,
    recorded: Vec<f64>,
    seen: Vec<bool>,
    first_recorded: Vec<usize>,
    from_an_empty_pickup: bool,
}

impl OutputTransferCounts {
    fn new(inserters: usize, outputs: &[usize]) -> Self {
        let mut slot_of = vec![None; inserters];
        let mut count = 0;
        for &k in outputs {
            if slot_of[k].is_none() {
                slot_of[k] = Some(count);
                count += 1;
            }
        }
        Self {
            slot_of,
            recorded: vec![0.0; count],
            seen: vec![false; count],
            first_recorded: Vec::with_capacity(count),
            from_an_empty_pickup: false,
        }
    }

    fn clear(&mut self) {
        self.recorded.fill(0.0);
        self.seen.fill(false);
        self.first_recorded.clear();
        self.from_an_empty_pickup = false;
    }

    fn record(&mut self, inserter: usize, amount: Option<f64>, item: Option<Item>) {
        let Some(slot) = self.slot_of[inserter] else { return };
        match (amount, item) {
            (Some(amount), Some(_)) => {
                if !self.seen[slot] {
                    self.seen[slot] = true;
                    self.first_recorded.push(slot);
                }
                self.recorded[slot] += amount;
            }
            _ => self.from_an_empty_pickup = true,
        }
    }

    fn total(&self) -> f64 {
        self.first_recorded.iter().fold(0.0, |sum, &slot| sum + self.recorded[slot])
    }
}

/// Export-filler-only transfer log kept when full history recording is off.
#[derive(Debug, Clone)]
struct ExportTransferLog {
    slot_of: Vec<Option<usize>>,
    inserter_of: Vec<usize>,
    records: Vec<Vec<TransferRecord>>,
    seen: Vec<bool>,
    first_recorded: Vec<usize>,
    from_an_empty_pickup: bool,
}

impl ExportTransferLog {
    fn new(inserters: usize, fillers: &[usize]) -> Self {
        let mut slot_of = vec![None; inserters];
        let mut inserter_of = Vec::new();
        for &k in fillers {
            if slot_of[k].is_none() {
                slot_of[k] = Some(inserter_of.len());
                inserter_of.push(k);
            }
        }
        let count = inserter_of.len();
        Self {
            slot_of,
            inserter_of,
            records: vec![Vec::new(); count],
            seen: vec![false; count],
            first_recorded: Vec::with_capacity(count),
            from_an_empty_pickup: false,
        }
    }

    fn clear(&mut self) {
        for log in &mut self.records {
            log.clear();
        }
        self.seen.fill(false);
        self.first_recorded.clear();
        self.from_an_empty_pickup = false;
    }

    fn record(
        &mut self,
        inserter: usize,
        amount: Option<f64>,
        item: Option<Item>,
        last_pickup_tick: i64,
        now: i64,
        ticks_before_run: i64,
    ) {
        let Some(slot) = self.slot_of[inserter] else { return };
        match (amount, item) {
            (Some(amount), Some(item)) => {
                if !self.seen[slot] {
                    self.seen[slot] = true;
                    self.first_recorded.push(slot);
                }
                let before = last_pickup_tick > now;
                self.records[slot].push(TransferRecord {
                    item,
                    start: if before { 0 } else { last_pickup_tick },
                    end: now,
                    amount,
                    before_run: Some(before.then(|| last_pickup_tick - ticks_before_run)),
                });
            }
            _ => self.from_an_empty_pickup = true,
        }
    }

    fn records(&self, inserter: usize) -> &[TransferRecord] {
        self.slot_of.get(inserter).copied().flatten().map_or(&[], |slot| self.records[slot].as_slice())
    }

    fn history(&self) -> Vec<(usize, Vec<TransferRecord>)> {
        self.first_recorded.iter().map(|&slot| (self.inserter_of[slot], self.records[slot].clone())).collect()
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
    /// Output-only transfer counts kept when `recording` is false for a non-orbit repeat check
    output_counts: Option<OutputTransferCounts>,
    /// Export-filler-only transfer log kept when `recording` is false for export shortfall checks
    export_transfers: Option<ExportTransferLog>,
    /// The one item `output_total` counts, where an output inserter carries others too
    pub output_item: Option<Item>,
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
                Target::Container { .. } | Target::Belt { .. } => None,
            })
            .collect();
        Transfers { entered_pickup: vec![false; n], left_pickup_with: vec![None; n], recording: false, recorded: vec![0.0; n],
            first_recorded: Vec::new(), from_an_empty_pickup: vec![false; n], output_counts: None, export_transfers: None, output_item: None, entered_pickup_at: vec![0; n],
            left_pickup_item: vec![None; n], origin: 0, ticks_before_run: 0, log: None,
            drill_stop, drill_enabled_at: vec![None; world.drills.len()], drill_threw: false }
    }

    /// The entities the log holds: every inserter, then every drill
    pub fn entities(&self) -> usize {
        self.entered_pickup.len() + self.drill_stop.len()
    }

    pub(crate) fn warmup_clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::{nested_bytes, slice_bytes};
        let output_counts = self.output_counts.as_ref().map_or(0, |c| {
            slice_bytes(&c.slot_of) + slice_bytes(&c.recorded) + slice_bytes(&c.seen) + slice_bytes(&c.first_recorded)
        });
        let export_transfers = self.export_transfers.as_ref().map_or(0, |e| {
            slice_bytes(&e.slot_of) + slice_bytes(&e.inserter_of) + nested_bytes(&e.records)
                + slice_bytes(&e.seen) + slice_bytes(&e.first_recorded)
        });
        let log = self.log.as_deref().map_or(0, nested_bytes);
        slice_bytes(&self.entered_pickup)
            + slice_bytes(&self.left_pickup_with)
            + slice_bytes(&self.recorded)
            + slice_bytes(&self.first_recorded)
            + slice_bytes(&self.from_an_empty_pickup)
            + output_counts
            + export_transfers
            + slice_bytes(&self.entered_pickup_at)
            + slice_bytes(&self.left_pickup_item)
            + log
            + slice_bytes(&self.drill_stop)
            + slice_bytes(&self.drill_enabled_at)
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

    /// Configure output-only transfer counting for runs that skip full transfer histories.
    pub fn set_output_counts(&mut self, outputs: Option<&[usize]>) {
        self.output_counts = outputs
            .filter(|ids| !ids.is_empty())
            .map(|ids| OutputTransferCounts::new(self.entered_pickup.len(), ids));
    }

    /// Total recorded transfer amount of the target across `outputs`, in first-recorded order.
    pub fn output_total(&self, outputs: &[usize]) -> f64 {
        match &self.output_counts {
            Some(counts) => counts.total(),
            None => self.first_recorded.iter().filter(|k| outputs.contains(k)).fold(0.0, |sum, &k| sum + self.recorded[k]),
        }
    }

    /// Whether any inserter in `outputs` completed a transfer from an empty pickup.
    pub fn output_from_an_empty_pickup(&self, outputs: &[usize]) -> bool {
        match &self.output_counts {
            Some(counts) => counts.from_an_empty_pickup,
            None => outputs.iter().any(|&k| self.from_an_empty_pickup[k]),
        }
    }

    /// Configure export-filler transfer logging for runs that skip full transfer histories.
    pub fn set_export_fillers(&mut self, fillers: Option<&[usize]>) {
        self.export_transfers = fillers.map(|ids| ExportTransferLog::new(self.entered_pickup.len(), ids));
    }

    /// Transfer history for export shortfall checks: the export-filler log when histories are off, else the full log.
    pub fn export_history(&self) -> Option<Vec<(usize, Vec<TransferRecord>)>> {
        match &self.export_transfers {
            Some(exports) => Some(exports.history()),
            None => self.history(),
        }
    }

    /// Whether any tracked export filler completed a transfer from an empty pickup.
    pub fn export_from_an_empty_pickup(&self) -> bool {
        match &self.export_transfers {
            Some(exports) => exports.from_an_empty_pickup,
            None => self.from_an_empty_pickup.contains(&true),
        }
    }

    /// Recorded transfers of one export filler inserter (for orbit bin shortfall checks).
    pub fn export_records(&self, inserter: usize) -> Option<&[TransferRecord]> {
        match &self.export_transfers {
            Some(exports) => Some(exports.records(inserter)),
            None => self.log.as_ref().map(|log| log[inserter].as_slice()),
        }
    }

    /// `InventoryTransferHistory.clear`
    pub fn clear(&mut self) {
        self.recorded.iter_mut().for_each(|r| *r = 0.0);
        self.from_an_empty_pickup.iter_mut().for_each(|e| *e = false);
        self.first_recorded.clear();
        if let Some(counts) = &mut self.output_counts {
            counts.clear();
        }
        if let Some(exports) = &mut self.export_transfers {
            exports.clear();
        }
        if let Some(log) = &mut self.log {
            log.iter_mut().for_each(Vec::clear);
        }
    }

    /// `onStatusChange` at the World's tick `tick`, with the pickup lead `lead` (`leadOf`, 0 or 1): the slots of the
    /// phases left and entered written, and a transfer recorded where a swing ends in anything but the drop
    pub(crate) fn told(&mut self, inserter: usize, t: Transition, tick: i64, lead: i64) {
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
        if t.from != SWING || t.to == DROP || !entered_before {
            return;
        }
        if !self.recording {
            if let Some(counts) = &mut self.output_counts {
                let of_target = |item| self.output_item.is_none_or(|target| target == item);
                let amount = self.left_pickup_with[inserter].map(|n| if self.left_pickup_item[inserter].is_none_or(of_target) { n } else { 0.0 });
                counts.record(inserter, amount, self.left_pickup_item[inserter]);
            }
            if let Some(exports) = &mut self.export_transfers {
                exports.record(
                    inserter,
                    self.left_pickup_with[inserter],
                    self.left_pickup_item[inserter],
                    last_pickup_tick,
                    now,
                    self.ticks_before_run,
                );
            }
            return;
        }
        match (self.left_pickup_with[inserter], self.left_pickup_item[inserter]) {
            (Some(amount), Some(item)) => {
                if !self.first_recorded.contains(&inserter) {
                    self.first_recorded.push(inserter);
                }
                if self.output_item.is_none_or(|target| target == item) {
                    self.recorded[inserter] += amount;
                }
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

    /// What a transfer that starts during warm-up can carry into the observed span.
    pub(crate) fn warmup_key(&self, tick: i64, key: &mut Vec<u64>) {
        for i in 0..self.entered_pickup.len() {
            key.push(u64::from(self.entered_pickup[i]));
            if self.entered_pickup[i] {
                key.push((self.entered_pickup_at[i] + self.origin - tick) as u64);
            }
            key.push(self.left_pickup_item[i].map_or(u64::MAX, |item| item as u64));
            key.push(self.left_pickup_with[i].map_or(u64::MAX, f64::to_bits));
        }
    }

    pub(crate) fn skip_warmup_ticks(&mut self, ticks: i64) {
        for (at, entered) in self.entered_pickup_at.iter_mut().zip(&self.entered_pickup) {
            if *entered {
                *at += ticks;
            }
        }
    }

    /// The log in the history's Map order (the entities in the order of their first record: inserter `k` as `k`, drill
    /// `d` as `n + d`), where it was asked for
    pub fn history(&self) -> Option<Vec<(usize, Vec<TransferRecord>)>> {
        let log = self.log.as_ref()?;
        Some(self.first_recorded.iter().map(|&k| (k, log[k].clone())).collect())
    }
}
