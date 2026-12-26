//! The update list and the wake lists: a port of `simulation/active-scheduler.ts` (ActiveScheduler),
//! `simulation/wake-subscriptions.ts` (WakeSubscriptions) and the member side of `simulation/inserter-scheduling.ts`
//! (alarm, notify). Members, channels and links are indices; the linked lists are kept exactly as the TypeScript keeps
//! them, so that every order (the list from its front, each channel's waiters, the walk) is the same.
//! Observed only where asked: the TypeScript's `observing` is false in every run this engine serves (the exporter checks
//! it). A part request (part.rs `observe`) or a run's member `wake_events` keeps the events an observer would be told
//! (`events`); observing changes no state, as in the TypeScript (inserter-scheduling.ts 146-154, 260-279).
#![forbid(unsafe_code)]

/// The events of an observed update list (`SchedulingEvent.event`)
pub const EVENT_ALARM: u8 = 0;
pub const EVENT_ACTIVATION: u8 = 1;
pub const EVENT_DEACTIVATION: u8 = 2;
pub const EVENT_UPDATE: u8 = 3;
pub const EVENT_NAMES: [&str; 4] = ["Alarm", "Activation", "Deactivation", "Update"];

/// Why an Alarm was given, as far as the events tell it (`SchedulingEvent.cause`): a control's opening edge
/// (finishControls), a hand that moved items (HandNotifications.transferred), a control swap (`controlSwapped`), a
/// machine's notification (the TypeScript names which: `MachineNotificationCause`), none (a step of a part request)
pub const CAUSE_OTHER: u8 = 0;
pub const CAUSE_CONTROL_EDGE: u8 = 1;
pub const CAUSE_HAND_TRANSFER: u8 = 2;
pub const CAUSE_MACHINE: u8 = 3;
pub const CAUSE_CONTROL_SWAP: u8 = 4;
pub const CAUSE_NAMES: [&str; 5] = ["other", "control-finish-enable-edge", "hand-transfer", "machine-notification", "simulator-control-swap"];

/// One event an observer of the update list is told: its kind, the member, the Alarm's cause (an Activation's is the
/// Alarm's that made it; an Update's and a Deactivation's are `CAUSE_OTHER`)
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Event {
    pub kind: u8,
    pub member: usize,
    pub cause: u8,
}

/// A member's place in the update list (`ScheduledNode`)
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Node {
    pub active: bool,
    pub previous: Option<usize>,
    pub next: Option<usize>,
    pub pending_phase: i64,
    pub updated_phase: i64,
}

/// Who an entry of a wake list names
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Sleeper {
    /// A member of the update list, by its index
    Member(usize),
    /// A drill, by its index. It is ticked in every tick, also while it is on a list
    Drill(usize),
}

/// One waiter on one channel (`WakeLink`)
#[derive(Debug, Clone)]
struct Link {
    sleeper: Sleeper,
    channel: usize,
    previous: Option<usize>,
    next: Option<usize>,
}

/// One wake list (`WakeChannel`)
#[derive(Debug, Clone, Default)]
pub struct Channel {
    first: Option<usize>,
    last: Option<usize>,
    pub size: usize,
}

/// The two wake lists of a target that others fill and empty: who sleeps until items come, and who sleeps until there is
/// room. A take or a drop wakes the whole list, and the one longest in sleep acts first. At a car or a tank both are one
/// list, so each take and each drop wakes all.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Sleepers {
    pub for_items: Option<usize>,
    pub for_room: Option<usize>,
}

/// One inserter of the scheduling (`InserterScheduling`'s Member, with its `WakeEntry`)
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Member {
    pub inserter: usize,
    pub machine_source: Option<usize>,
    pub machine_sink: Option<usize>,
    pub polling_sink: bool,
    /// Whether it takes from a container with sleepers, and whether it drops into one (`Scheduling::sleepers`)
    pub container_source: bool,
    pub container_sink: bool,
    waits_for_source: Vec<usize>,
    waits_for_both: Vec<usize>,
    waits_for_sink: Vec<usize>,
    pub leaving: bool,
    /// Its links on the channels of the three lists above (`WaitList` the index), a channel named twice once. Made with the
    /// scheduling; neither the lists nor a link's channel changes after
    list_links: [Vec<usize>; 3],
    /// Its links on the channels it waits on, in the order registered
    links: Vec<usize>,
    /// Every link it ever had, one a channel
    made: Vec<usize>,
}

impl Member {
    pub fn new(inserter: usize, machine_source: Option<usize>, machine_sink: Option<usize>, polling_sink: bool,
        waits_for_source: Vec<usize>, waits_for_both: Vec<usize>, waits_for_sink: Vec<usize>) -> Member {
        Member { inserter, machine_source, machine_sink, polling_sink, container_source: false, container_sink: false,
            waits_for_source, waits_for_both, waits_for_sink, leaving: false, list_links: Default::default(), links: Vec::new(), made: Vec::new() }
    }

    pub fn waits_on_anything(&self) -> bool {
        !self.links.is_empty()
    }
}

