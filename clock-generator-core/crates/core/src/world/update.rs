//! Visit order for one production tick. [`World::run_tick`] increments the tick, reads the drills'
//! controls, then walks the live inserter update list.
//! On an ordinary hand update, the phase rule runs first.
//! The timetable captures its control read when enabled. A reported transition goes to the selected
//! pickup-lead, transfer and state trackers, in that order, before the hand steps and completes its
//! scheduler update. Completion reads lane motion or drop room only when the sleep decision needs it.
//!
//! After the list, inserters in world order report display state and process wakes when game states
//! are recorded. Otherwise only due wakes run. Next come the enabled copies, timetable and drop
//! recorders, followed by machines in array order. Sleeping machines and those taking a lean step
//! still run their observers. The drills then drop and mine using their sampled controls.
//! The tick finishes controls. [`step`] applies scheduled disturbances after the world tick succeeds.
//!
//! The part request's `probe_tick` in `clock-generator-core/crates/core/src/session/part.rs` visits
//! machines if enabled, configured inserters in world order, then drills if enabled. It samples an active timeline last.

#[cfg(feature = "wakecount")]
use super::ControlKind;
use super::{
    Container, ContainerKind, DRILL_DISABLED_BY_CONTROL_BEHAVIOR, DRILL_WAITING_FOR_SPACE, Env, InserterPhase, Item, Machine, MachineStatus,
    SleepReason, Target, World, hand_reason, inserter_end_of_tick, next_due, phase_rule, phase_step,
    shown_state, sleep_reason,
};
use super::inserter::{container_wait, drop_room_for_stack, drop_takes_nothing, pickup_lines_still, pickup_waits_for_items};
use crate::fluid::timeline::Timeline;
#[cfg(feature = "wakecheck")]
use super::inserter::shown_enabled_unkept;
use crate::scheduling::WaitList;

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
    /// Per drill its control's answer, sampled before the inserters and used after the machines.
    drill_controls: Vec<bool>,
    /// `finish_controls`' list, empty between ticks: kept only for its memory
    opening: Vec<usize>,
}

impl WakeTable {
    pub(crate) fn continuation_clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::slice_bytes;
        slice_bytes(&self.due) + slice_bytes(&self.machines) + slice_bytes(&self.crafting)
            + slice_bytes(&self.drill_controls) + slice_bytes(&self.opening)
    }
}

/// What a machine's visit reads that others write: the write counts of its three inventories, and of its result
/// target's (a machine's inventory and self-kept ingredients, a container's inventory). Equal to a sleeper's seal, its
/// visit reads what it read when it wrote nothing, and writes nothing again.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MachineSeal {
    own: [u32; 3],
    target: [u32; 2],
}

/// `target.accepts(item, waiting, PLACER)` of a placer's target: a machine's port up to the input's stop (none for an item
/// it does not craft with), a container as far as it has room
pub(super) fn placer_accepts(target: &Target, k: usize, item: Item, waiting: f64, machines: &[Machine], containers: &[Container]) -> f64 {
    match target {
        Target::Machine { machine, inputs } => match inputs[k] {
            None => 0.0,
            Some((kind, stop)) => libm::fminimum(waiting, libm::fmaximum(0.0, stop - machines[*machine].inv(kind).get(item))),
        },
        // a slot storage by the room its slots have for the item
        Target::Container { container, trunk_only: true } => containers[*container].accepts_in_trunk(item, waiting),
        Target::Container { container, trunk_only: false } => containers[*container].accepts_item(item, waiting),
        Target::Belt { .. } => unreachable!("a belt offer uses the drill's lane"),
    }
}

/// `target.insert(item, amount)` of a placer's target: into the machine's input inventory bare (no notification), into a
/// container's storage
pub(super) fn placer_insert(target: &Target, k: usize, item: Item, amount: f64, machines: &mut [Machine], containers: &mut [Container], fluid_timeline: Option<&mut Timeline>) -> Result<(), String> {
    match target {
        Target::Machine { machine, inputs } => {
            let (kind, _) = inputs[k].expect("a placer input");
            machines[*machine].inv_mut(kind).add(item, amount);
            if let Some(timeline) = fluid_timeline {
                timeline.deliver(*machine);
            }
        }
        Target::Container { container, trunk_only: true } => containers[*container].insert_in_trunk(item, amount)?,
        Target::Container { container, trunk_only: false } => containers[*container].insert(item, amount)?,
        Target::Belt { .. } => unreachable!("a belt offer uses the drill's lane"),
    }
    Ok(())
}

