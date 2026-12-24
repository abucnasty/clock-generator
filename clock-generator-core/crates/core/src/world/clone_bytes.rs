//! Allocation bounds for a clone of a recovery world. Object headers are inline in their
//! owners. Vec and String clones allocate for their lengths rather than their spare capacity.

use super::{Base, ContainerKind, Control, ControlKind, Drop, Pickup, Target, World};
use super::belts::{Belts, Stock};

pub(crate) fn slice_bytes<T>(items: &[T]) -> usize {
    std::mem::size_of_val(items)
}

pub(crate) fn nested_bytes<T>(items: &[Vec<T>]) -> usize {
    slice_bytes(items) + items.iter().map(|row| slice_bytes(row)).sum::<usize>()
}

fn target_bytes(target: &Target) -> usize {
    match target {
        Target::Machine { inputs, .. } => slice_bytes(inputs),
        Target::Container { .. } | Target::Belt { .. } => 0,
    }
}

fn control_bytes(control: &Control) -> usize {
    use super::Node;
    match &control.kind {
        ControlKind::Always | ControlKind::Never => 0,
        ControlKind::Clock { starts, ends, .. } => slice_bytes(starts) + slice_bytes(ends),
        ControlKind::FloatClock(clock) => slice_bytes(&clock.ranges),
        ControlKind::Latch { base, .. } => match base {
            Base::FullOf { items, .. } => slice_bytes(items),
            _ => 0,
        },
        ControlKind::Planned(nodes) => slice_bytes(nodes) + nodes.iter().map(|node| match node {
            Node::Clock { starts, ends, .. } => slice_bytes(starts) + slice_bytes(ends),
            Node::FloatClock(clock) => slice_bytes(&clock.ranges),
            Node::All(children) | Node::Any(children) => slice_bytes(children),
            Node::HandsDropped { counts, .. } => slice_bytes(counts),
            _ => 0,
        }).sum::<usize>(),
    }
}

fn belt_bytes(belts: &Belts) -> usize {
    let inventory = belts.belts.iter().map(|belt| {
        slice_bytes(&belt.inventory.records) + slice_bytes(&belt.withheld) + slice_bytes(&belt.refused) + slice_bytes(&belt.lanes)
    }).sum::<usize>();
    let traffic = belts.traffics.iter().map(|traffic| slice_bytes(&traffic.positions)).sum::<usize>();
    let stock = belts.stocks.iter().map(|stock| match stock {
        Stock::Backpressure { stock, .. } => slice_bytes(stock),
        Stock::Moving { remaining, .. } => slice_bytes(remaining),
        Stock::Fed { stacks, .. } => slice_bytes(stacks),
        Stock::Reach { .. } => 0,
    }).sum::<usize>();
    let shared = belts.shared_lanes.iter().map(|lane| {
        slice_bytes(&lane.stacks) + slice_bytes(&lane.feeders) + lane.cuts.as_deref().map_or(0, slice_bytes)
            + slice_bytes(&lane.active) + slice_bytes(&lane.taken_at) + slice_bytes(&lane.put_on_at)
    }).sum::<usize>();
    let output = belts.output_belt.as_ref().map_or(0, |belt| {
        let lines = belt.lines.iter().map(|line| {
            slice_bytes(&line.ups) + slice_bytes(&line.senders) + line.stacks.len() * std::mem::size_of::<crate::output_belt::JoinStack>()
        }).sum::<usize>();
        let hands = &belt.hands;
        let done = hands.done.iter().map(|(_, records)| slice_bytes(records)).sum::<usize>();
        let evidence = hands.evidence.as_ref().map_or(0, |e| e.continuation_clone_bytes(belt.next_id.max(0) as usize));
        (slice_bytes(&belt.put) + slice_bytes(&belt.order) + slice_bytes(&belt.lines) + lines
            + slice_bytes(&belt.splitters) + slice_bytes(&belt.drops) + slice_bytes(&belt.ends.loaders)
            + slice_bytes(&belt.ends.sections) + slice_bytes(&belt.ends.cuts) + slice_bytes(&belt.ends.pending) + slice_bytes(&hands.drops)
            + slice_bytes(&hands.done) + done).saturating_add(evidence)
    });
    (slice_bytes(&belts.belts) + slice_bytes(&belts.lanes) + slice_bytes(&belts.traffics)
        + slice_bytes(&belts.stocks) + slice_bytes(&belts.shared_lanes) + slice_bytes(&belts.stock_caps)
        + slice_bytes(&belts.shared_caps) + belts.arm_waits.as_deref().map_or(0, slice_bytes)
        + belts.drop_log.as_deref().map_or(0, slice_bytes) + inventory + traffic + stock + shared)
        .saturating_add(output)
}

impl World {
    /// Heap allocation bytes of a cloned World excluding diagnostic recorders, plus recorder bytes separately.
    /// Returns `(total_world_bytes_including_inline, recorders_bytes)` or `None` when an unbounded trace is attached.
    pub(crate) fn warmup_clone_bytes(&self) -> Option<(usize, usize)> {
        if self.sched.fluid_timeline.is_some()
            || self.copies_record.as_ref().is_some_and(|record| record.trace.is_some())
        {
            return None;
        }
        let core = self.core_clone_bytes();
        let leads = self.leads.as_ref().map_or(0, crate::recording::transfers::Leads::warmup_clone_bytes);
        let transfers = self.transfers.as_ref().map_or(0, crate::recording::transfers::Transfers::warmup_clone_bytes);
        let states = self.states.as_ref().map_or(0, crate::states::States::warmup_clone_bytes);
        let copies = self.copies_record.as_ref().map_or(0, |copies| copies.continuation_clone_bytes());
        let drops = self.drops_record.as_ref().map_or(0, |drops| drops.warmup_clone_bytes());
        let timetable = self.timetable.as_ref().map_or(0, |rows| {
            slice_bytes(rows) + rows.iter().map(|row| row.continuation_clone_bytes()).sum::<usize>()
        });
        let recorders = leads.saturating_add(transfers).saturating_add(states)
            .saturating_add(copies).saturating_add(drops).saturating_add(timetable);
        Some((std::mem::size_of::<Self>().saturating_add(core).saturating_add(recorders), recorders))
    }