#[derive(Debug, Clone)]
pub struct Scheduling {
    pub nodes: Vec<Node>,
    front: Option<usize>,
    walk: Vec<usize>,
    cursor: usize,
    open: bool,
    pub phase: i64,
    /// `woken_in_walk` "same-tick"
    pub same_tick: bool,
    pub channels: Vec<Channel>,
    /// Per container its sleepers; none at a container that nothing fills or empties
    pub sleepers: Vec<Sleepers>,
    links: Vec<Link>,
    /// In the order given (built order): the order finishControls delivers in
    pub members: Vec<Member>,
    /// The member of each inserter (by the inserter's index)
    pub member_of: Vec<usize>,
    pub updating: Option<usize>,
    pub updating_pickups_before: f64,
    /// `leaves` "next-update"
    pub leaves_next_update: bool,
    /// The members a notice wakes, collected here and used again by the next notice (no list made a notice)
    notified: Vec<usize>,
    /// The drills in the order they act in, one a place. The drills of one container change places only among themselves
    /// (`drill_joins_in_front`); every other drill keeps its place in the configuration. Empty where no two drills share a
    /// container: the drills then act as configured
    pub drill_order: Vec<usize>,
    /// Of each place in `drill_order` the list for room of the container that its drill fills; empty with it
    drill_rooms: Vec<Option<usize>>,
    /// The events told to an observer, in order, where somebody observes (None: nobody, and no event is kept)
    pub events: Option<Vec<Event>>,
    pub(crate) fluid_timeline: Option<Box<crate::fluid::timeline::Timeline>>,
    /// While the machine pass runs, its notices are held, not delivered (`hold_machine_pass`)
    holding: bool,
    /// The machine visits of this pass so far
    visits: usize,
    /// The held input notices, each its visit and its channel, in the order raised
    held_inputs: Vec<(usize, usize)>,
    /// The held output notices' channels, in visit order and within each visit in the order raised
    held_outputs: Vec<usize>,
}

/// One of a member's three channel lists
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum WaitList {
    Source,
    Both,
    Sink,
}

/// `InserterListing`: where the update list has an inserter
pub const LISTED_ELSEWHERE: u8 = 0;
pub const LISTED_UPDATE_LIST: u8 = 1;
pub const LISTED_ASLEEP_FOR_ITEMS: u8 = 2;