/// Where a hand that waits for more items sleeps, at a machine and at a container alike: on the list of what it takes from,
/// and, where it took a part in this very update, on the list of what it puts into too
fn list_for_items(took_a_part: bool) -> WaitList {
    if took_a_part { WaitList::Both } else { WaitList::Source }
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

    /// A container was written outside the tick (a step, a gate that opens): who sleeps there is woken, for the next tick
    pub fn container_changed(&mut self, container: usize) {
        self.sched.items_came(container);
        self.sched.room_came(container);
    }

    /// The write counts machine `m`'s visit reads (`MachineSeal`)
    fn seal_of(&self, m: usize) -> MachineSeal {
        let a = &self.machines[m];
        let target = match &a.target {
            Some(Target::Machine { machine, .. }) => [self.machines[*machine].inventory.writes, self.machines[*machine].self_inventory.writes],
            Some(Target::Container { container, .. }) => [self.containers[*container].inventory.writes, 0],
            Some(Target::Belt { .. }) | None => [0, 0],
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

    /// Shown state, opening edges and the next due tick depend only on this
    /// inserter and its control. Read all three together before the machine
    /// pass. Only the choice of members to alarm depends on that pass.
    fn read_wakes(&mut self, game_states: bool) {
        let now = self.tick;
        self.wakes.opening.clear();
        #[cfg(feature = "wakecount")]
        crate::wakecount::finish(self, self.wakes.min_due <= now);
        if self.wakes.min_due > now {
            return;
        }
        let mut min = i64::MAX;
        #[cfg(feature = "wakecount")]
        let mut visits = 0;
        for i in 0..self.wakes.due.len() {
            let due = self.wakes.due[i];
            if due > now {
                min = min.min(due);
                continue;
            }
            if !game_states {
                #[cfg(feature = "wakecount")]
                {
                    crate::wakecount::site(crate::wakecount::SITE_WAKES);
                    crate::wakecount::wakes_visit(self);
                }
                inserter_end_of_tick(&mut self.inserters[i], now);
            }
            #[cfg(feature = "wakecount")]
            crate::wakecount::site(crate::wakecount::SITE_OPENING);
            let ins = &mut self.inserters[i];
            let c = &mut ins.control;
            let member = self.sched.member_of[i];
            if member != usize::MAX {
                #[cfg(feature = "wakecount")]
                { visits += 1; }
                // A look-ahead game clock shows exactly its answer at now + 1.
                if c.looks_ahead && (if c.is_game_clock { ins.enabled } else { c.enabled_kept(now, 1) })
                    && !c.enabled_kept(now, 0)
                {
                    self.wakes.opening.push(member);
                }
            }
            #[cfg(feature = "wakecount")]
            crate::wakecount::site(crate::wakecount::SITE_DUE);
            let next = next_due(c, now);
            self.wakes.due[i] = next;
            min = min.min(next);
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::finish_visits(self, visits);
        self.wakes.min_due = min;
    }

    /// `hand.drop.roomForStack?.()` of inserter `i` asked between ticks (the stock recorder's `drop_room`): none where it
    /// drops on no belt; on a belt it brings the lane's traffic up to the tick that stands
    pub fn drop_room_for_stack(&mut self, i: usize) -> Option<bool> {
        let World { inserters, machines, containers, sched, tick, belts, casting, .. } = self;
        let mut env = Env { machines, containers, belts, sched, casting: casting.as_mut(), rule_read: None, tick: *tick };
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
    fn complete_update(&mut self, i: usize, member: usize, stayed: bool) {
        let World { inserters, machines, containers, sched, tick, belts, casting, .. } = self;
        let ins = &mut inserters[i];
        let picked = sched.updating == Some(member) && ins.items_picked_up > sched.updating_pickups_before;
        sched.updating = None;
        // No opening edge wakes a hand whose control does not look ahead, so it sleeps only where its control has no say:
        // over a full container
        let over_sink = ins.phase == InserterPhase::Drop || ins.phase == InserterPhase::TargetFull;
        if !ins.control.looks_ahead && !over_sink {
            return;
        }
        let mut env = Env { machines, containers, belts, sched, casting: casting.as_mut(), rule_read: None, tick: *tick };
        let reason = sleep_reason(ins, &env, stayed);
        let Some(reason) = reason else {
            env.sched.members[member].leaving = false;
            return;
        };
        // A hand that waits at a container is in sleep until the next take or drop there
        let m = &env.sched.members[member];
        let at_container = match reason {
            SleepReason::DestinationFull | SleepReason::DestinationRefused if m.container_sink => Some(WaitList::Sink),
            // refused for its sink's sake: in sleep only where that sink wakes it
            SleepReason::SourceEmpty if m.container_source => container_wait(ins, &env).filter(|&list| list == WaitList::Source || m.machine_sink.is_some()),
            _ => None,
        };
        if let Some(list) = at_container {
            if env.sched.leaves_next_update && !env.sched.members[member].leaving {
                env.sched.members[member].leaving = true;
                return;
            }
            // only a machine it puts into has a list that can wake it there
            let list = if list == WaitList::Source && env.sched.members[member].machine_sink.is_some() { list_for_items(picked) } else { list };
            env.sched.members[member].leaving = false;
            env.sched.register_entry_of(member, list);
            env.sched.deactivate_node(member);
            return;
        }
        // refusedOnMovingLines: an empty hand from a belt its machine refuses stays while a line it takes from moves
        if reason == SleepReason::DestinationRefused
            && env.sched.members[member].machine_source.is_none()
            && ins.held.is_none()
            && drop_takes_nothing(ins, &env) == Some(false)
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
        if env.sched.leaves_next_update && !env.sched.members[member].leaving {
            let m = &env.sched.members[member];
            let waits_with = match reason {
                SleepReason::SourceEmpty => m.machine_source.is_some(),
                SleepReason::DestinationRefused => m.machine_sink.is_some(),
                SleepReason::ControlDisabled => true,
                SleepReason::DestinationFull => false,
            };
            if waits_with {
                env.sched.members[member].leaving = true;
            }
            return;
        }
        env.sched.members[member].leaving = false;
        let sink = env.sched.members[member].machine_sink;
        if reason == SleepReason::SourceEmpty && source.is_some() {
            // a partial take into a polled sink sleeps only with room for a stack at its drop (asked above)
            env.sched.register_entry_of(member, list_for_items(picked));
            env.sched.deactivate_node(member);
        } else if reason == SleepReason::DestinationRefused && sink.is_some() {
            let mut list = WaitList::Sink;
            if source.is_some() && ins.held.is_none() && drop_takes_nothing(ins, &env) == Some(false) {
                list = if pickup_waits_for_items(ins, &env) == Some(true) { WaitList::Source } else { WaitList::Both };
            }
            env.sched.register_entry_of(member, list);
            env.sched.deactivate_node(member);
        } else if reason == SleepReason::ControlDisabled {
            env.sched.clear_entry(member);
            env.sched.deactivate_node(member);
        }
    }

    /// Machine notifications may have stirred a member already. Check this
    /// after delivery, including an unordered edge even if no alarm is needed.
    fn finish_controls(&mut self) {
        #[cfg(not(feature = "wakecheck"))]
        if self.wakes.opening.is_empty() { return; }
        let opening = &mut self.wakes.opening;
        let mut ordered = true;
        opening.retain(|&member| {
            let m = &self.sched.members[member];
            ordered &= self.inserters[m.inserter].control.decider_build_order.is_some();
            self.sched.events.is_some() || !self.sched.nodes[member].active || m.waits_on_anything() || m.leaving
        });
        // Restore scheduler order before the stable sort, including ties.
        opening.sort_unstable();
        if ordered && opening.len() > 1 {
            let order = |member: &usize| self.inserters[self.sched.members[*member].inserter].control.decider_build_order.unwrap();
            opening.sort_by(|a, b| order(a).partial_cmp(&order(b)).unwrap_or(std::cmp::Ordering::Equal));
        }
        #[cfg(feature = "wakecheck")]
        assert_eq!(self.wakes.opening, self.full_opening(), "tick {}: opening edges differ from the full walk", self.tick);
        for member in self.wakes.opening.drain(..) {
            self.sched.alarm_by(member, crate::scheduling::CAUSE_CONTROL_EDGE);
        }
    }

    /// The full walk in scheduler order, without the due table or kept stretches.
    #[cfg(feature = "wakecheck")]
    fn full_opening(&self) -> Vec<usize> {
        let mut ordered = true;
        let mut opening = Vec::new();
        for (member, m) in self.sched.members.iter().enumerate() {
            let c = &self.inserters[m.inserter].control;
            if c.looks_ahead && c.enabled_in(self.tick, 1) && !c.enabled_in(self.tick, 0) {
                ordered &= c.decider_build_order.is_some();
                if self.sched.events.is_some() || !self.sched.nodes[member].active || m.waits_on_anything() || m.leaving {
                    opening.push(member);
                }
            }
        }
        if ordered && opening.len() > 1 {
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
        opening
    }

    /// Advance the tick and read the drills' controls.
    /// Run the inserter update list, wakes and recorders, then update the machines in order, their notices delivered at
    /// the end of the pass, the last visited machine's first.
    /// Let the drills drop and mine after the takes and crafts have freed room, of several at one container the longest in
    /// sleep first. Observe the drills and finish controls.
    pub fn run_tick(&mut self) -> Result<(), String> {
        self.tick += 1;
        if let Some(timeline) = self.sched.fluid_timeline.as_mut() {
            timeline.begin_tick();
        }
        self.wakes.drill_controls.clear();
        for drill in &mut self.drills {
            let enabled = drill.read_control(&self.machines, &self.containers, &self.belts, self.tick);
            self.wakes.drill_controls.push(enabled);
        }
        let mut next = self.sched.begin_tick_updates();
        while let Some(member) = self.sched.next_tick_node(&mut next) {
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
            // a hand mid-swing before its end tick, with no swap to clear and not leaving, writes nothing in its update
            // but the two fields below: its rule stays (no status, no observer), its step has nothing to do in a swing,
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
                continue;
            }
            self.sched.updating = Some(member);
            self.sched.updating_pickups_before = self.inserters[i].items_picked_up;
            // check mode runs the whole update and asks that it wrote nothing
            #[cfg(feature = "wakecheck")]
            let passed = passes.then(|| (self.inserters[i].clone(), self.sched.members[member].clone(), self.sched.nodes[member].clone()));
            let stayed = {
                let World { inserters, machines, containers, sched, tick, belts, leads, transfers, states, casting, .. } = self;
                let mut env = Env { machines, containers, belts, sched, casting: casting.as_mut(), rule_read: None, tick: *tick };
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
                told.is_none()
            };
            #[cfg(feature = "wakecount")]
            crate::wakecount::site(crate::wakecount::SITE_COMPLETE);
            self.complete_update(i, member, stayed);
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
            #[cfg(feature = "wakecount")]
            crate::wakecount::wakes(self);
        }
        self.read_wakes(game_states);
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
        if let Some(casting) = &mut self.casting {
            casting.advance();
        }
        // the machine pass's notices are delivered at its end in two groups (`hold_machine_pass`):
        // input notices last-visited machine first, then output notices first-visited machine first
        self.sched.hold_machine_pass();
        let pass = self.machine_pass();
        self.sched.deliver_machine_pass();
        pass?;
        // the takes of this tick have put the drills they woke in front. What a drill drops into a car can wake another
        // one, which then acts first from the next tick on, so the order is copied (empty where no drills share a container)
        let order = self.sched.drill_order.clone();
        assert!(order.is_empty() || order.len() == self.drills.len(), "every drill has a place in the order");
        for place in 0..self.drills.len() {
            let d = order.get(place).copied().unwrap_or(place);
            self.run_drill_with_control(d, self.wakes.drill_controls[d])?;
        }
        self.finish_controls();
        Ok(())
    }

    /// The machines in config order, each visit's input and output notices held for end-of-pass delivery
    fn machine_pass(&mut self) -> Result<(), String> {
        for m in 0..self.machines.len() {
            self.sched.hold_machine_visit();
            if let Some(port) = self.casting.as_ref().and_then(|casting| casting.ports[m]) {
                self.visit_casting_machine(m, port)?;
                continue;
            }
            if self.machines[m].status == MachineStatus::Working {
                // a working machine that places nothing: it has no result target, or neither its inventories nor its
                // target's were written since its last visit, which ended working. A craft going on through the tick
                // takes the lean step
                if self.machines[m].target.is_none() || self.wakes.crafting[m] == Some(self.seal_of(m)) {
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
                    if self.machines[m].target.is_some() {
                        self.wakes.crafting[m] = (self.machines[m].status == MachineStatus::Working).then(|| self.seal_of(m));
                    }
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
            if self.machines[m].target.is_some() {
                self.wakes.crafting[m] = (self.machines[m].status == MachineStatus::Working).then(|| self.seal_of(m));
            }
        }
        Ok(())
    }

    /// Pool stock can change while a consumer waits, so visit these machines without the sleep seal.
    fn visit_casting_machine(&mut self, m: usize, port: crate::fluid::pacing::CastingPort) -> Result<(), String> {
        use crate::fluid::pacing::CastingPort;
        match port {
            CastingPort::Producer { pool, .. } => {
                let produced = |world: &Self| world.machines[m].fluid_produced().expect("a connected fluid producer");
                let before = produced(self);
                self.run_machine(m)?;
                let paid = produced(self) - before;
                self.casting.as_mut().expect("connected fluid stock").pools[pool].paid += paid;
            }
            CastingPort::Consumer { pool, amount, .. } => {
                let available = self.casting.as_ref().expect("connected fluid stock").pools[pool].available;
                self.machines[m].casting_input = Some((amount, available));
                let had_drawn = self.machines[m].crafts_started > 0;
                let dry = self.machines[m].casting_waits_this_tick();
                self.run_machine(m)?;
                let (_, stock) = self.machines[m].casting_input.take().expect("a connected fluid consumer");
                let casting = self.casting.as_mut().expect("connected fluid stock");
                casting.pools[pool].available = stock;
                casting.dry[m] = dry;
                if dry && had_drawn {
                    casting.fix_phase(m, pool, amount);
                }
            }
        }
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
        // without its margins: a visit made only to check a sleeping machine notes the bar again
        let machine = Machine { bonus_margin: None, ..self.machines[m].clone() };
        match &machine.target {
            Some(Target::Machine { machine: t, .. }) => (machine.clone(), Some(self.machines[*t].clone()), None),
            Some(Target::Container { container, .. }) => (machine.clone(), None, Some(self.containers[*container].clone())),
            Some(Target::Belt { .. }) | None => (machine, None, None),
        }
    }

    /// tick-phases.ts runMachines for one machine: place, held products to the output, status rule, status step, place
    /// again (so a tick's crafts reach the target in that tick), the Wakes
    pub(crate) fn run_machine(&mut self, m: usize) -> Result<(), String> {
        if let Some(timeline) = self.sched.fluid_timeline.as_mut() {
            timeline.visit_machine(m);
        }
        let places = self.machines[m].target.is_some();
        if places { self.place(m)?; }
        let from = self.machines[m].status;
        let to = self.machines[m].status_change(&mut self.sched);
        if to != from {
            // the state transition tracker, told between the status rule and its step; the reason only while recording
            if let Some(states) = self.states.as_mut().filter(|s| s.recording) {
                let target = match &self.machines[m].target {
                    Some(Target::Machine { machine, .. }) => Some((true, *machine)),
                    Some(Target::Container { container, .. }) => Some((false, *container)),
                    Some(Target::Belt { .. }) | None => None,
                };
                states.machine_changed(m, self.tick, from as u8, to as u8, self.machines[m].reason_of(from, to, target));
            }
        }
        self.machines[m].step_after_rule(&mut self.sched);
        if places { self.place(m)?; }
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
        let enabled = self.drills[d].read_control(&self.machines, &self.containers, &self.belts, self.tick);
        self.run_drill_with_control(d, enabled)
    }

    fn run_drill_with_control(&mut self, d: usize, enabled: bool) -> Result<(), String> {
        let placed = self.drills[d].results_placed;
        let changed = self.drills[d].tick(&mut self.machines, &mut self.containers, &mut self.belts, self.tick, enabled, self.sched.fluid_timeline.as_deref_mut())?;
        if let Some((from, to)) = changed {
            self.drill_changed(d, from, to);
        }
        if let Target::Container { container, .. } = self.drills[d].target {
            if self.drills[d].results_placed > placed { self.sched.items_came(container); }
            if enabled && self.drills[d].last_update_blocked { self.sched.drill_waits_for_room(d, container); }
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
        let holding_ore = drill.held.get(drill.item) > 0.0;
        let waiting_for_first_drop = holding_ore && !drill.attempted_drop;
        let blocked = match drill.target {
            Target::Belt { .. } => drill.status == DRILL_WAITING_FOR_SPACE,
            Target::Machine { .. } => drill.last_update_blocked || waiting_for_first_drop,
            Target::Container { container, .. } => {
                let chest = &self.containers[container];
                drill.last_update_blocked || waiting_for_first_drop ||
                    (holding_ore && drill.reports_chest_refusal && matches!(chest.kind, ContainerKind::Single { .. })
                        && chest.accepts_item(drill.item, 1.0) == 0.0)
            }
        };
        let shown = if blocked { crate::states::GAME_WAITING_FOR_SPACE } else { crate::states::GAME_WORKING };
        states.drill_tick(d, self.tick, drill.status == DRILL_DISABLED_BY_CONTROL_BEHAVIOR, shown);
    }

    /// Placement.place: each result waiting in the machine's output into its target, as far as the target takes it from
    /// a placer (MachinePlacementPort: an ingredient up to its stop; a container: as far as it has room). The take goes
    /// through the output port (it tells the machine's input subscribers); the put into the target tells nobody.
    pub(super) fn place(&mut self, m: usize) -> Result<(), String> {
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
                if let Target::Container { container, .. } = target {
                    self.containers[*container].check_insert(item, amount)?;
                }
                let target = self.machines[m].target.take().unwrap();
                self.machines[m].take_output(item, amount, &mut self.sched);
                let put = placer_insert(&target, k, item, amount, &mut self.machines, &mut self.containers, self.sched.fluid_timeline.as_deref_mut());
                let container = if let Target::Container { container, .. } = target { Some(container) } else { None };
                self.machines[m].target = Some(target);
                put?;
                if let Some(container) = container { self.sched.items_came(container); }
                self.machines[m].results_placed += amount;
            }
        }
        Ok(())
    }
}

/// One tick, then the entry closes and opens the build description schedules for the tick it reached (the disturbed
/// variant of a copies world; a comparison applies the same schedule to the TypeScript after `runTick`)
pub fn step(world: &mut World) -> Result<(), String> {
    world.run_tick()?;
    world.apply_disturbances();
    Ok(())
}

#[test]
fn opening_edges_keep_member_order_and_wait_for_machine_notifications() {
    use crate::scheduling::{Member, Scheduling};
    use super::tests::{belt_machine, game_clock};

    let mut world = belt_machine("iron-gear-wheel", 1);
    world.inserters.resize(3, world.inserters[0].clone());
    world.tick = 0;
    for (orders, expected) in [
        ([Some(2.0), Some(1.0), Some(3.0)], [0, 1, 2]),
        ([Some(2.0), Some(1.0), None], [1, 0, 2]),
        ([Some(1.0); 3], [1, 0, 2]),
    ] {
        let members = (0..3).rev().map(|i| Member::new(i, None, None, false, vec![], vec![], vec![])).collect();
        world.sched = Scheduling::new(members, 0, 3, &[], 0, false, false);
        for (member, order) in orders.into_iter().enumerate() {
            let ins = &mut world.inserters[world.sched.members[member].inserter];
            ins.control = game_clock(10, vec![1], vec![4], 0);
            ins.control.decider_build_order = order;
        }
        world.controls_changed();
        world.wakes_ready();
        world.read_wakes(false);
        // This member needs no alarm now, but an unordered clock on it
        // still forces the other edges to follow scheduler order.
        world.sched.activate_node(2);
        world.finish_controls();
        assert_eq!(world.sched.active_order(), expected);
    }
}