    pub(crate) fn continuation_clone_bytes(&self) -> usize {
        // Diagnostic recorders outside normal recovery can contain unbounded traces. A
        // world with such a recorder has no finite reservation here, so it replays.
        if self.leads.is_some() || self.transfers.is_some() || self.states.is_some()
            || self.drops_record.is_some() || self.sched.fluid_timeline.is_some()
            || self.copies_record.as_ref().is_some_and(|record| record.trace.is_some()) {
            return usize::MAX;
        }
        let copies = self.copies_record.as_ref().map_or(0, |copies| copies.continuation_clone_bytes());
        let timetable = self.timetable.as_ref().map_or(0, |rows| {
            slice_bytes(rows) + rows.iter().map(|row| row.continuation_clone_bytes()).sum::<usize>()
        });
        self.core_clone_bytes().saturating_add(copies).saturating_add(timetable)
    }

    fn core_clone_bytes(&self) -> usize {
        let item_names = self.items.iter().map(|item| item.name.len()).sum::<usize>();
        let containers = self.containers.iter().map(|container| {
            let storage = match &container.kind {
                ContainerKind::Constant | ContainerKind::Single { .. } => 0,
                ContainerKind::Slots { slots, stack_sizes, put_in, gives } => {
                    slice_bytes(slots) + slice_bytes(stack_sizes) + slice_bytes(put_in) + slice_bytes(gives)
                }
                ContainerKind::Weight(storage) => slice_bytes(&storage.slots) + slice_bytes(&storage.stack_sizes)
                    + slice_bytes(&storage.weights) + slice_bytes(&storage.put_in) + slice_bytes(&storage.gives),
            };
            storage + slice_bytes(&container.inventory.records) + slice_bytes(&container.withheld) + slice_bytes(&container.refused)
        }).sum::<usize>();
        let machines = self.machines.iter().map(|m| {
            slice_bytes(&m.inventory.records) + slice_bytes(&m.fuel_inventory.records) + slice_bytes(&m.self_inventory.records)
                + slice_bytes(&m.craft_needs) + slice_bytes(&m.craft_takes) + slice_bytes(&m.carry)
                + slice_bytes(&m.results) + slice_bytes(&m.by_products) + slice_bytes(&m.inputs) + slice_bytes(&m.output_views)
                + slice_bytes(&m.slots) + slice_bytes(&m.slot_of) + slice_bytes(&m.self_ingredients)
                + slice_bytes(&m.input_subscribers) + slice_bytes(&m.output_subscribers) + m.target.as_ref().map_or(0, target_bytes)
        }).sum::<usize>();
        let inserters = self.inserters.iter().map(|ins| {
            let pickup = match &ins.pickup {
                Pickup::Container { offered, pick_order, .. } => slice_bytes(offered) + slice_bytes(pick_order),
                Pickup::Machine { offered, .. } => slice_bytes(offered),
                Pickup::Belt { stocks, lane_order, radius, .. } => {
                    slice_bytes(stocks) + slice_bytes(lane_order) + radius.continuation_clone_bytes()
                }
            };
            let drop = match &ins.drop {
                Drop::Container { .. } => 0,
                Drop::Machine { slots, .. } => slice_bytes(slots),
                Drop::Belt { lanes, traffics, .. } => slice_bytes(lanes) + slice_bytes(traffics),
            };
            slice_bytes(&ins.inventory.records) + slice_bytes(&ins.items) + slice_bytes(&ins.hand_size_of)
                + control_bytes(&ins.control) + pickup + drop
        }).sum::<usize>();
        let drills = self.drills.iter().map(|d| {
            slice_bytes(&d.held.records) + target_bytes(&d.target) + control_bytes(&d.control)
        }).sum::<usize>();
        let casting = self.casting.as_ref().map_or(0, |stock| {
            slice_bytes(&stock.ports) + slice_bytes(&stock.pools) + slice_bytes(&stock.phase_fixed) + slice_bytes(&stock.dry)
        });
        (slice_bytes(&self.items) + item_names + slice_bytes(&self.containers) + containers
            + slice_bytes(&self.machines) + machines + slice_bytes(&self.inserters) + inserters
            + slice_bytes(&self.world_inserter_order) + slice_bytes(&self.drills) + drills
            + self.sched.continuation_clone_bytes() + slice_bytes(&self.disturb) + self.wakes.continuation_clone_bytes()
            + casting).saturating_add(belt_bytes(&self.belts))
    }
}

/// Rust's hash table rounds 8/7 of the requested capacity up to a power of two.
/// The small tables use four or eight buckets with one spare bucket.
pub(crate) fn hash_buckets(entries: usize) -> usize {
    match entries {
        0 => 0,
        1..=3 => 4,
        4..=7 => 8,
        _ => (entries * 8 / 7 + usize::from(entries % 7 != 0)).next_power_of_two(),
    }
}