impl Scheduling {
    pub(crate) fn continuation_clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::slice_bytes;
        slice_bytes(&self.nodes) + slice_bytes(&self.walk) + slice_bytes(&self.channels) + slice_bytes(&self.sleepers)
            + slice_bytes(&self.links) + slice_bytes(&self.members) + slice_bytes(&self.member_of)
            + slice_bytes(&self.notified) + slice_bytes(&self.drill_order) + slice_bytes(&self.drill_rooms) + slice_bytes(&self.held_inputs)
            + slice_bytes(&self.held_outputs)
            + self.events.as_deref().map_or(0, slice_bytes)
            + self.members.iter().map(|m| slice_bytes(&m.waits_for_source) + slice_bytes(&m.waits_for_both)
                + slice_bytes(&m.waits_for_sink) + m.list_links.iter().map(|links| slice_bytes(links)).sum::<usize>() + slice_bytes(&m.links) + slice_bytes(&m.made)).sum::<usize>()
    }

    /// `InserterScheduling.listingOf`: on the update list, asleep on the channel of the machine or container it takes from, or
    /// elsewhere
    pub fn listing_of(&self, inserter: usize) -> u8 {
        let Some(&member) = self.member_of.get(inserter).filter(|&&m| m != usize::MAX) else { return LISTED_ELSEWHERE };
        if self.nodes[member].active {
            return LISTED_UPDATE_LIST;
        }
        let Some(&source) = self.members[member].waits_for_source.first() else { return LISTED_ELSEWHERE };
        if self.members[member].links.iter().any(|&l| self.links[l].channel == source) {
            LISTED_ASLEEP_FOR_ITEMS
        } else {
            LISTED_ELSEWHERE
        }
    }

    /// The scheduling with its members, every node out of the list; `active_order` (members, front first) attached as
    /// the TypeScript constructor does: from the back, each to the front
    pub fn new(members: Vec<Member>, channel_count: usize, inserter_count: usize, active_order: &[usize], phase: i64,
        same_tick: bool, leaves_next_update: bool) -> Scheduling {
        let mut member_of = vec![usize::MAX; inserter_count];
        for (index, member) in members.iter().enumerate() {
            member_of[member.inserter] = index;
        }
        let nodes = (0..members.len())
            .map(|_| Node { active: false, previous: None, next: None, pending_phase: -1, updated_phase: -1 })
            .collect();
        let mut scheduling = Scheduling {
            nodes, front: None, walk: Vec::new(), cursor: 0, open: false, phase, same_tick,
            channels: vec![Channel::default(); channel_count], sleepers: Vec::new(), links: Vec::new(), members, member_of,
            updating: None, updating_pickups_before: 0.0, leaves_next_update, notified: Vec::new(), drill_order: Vec::new(), drill_rooms: Vec::new(), events: None,
            fluid_timeline: None, holding: false, visits: 0, held_inputs: Vec::new(), held_outputs: Vec::new(),
        };
        for member in 0..scheduling.members.len() {
            let m = &scheduling.members[member];
            let lists = [m.waits_for_source.clone(), m.waits_for_both.clone(), m.waits_for_sink.clone()];
            scheduling.members[member].list_links = lists.map(|channels| {
                let mut links = Vec::new();
                for channel in channels {
                    let link = scheduling.link_of(member, channel);
                    if !links.contains(&link) {
                        links.push(link);
                    }
                }
                links
            });
        }
        for &member in active_order.iter().rev() {
            assert!(!scheduling.nodes[member].active, "Duplicate active member");
            scheduling.attach(member);
        }
        scheduling
    }

    // ---- ActiveScheduler ----

    fn attach(&mut self, node: usize) {
        let front = self.front;
        let n = &mut self.nodes[node];
        n.active = true;
        n.previous = None;
        n.next = front;
        if let Some(f) = front {
            self.nodes[f].previous = Some(node);
        }
        self.front = Some(node);
    }

    /// An event for the observer, where somebody observes
    fn tell(&mut self, kind: u8, member: usize, cause: u8) {
        if let Some(events) = self.events.as_mut() {
            events.push(Event { kind, member, cause });
        }
    }

    pub fn activate_node(&mut self, node: usize) {
        self.activate_by(node, CAUSE_OTHER);
    }

    fn activate_by(&mut self, node: usize, cause: u8) {
        if self.nodes[node].active {
            return;
        }
        self.attach(node);
        if self.open {
            if self.same_tick && self.nodes[node].updated_phase != self.phase {
                self.walk.push(node);
            } else {
                self.nodes[node].pending_phase = self.phase;
            }
        }
        self.tell(EVENT_ACTIVATION, node, cause);
    }

    pub fn deactivate_node(&mut self, node: usize) {
        if !self.nodes[node].active {
            return;
        }
        self.tell(EVENT_DEACTIVATION, node, CAUSE_OTHER);
        let (previous, next) = (self.nodes[node].previous, self.nodes[node].next);
        self.nodes[node].active = false;
        match previous {
            None => self.front = next,
            Some(p) => self.nodes[p].next = next,
        }
        if let Some(n) = next {
            self.nodes[n].previous = previous;
        }
        let n = &mut self.nodes[node];
        n.previous = None;
        n.next = None;
        n.pending_phase = -1;
    }

    /// In a world tick only the current member can leave. New members attach
    /// before the front, so the original suffix stays linked in its initial
    /// order. Only same-tick additions need queueing in `walk`.
    pub(super) fn begin_tick_updates(&mut self) -> Option<usize> {
        assert!(!self.open, "Update phase is already open");
        self.open = true;
        self.phase += 1;
        self.walk.clear();
        self.cursor = 0;
        self.front
    }

    #[inline]
    pub(super) fn next_tick_node(&mut self, next: &mut Option<usize>) -> Option<usize> {
        let Some(node) = *next else { return self.next_update_node() };
        debug_assert!(self.nodes[node].active && self.nodes[node].pending_phase != self.phase);
        *next = self.nodes[node].next;
        self.mark_updated(node);
        Some(node)
    }

    /// A phase stepped by the part interface can remove arbitrary members
    /// and inspect the remaining walk, so snapshot it in full.
    pub fn begin_updates(&mut self) {
        let mut node = self.begin_tick_updates();
        while let Some(n) = node {
            self.walk.push(n);
            node = self.nodes[n].next;
        }
    }

    #[inline]
    fn mark_updated(&mut self, node: usize) {
        if self.same_tick {
            self.nodes[node].updated_phase = self.phase;
        }
        self.tell(EVENT_UPDATE, node, CAUSE_OTHER);
    }

    pub fn next_update_node(&mut self) -> Option<usize> {
        assert!(self.open, "No Update phase is open");
        while self.cursor < self.walk.len() {
            let node = self.walk[self.cursor];
            self.cursor += 1;
            if !self.nodes[node].active || self.nodes[node].pending_phase == self.phase {
                continue;
            }
            self.mark_updated(node);
            return Some(node);
        }
        None
    }

    pub fn end_updates(&mut self) {
        assert!(self.open && self.cursor == self.walk.len(), "Update phase is not exhausted");
        self.open = false;
        self.walk.clear();
        self.cursor = 0;
    }

    /// The list from its front (`state().active_order`)
    pub fn active_order(&self) -> Vec<usize> {
        let mut order = Vec::new();
        let mut node = self.front;
        while let Some(n) = node {
            order.push(n);
            node = self.nodes[n].next;
        }
        order
    }

    /// The walk's members not yet consumed while a phase is open (`state().remaining_updates`)
    pub fn remaining_updates(&self) -> Option<&[usize]> {
        if self.open {
            Some(&self.walk[self.cursor..])
        } else {
            None
        }
    }

    /// Whether a member in the list waits for the next phase (`state().pending_next_phase`)
    pub fn is_pending(&self, member: usize) -> bool {
        self.nodes[member].active && self.nodes[member].pending_phase == self.phase
    }

    // ---- WakeSubscriptions ----

    fn link_of(&mut self, member: usize, channel: usize) -> usize {
        for &link in &self.members[member].made {
            if self.links[link].channel == channel {
                return link;
            }
        }
        let link = self.links.len();
        self.links.push(Link { sleeper: Sleeper::Member(member), channel, previous: None, next: None });
        self.members[member].made.push(link);
        link
    }

    pub fn clear_entry(&mut self, member: usize) {
        while let Some(link) = self.members[member].links.pop() {
            self.unlink(link);
        }
    }

    fn unlink(&mut self, link: usize) {
        let Link { channel, previous, next, .. } = self.links[link];
        match previous {
            None => self.channels[channel].first = next,
            Some(p) => self.links[p].next = next,
        }
        match next {
            None => self.channels[channel].last = previous,
            Some(n) => self.links[n].previous = previous,
        }
        self.links[link].previous = None;
        self.links[link].next = None;
        self.channels[channel].size -= 1;
    }

    /// Registers the member on each channel, first in its list; a channel named twice counts once
    pub fn register_entry(&mut self, member: usize, channels: &[usize]) {
        self.clear_entry(member);
        for &channel in channels {
            if self.members[member].links.iter().any(|&l| self.links[l].channel == channel) {
                continue;
            }
            let link = self.link_of(member, channel);
            self.wait_on(member, link);
        }
    }

    /// The member's link put first in its channel's list
    fn wait_on(&mut self, member: usize, link: usize) {
        self.put_first(link);
        self.members[member].links.push(link);
    }

    /// The build's drills, each by the list for room of the container it fills (`Sleepers::for_room`). Nothing sleeps yet:
    /// of several drills at one container the last one listed acts first
    pub fn set_drills(&mut self, rooms: Vec<Option<usize>>) {
        (self.drill_order, self.drill_rooms) = (Vec::new(), Vec::new());
        if !rooms.iter().enumerate().any(|(drill, room)| room.is_some() && rooms[..drill].contains(room)) {
            return;
        }
        self.drill_order = (0..rooms.len()).collect();
        self.drill_rooms = rooms;
        for drill in 0..self.drill_rooms.len() {
            if let Some(room) = self.drill_rooms[drill] {
                self.drill_joins_in_front(drill, room);
            }
        }
    }

    /// The drill takes the first of its container's places, and those before it move one place back
    fn drill_joins_in_front(&mut self, drill: usize, room: usize) {
        let mut moving = drill;
        for (place, of) in self.drill_order.iter_mut().zip(&self.drill_rooms) {
            if *of == Some(room) {
                std::mem::swap(place, &mut moving);
                if moving == drill {
                    return;
                }
            }
        }
    }

    /// What decides who fills next, for each container that several drills fill: those in sleep, the longest in sleep first,
    /// and the order all of them act in. One that is awake can wake the others with its drop, and those that act after it
    /// then fall asleep first. With all in sleep that order is left out: whatever wakes them sets a new one.
    /// A drill alone at its container has no turn to wait for
    pub fn drill_turns(&self) -> Vec<(Vec<usize>, Vec<usize>)> {
        let mut turns = Vec::new();
        for (place, room) in self.drill_rooms.iter().enumerate() {
            let Some(room) = *room else { continue };
            if self.drill_rooms[..place].contains(&Some(room)) || !self.drill_rooms[place + 1..].contains(&Some(room)) {
                continue;
            }
            let mut asleep: Vec<usize> = self.sleepers_on(room).into_iter()
                .filter_map(|s| if let Sleeper::Drill(drill) = s { Some(drill) } else { None }).collect();
            asleep.reverse();
            let mut acting: Vec<usize> = self.drill_order.iter().zip(&self.drill_rooms)
                .filter(|(_, of)| **of == Some(room)).map(|(&drill, _)| drill).collect();
            if acting.len() == asleep.len() {
                acting.clear();
            }
            turns.push((asleep, acting));
        }
        turns
    }

    /// A drill put first in a channel's list. A drill already in it keeps its place
    pub fn drill_sleeps(&mut self, drill: usize, channel: usize) {
        let named = self.links.iter().position(|l| l.sleeper == Sleeper::Drill(drill) && l.channel == channel);
        let link = named.unwrap_or(self.links.len());
        if named.is_none() {
            self.links.push(Link { sleeper: Sleeper::Drill(drill), channel, previous: None, next: None });
        } else if self.links[link].previous.is_some() || self.channels[channel].first == Some(link) {
            return;
        }
        self.put_first(link);
    }

    /// A drill that its container leaves with items in its hold waits with the inserters for the next take there
    pub fn drill_waits_for_room(&mut self, drill: usize, container: usize) {
        if let Some(channel) = self.sleepers.get(container).and_then(|s| s.for_room) {
            self.drill_sleeps(drill, channel);
        }
    }

    fn put_first(&mut self, link: usize) {
        let channel = &mut self.channels[self.links[link].channel];
        let first = channel.first.replace(link);
        channel.size += 1;
        match first {
            None => channel.last = Some(link),
            Some(f) => self.links[f].previous = Some(link),
        }
        self.links[link].previous = None;
        self.links[link].next = first;
    }

    /// `register_entry` on one of the member's own channel lists, whose links are known
    pub fn register_entry_of(&mut self, member: usize, list: WaitList) {
        #[cfg(feature = "wakecount")]
        crate::wakecount::sleep_registered();
        self.clear_entry(member);
        for k in 0..self.members[member].list_links[list as usize].len() {
            let link = self.members[member].list_links[list as usize][k];
            self.wait_on(member, link);
        }
    }

    /// Collecting one channel unlinks the collected members from every channel before dispatch
    pub fn take_entries(&mut self, channel: usize) -> Vec<usize> {
        if self.channels[channel].size == 0 {
            return Vec::new();
        }
        let taken = self.waiters(channel);
        for &member in &taken {
            self.clear_entry(member);
        }
        taken
    }

    /// Who waits on a channel, the first to be told first
    pub fn sleepers_on(&self, channel: usize) -> Vec<Sleeper> {
        let mut out = Vec::new();
        let mut link = self.channels[channel].first;
        while let Some(l) = link {
            out.push(self.links[l].sleeper);
            link = self.links[l].next;
        }
        out
    }

    /// The members of the update list that wait on a channel, the first to be told first. The repeat key and the records
    /// read these; the drills' part of the key is `drill_turns`
    pub fn waiters(&self, channel: usize) -> Vec<usize> {
        self.sleepers_on(channel).into_iter().filter_map(|s| if let Sleeper::Member(member) = s { Some(member) } else { None }).collect()
    }

    // ---- InserterScheduling: alarm and notify ----

    /// A control swap's Alarm (`useControl`, then `controlSwapped`)
    pub fn alarm(&mut self, member: usize) {
        self.alarm_by(member, CAUSE_CONTROL_SWAP);
    }

    /// InserterScheduling.alarm: an observer is told of every Alarm, also of one that changes nothing
    /// (`deliverAlarm`), and of the Activation it makes
    pub fn alarm_by(&mut self, member: usize, cause: u8) {
        // in the list, waiting on nothing and not leaving: the Alarm changes nothing
        if self.nodes[member].active && !self.members[member].waits_on_anything() && !self.members[member].leaving {
            self.tell(EVENT_ALARM, member, cause);
            return;
        }
        self.clear_entry(member);
        self.members[member].leaving = false;
        self.tell(EVENT_ALARM, member, cause);
        self.activate_by(member, cause);
    }

    /// Input-subscriber notice (`Machine::notify_inputs`): held in the input group during the machine pass, immediate outside
    pub fn notify_input(&mut self, channel: usize) {
        if self.channels[channel].size == 0 {
            return;
        }
        if self.holding {
            // no waiter joins a channel during the machine pass (inserters register in their own walk), so a channel with
            // no waiter now has none at delivery either
            self.held_inputs.push((self.visits, channel));
            return;
        }
        self.notify(channel);
    }

    /// Output-subscriber notice (`Machine::notify_outputs`): held in the output group during the machine pass, immediate outside
    pub fn notify_output(&mut self, channel: usize) {
        if self.channels[channel].size == 0 {
            return;
        }
        if self.holding {
            self.held_outputs.push(channel);
            return;
        }
        self.notify(channel);
    }

    pub fn notify(&mut self, channel: usize) {
        debug_assert!(!self.holding, "Machine-pass notices must use notify_input or notify_output");
        if self.channels[channel].size == 0 {
            return;
        }
        #[cfg(feature = "wakecount")]
        crate::wakecount::notice_with_waiters();
        // `take_entries` into the kept list: the waiters from the channel's first link on, every one unlinked before the
        // first alarm; an alarm gives no notice, so the kept list is not in use twice
        let mut taken = std::mem::take(&mut self.notified);
        taken.clear();
        let mut link = self.channels[channel].first;
        while let Some(l) = link {
            link = self.links[l].next;
            match self.links[l].sleeper {
                Sleeper::Member(member) => taken.push(member),
                Sleeper::Drill(drill) => {
                    self.unlink(l);
                    self.drill_joins_in_front(drill, channel);
                }
            }
        }
        // told from the front, the last one to go to sleep comes first; each joins in front of it, so the longest in sleep
        // acts first, of the members and of the drills
        for &member in &taken {
            self.clear_entry(member);
        }
        for &member in &taken {
            self.alarm_by(member, CAUSE_MACHINE);
        }
        self.notified = taken;
    }

    // ---- The machine pass's notices ----
    // Machines are visited in config order, as before; notices raised during the machine pass are held to its end in
    // two groups (clock-generator/docs/simulator.md, "The update list"):
    //   1. input notices first, from the last visited machine back to the first, each machine's in the order raised;
    //   2. output notices second, from the first visited machine to the last, each machine's in the order raised.
    // Because each delivery prepends newly woken waiters to the front of the update list, output-woken waiters precede
    // input-woken waiters next tick, earlier-visited machines lead among input notices, and later-visited machines lead
    // among output notices. A waiter sleeping on both an input and an output channel, both told in this pass, is woken with
    // the outputs (`stay_only_on`). A notice raised outside the machine pass is delivered at once.

    /// The machine pass begins: its notices are held until `deliver_machine_pass`
    pub fn hold_machine_pass(&mut self) {
        assert!(!self.holding, "The machine pass's notices are already held");
        self.holding = true;
        self.held_inputs.clear();
        self.visits = 0;
        self.held_outputs.clear();
    }

    /// The next machine's visit begins: its input notices form a batch of their own
    pub fn hold_machine_visit(&mut self) {
        debug_assert!(self.holding, "No machine pass holds notices");
        self.visits += 1;
    }

    /// The members asleep on this channel leave every other channel, so that only a notice of this one wakes them
    fn stay_only_on(&mut self, channel: usize) {
        let mut link = self.channels[channel].first;
        while let Some(l) = link {
            link = self.links[l].next;
            let Sleeper::Member(member) = self.links[l].sleeper else { continue };
            for k in (0..self.members[member].links.len()).rev() {
                let other = self.members[member].links[k];
                if other != l {
                    self.members[member].links.swap_remove(k);
                    self.unlink(other);
                }
            }
        }
    }

    /// The machine pass ends: deliver held input notices (last visit first, each visit in order raised), then held
    /// output notices (first visit first, each visit in order raised). Who sleeps on a list of each group is woken with
    /// the outputs, whichever of the two machines was visited first
    pub fn deliver_machine_pass(&mut self) {
        if !self.holding {
            return;
        }
        self.holding = false;
        debug_assert!(self.held_inputs.iter().all(|&(visit, _)| visit > 0), "An input notice held outside a machine's visit");
        debug_assert!(self.visits > 0 || self.held_outputs.is_empty(), "An output notice held outside a machine's visit");
        if self.held_inputs.is_empty() && self.held_outputs.is_empty() {
            return;
        }
        let held_inputs = std::mem::take(&mut self.held_inputs);
        let held_outputs = std::mem::take(&mut self.held_outputs);
        if !held_inputs.is_empty() {
            for &channel in &held_outputs {
                self.stay_only_on(channel);
            }
        }
        for visit in held_inputs.chunk_by(|a, b| a.0 == b.0).rev() {
            for &(_, channel) in visit {
                self.notify(channel);
            }
        }
        for &channel in &held_outputs {
            self.notify(channel);
        }
        self.held_inputs = held_inputs;
        self.held_outputs = held_outputs;
    }

    /// Items came into a container: every inserter in sleep for its items is woken, also one that then finds none it takes.
    /// Told in the machine pass, it is held with the output notices
    #[inline]
    pub fn items_came(&mut self, container: usize) {
        if let Some(channel) = self.sleepers.get(container).and_then(|s| s.for_items) {
            self.notify_output(channel);
        }
    }

    /// Items left a container: every inserter in sleep for its room is woken, also one that then finds none
    #[inline]
    pub fn room_came(&mut self, container: usize) {
        if let Some(channel) = self.sleepers.get(container).and_then(|s| s.for_room) {
            self.notify_input(channel);
        }
    }

    /// An inserter's Hand moved items (`HandNotifications.transferred`)
    pub fn hand_transferred(&mut self, inserter: usize) {
        let member = self.member_of[inserter];
        self.alarm_by(member, CAUSE_HAND_TRANSFER);
    }
}

#[cfg(test)]
mod tests {
    //! Cases mirrored from `src/simulation/active-scheduler.test.ts` and `src/simulation/wake-subscriptions.test.ts`
    //! (the policy each describes, on index members)
    use super::*;

    fn members(n: usize) -> Vec<Member> {
        (0..n).map(|i| Member::new(i, None, None, false, vec![], vec![], vec![])).collect()
    }

    fn scheduler(n: usize, active: &[usize]) -> Scheduling {
        Scheduling::new(members(n), 3, n, active, 0, false, false)
    }

    fn phase(s: &mut Scheduling) -> Vec<usize> {
        s.begin_updates();
        let mut out = vec![];
        while let Some(m) = s.next_update_node() {
            out.push(m);
        }
        s.end_updates();
        out
    }

    #[test]
    fn new_attachments_precede_older_members() {
        let mut s = scheduler(3, &[0]);
        s.activate_node(1);
        s.activate_node(2);
        assert_eq!(s.active_order(), vec![2, 1, 0]);
        assert_eq!(phase(&mut s), vec![2, 1, 0]);
    }

    #[test]
    fn an_attachment_during_an_open_phase_waits_for_the_next_phase() {
        let mut s = scheduler(3, &[0, 1]);
        s.begin_updates();
        assert_eq!(s.next_update_node(), Some(0));
        s.activate_node(2);
        assert!(s.is_pending(2));
        assert_eq!(s.next_update_node(), Some(1));
        assert_eq!(s.next_update_node(), None);
        s.end_updates();
        assert_eq!(phase(&mut s), vec![2, 0, 1]);
    }

    #[test]
    fn a_member_deactivated_in_the_walk_is_skipped_and_reattaches_at_the_front() {
        let mut s = scheduler(3, &[0, 1, 2]);
        s.begin_updates();
        assert_eq!(s.next_update_node(), Some(0));
        s.deactivate_node(1);
        assert_eq!(s.next_update_node(), Some(2));
        assert_eq!(s.next_update_node(), None);
        s.end_updates();
        s.activate_node(1);
        assert_eq!(s.active_order(), vec![1, 0, 2]);
    }

    #[test]
    fn same_tick_wakes_are_updated_after_the_remaining_members_when_not_yet_updated() {
        let mut s = Scheduling::new(members(3), 1, 3, &[0, 1], 0, true, false);
        s.begin_updates();
        assert_eq!(s.next_update_node(), Some(0));
        s.deactivate_node(0);
        s.activate_node(2);
        s.activate_node(0); // already updated in this phase: waits for the next
        assert_eq!(s.next_update_node(), Some(1));
        assert_eq!(s.next_update_node(), Some(2));
        assert_eq!(s.next_update_node(), None);
        s.end_updates();
    }

    #[test]
    fn a_tick_walk_matches_the_snapshot_when_members_leave_and_wake() {
        for same_tick in [false, true] {
            let mut direct = Scheduling::new(members(5), 1, 5, &[0, 1, 2], 0, same_tick, false);
            let mut snapshot = direct.clone();
            for _ in 0..3 {
                let mut next = direct.begin_tick_updates();
                snapshot.begin_updates();
                loop {
                    let member = direct.next_tick_node(&mut next);
                    assert_eq!(member, snapshot.next_update_node());
                    let Some(m) = member else { break };
                    for s in [&mut direct, &mut snapshot] {
                        s.deactivate_node(m);
                        s.activate_node((m + 3) % 5);
                        s.activate_node(m);
                    }
                }
                direct.end_updates();
                snapshot.end_updates();
                assert_eq!(direct.active_order(), snapshot.active_order());
            }
        }
    }

    #[test]
    fn registration_goes_first_in_each_list_and_an_alarm_clears_every_list() {
        let mut s = scheduler(3, &[]);
        s.register_entry(0, &[0, 1]);
        s.register_entry(1, &[0]);
        s.register_entry(2, &[1, 1]);
        assert_eq!(s.waiters(0), vec![1, 0]);
        assert_eq!(s.waiters(1), vec![2, 0]);
        assert_eq!(s.channels[1].size, 2);
        s.alarm(0);
        assert_eq!(s.waiters(0), vec![1]);
        assert_eq!(s.waiters(1), vec![2]);
        assert!(s.nodes[0].active);
    }

    /// A member put to sleep on one of its lists waits as one registered on that list's channels
    #[test]
    fn a_members_own_lists_register_as_their_channels() {
        let lists = [vec![0], vec![1, 0], vec![2, 1, 2]];
        let of_lists = |i| Member::new(i, None, None, false, lists[0].clone(), lists[1].clone(), lists[2].clone());
        let mut own = Scheduling::new((0..3).map(of_lists).collect(), 3, 3, &[], 0, false, false);
        let mut named = scheduler(3, &[]);
        // each member on each list in turn, so a sleep also replaces an earlier one
        for step in 0..12 {
            let (member, k) = (step % 3, step / 3 % 3);
            own.register_entry_of(member, [WaitList::Source, WaitList::Both, WaitList::Sink][k]);
            named.register_entry(member, &lists[k]);
            for channel in 0..3 {
                // the size first: a link entered twice closes its list into a ring
                assert_eq!(own.channels[channel].size, named.channels[channel].size, "step {step} channel {channel}");
                assert_eq!(own.waiters(channel), named.waiters(channel), "step {step} channel {channel}");
            }
        }
    }

    #[test]
    fn notify_wakes_a_channel_in_list_order_and_unlinks_them_from_other_channels() {
        let mut s = scheduler(3, &[]);
        s.register_entry(0, &[0, 2]);
        s.register_entry(1, &[0, 2]);
        s.register_entry(2, &[2]);
        s.notify(0);
        // woken first-in-list first (1 then 0); each goes to the front, so 0 ends in front
        assert_eq!(s.active_order(), vec![0, 1]);
        assert_eq!(s.waiters(2), vec![2]);
        assert_eq!(s.channels[0].size, 0);
    }

    #[test]
    fn a_wake_list_can_name_a_drill_beside_inserters() {
        let mut s = scheduler(2, &[]);
        s.set_drills((0..8).map(|drill| [4, 6, 7].contains(&drill).then_some(1)).collect());
        assert_eq!(s.drill_order, vec![0, 1, 2, 3, 7, 5, 6, 4]);
        s.drill_sleeps(7, 1);
        s.register_entry(0, &[1]);
        s.drill_sleeps(4, 1);
        s.drill_sleeps(7, 1);
        s.register_entry(1, &[1]);
        assert_eq!(s.sleepers_on(1), vec![Sleeper::Member(1), Sleeper::Drill(4), Sleeper::Member(0), Sleeper::Drill(7)]);
        s.notify(1);
        // of each kind the one longest in sleep is first
        assert_eq!(s.active_order(), vec![0, 1]);
        assert_eq!(s.drill_order, vec![0, 1, 2, 3, 7, 5, 4, 6]);
        assert_eq!(s.channels[1].size, 0);
        s.drill_sleeps(4, 1);
        assert_eq!(s.sleepers_on(1), vec![Sleeper::Drill(4)]);
        assert_eq!(s.drill_turns(), vec![(vec![4], vec![7, 4, 6])]);
    }

    #[test]
    fn drills_that_share_no_container_keep_no_order() {
        let mut s = scheduler(0, &[]);
        s.set_drills(vec![Some(0), None, Some(1)]);
        s.drill_sleeps(0, 0);
        s.drill_sleeps(2, 1);
        assert_eq!(s.drill_turns(), vec![]);
        s.notify(0);
        assert_eq!((s.drill_order.capacity(), s.drill_rooms.capacity()), (0, 0));
    }

    #[test]
    fn a_later_sleep_registers_anew_and_changes_its_place() {
        let mut s = scheduler(2, &[]);
        s.register_entry(0, &[0]);
        s.register_entry(1, &[0]);
        assert_eq!(s.waiters(0), vec![1, 0]);
        s.register_entry(0, &[0]);
        assert_eq!(s.waiters(0), vec![0, 1]);
    }

    #[test]
    fn an_alarm_to_an_active_member_waiting_on_nothing_changes_nothing() {
        let mut s = scheduler(2, &[0, 1]);
        s.alarm(1);
        assert_eq!(s.active_order(), vec![0, 1]);
    }

    // ---- mirrored from src/simulation/active-scheduler.test.ts (members: 0 "output", 1 "input") ----

    /// "Alarm delivery does not imply Activation or move an already-active entity"
    #[test]
    fn ts_alarm_delivery_does_not_move_an_already_active_entity() {
        let mut s = scheduler(2, &[0, 1]);
        s.alarm(1);
        s.alarm(1);
        assert_eq!(s.active_order(), vec![0, 1]);
    }

    /// "an output-take reattachment waits for the following phase rather than updating twice"
    #[test]
    fn ts_an_output_take_reattachment_waits_for_the_following_phase() {
        let (output, input) = (0, 1);
        let mut s = scheduler(2, &[input, output]);
        s.begin_updates();
        assert_eq!(s.next_update_node(), Some(input));
        s.deactivate_node(input);
        assert_eq!(s.next_update_node(), Some(output));
        s.alarm(input);
        assert_eq!(s.next_update_node(), None);
        s.end_updates();
        s.begin_updates();
        assert_eq!(s.next_update_node(), Some(input));
        assert_eq!(s.next_update_node(), Some(output));
        assert_eq!(s.next_update_node(), None);
        s.end_updates();
    }

    /// "a member reattached before its old snapshot turn also waits for the next phase"
    #[test]
    fn ts_a_member_reattached_before_its_old_snapshot_turn_waits() {
        let (output, input) = (0, 1);
        let mut s = scheduler(2, &[output, input]);
        s.begin_updates();
        assert_eq!(s.next_update_node(), Some(output));
        s.deactivate_node(input);
        s.activate_node(input);
        assert_eq!(s.next_update_node(), None);
        assert_eq!(s.remaining_updates(), Some(&[][..]));
        s.end_updates();
        s.begin_updates();
        assert_eq!(s.next_update_node(), Some(input));
    }

    /// "later control activation puts output ahead of an earlier activated input"
    #[test]
    fn ts_later_control_activation_puts_output_ahead() {
        let (output, input) = (0, 1);
        let mut s = scheduler(2, &[]);
        s.alarm(input);
        s.alarm(output);
        s.begin_updates();
        assert_eq!([s.next_update_node(), s.next_update_node(), s.next_update_node()], [Some(output), Some(input), None]);
    }

    /// "rejects ... an overlapping or prematurely ended phase"
    #[test]
    #[should_panic(expected = "already open")]
    fn ts_rejects_an_overlapping_phase() {
        let mut s = scheduler(1, &[0]);
        s.begin_updates();
        s.begin_updates();
    }

    #[test]
    #[should_panic(expected = "not exhausted")]
    fn ts_rejects_a_prematurely_ended_phase() {
        let mut s = scheduler(1, &[0]);
        s.begin_updates();
        s.end_updates();
    }

    // ---- mirrored from src/simulation/wake-subscriptions.test.ts (members: 0 "a", 1 "b"; channels: 0 "source",
    // 1 "destination-b", 2 "destination") ----

    /// "a destination Alarm clears both waits and the next sleep changes source delivery order"
    #[test]
    fn ts_a_destination_alarm_clears_both_waits_and_the_next_sleep_changes_source_order() {
        let (a, b) = (0, 1);
        let (source, destination_b) = (0, 1);
        let mut waits = scheduler(2, &[]);
        waits.register_entry(b, &[destination_b, source]);
        waits.register_entry(a, &[source]);
        let mut copy = waits.clone();
        assert_eq!(copy.take_entries(source), vec![a, b]);
        assert_eq!(copy.channels.iter().map(|c| c.size).sum::<usize>(), 0);
        assert_eq!(waits.take_entries(destination_b), vec![b]);
        waits.register_entry(b, &[source]);
        assert_eq!(waits.take_entries(source), vec![b, a]);
        assert_eq!(waits.channels.iter().map(|c| c.size).sum::<usize>(), 0);
    }

    /// "an unrelated Alarm unlinks every registration without changing the independent hydrated copy"
    #[test]
    fn ts_an_unrelated_alarm_unlinks_every_registration() {
        let a = 0;
        let (source, destination) = (0, 2);
        let mut waits = scheduler(2, &[]);
        waits.register_entry(a, &[source, destination]);
        let mut copy = waits.clone();
        waits.clear_entry(a);
        assert_eq!(waits.take_entries(source), Vec::<usize>::new());
        assert_eq!(copy.take_entries(destination), vec![a]);
        assert_eq!(copy.take_entries(source), Vec::<usize>::new());
    }

    #[test]
    fn machine_pass_delivers_inputs_last_visit_first_then_outputs_first_visit_first() {
        // 5 members: 0 = m0 input waiter, 1 = m1 input waiter, 2 = m0 output waiter, 3 = m1 output waiter, 4 = both m1 input & m0 output
        // 4 channels: 0 = m0 input, 1 = m1 input, 2 = m0 output, 3 = m1 output
        let mut s = Scheduling::new(members(5), 4, 5, &[], 0, false, false);
        s.register_entry(0, &[0]);
        s.register_entry(1, &[1]);
        s.register_entry(4, &[1, 2]);
        s.register_entry(2, &[2]);
        s.register_entry(3, &[3]);
        s.hold_machine_pass();
        s.hold_machine_visit(); // machine 0
        s.notify_input(0);
        s.notify_output(2);
        s.hold_machine_visit(); // machine 1
        s.notify_input(1);
        s.notify_output(3);
        s.deliver_machine_pass();
        // Delivery sequence:
        //   input m1 (channel 1, waiters [1])     -> attach 1          => [1]; 4 is left to channel 2
        //   input m0 (channel 0, waiters [0])     -> attach 0          => [0, 1]
        //   output m0 (channel 2, waiters [2, 4]) -> attach 2, then 4  => [4, 2, 0, 1]
        //   output m1 (channel 3, waiters [3])    -> attach 3          => [3, 4, 2, 0, 1]
        assert_eq!(s.active_order(), vec![3, 4, 2, 0, 1]);
    }

    #[test]
    fn a_sleeper_on_two_lists_wakes_with_the_outputs_only_when_its_output_list_is_told() {
        // 0 sleeps on m0's input (0) and m1's output (1), and is longer in sleep than 1 on that output and 2 on that input
        let order = |output_told: bool| {
            let mut s = Scheduling::new(members(3), 2, 3, &[], 0, false, false);
            s.register_entry(0, &[1, 0]);
            s.register_entry(1, &[1]);
            s.register_entry(2, &[0]);
            s.hold_machine_pass();
            s.hold_machine_visit();
            s.notify_input(0);
            s.hold_machine_visit();
            if output_told {
                s.notify_output(1);
            }
            s.deliver_machine_pass();
            assert!(!s.members[0].waits_on_anything());
            (s.active_order(), s.waiters(1))
        };
        // the sink's visit comes first here: the order of the visits does not matter
        assert_eq!(order(true), (vec![0, 1, 2], vec![]));
        assert_eq!(order(false), (vec![0, 2], vec![1]));
    }
}
