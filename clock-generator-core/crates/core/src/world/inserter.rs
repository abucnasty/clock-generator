use super::{Container, Control, Inventory, Item, Machine};
use crate::belts::{Lane, Stock};
use crate::shared_lane::SharedLane;
use crate::belts::{Arm, Belts};
use crate::world::belts::{TurningArm, PART_HAND_WAIT};
use crate::scheduling::{Scheduling, WaitList};
use crate::states::Reason;

// ---- status-codes.ts ----
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InserterPhase {
    Idle = 0,
    Pickup = 1,
    Swing = 2,
    Drop = 3,
    TargetFull = 4,
    WaitingForSink = 5,
    Disabled = 6,
}

impl InserterPhase {
    pub(crate) fn from_code(code: i64) -> Option<Self> {
        Some(match code {
            0 => Self::Idle,
            1 => Self::Pickup,
            2 => Self::Swing,
            3 => Self::Drop,
            4 => Self::TargetFull,
            5 => Self::WaitingForSink,
            6 => Self::Disabled,
            _ => return None,
        })
    }
}

pub const IDLE: u8 = InserterPhase::Idle as u8;
pub const PICKUP: u8 = InserterPhase::Pickup as u8;
pub const SWING: u8 = InserterPhase::Swing as u8;
pub const DROP: u8 = InserterPhase::Drop as u8;
pub const TARGET_FULL: u8 = InserterPhase::TargetFull as u8;
pub const WAITING_FOR_SINK: u8 = InserterPhase::WaitingForSink as u8;
pub const DISABLED: u8 = InserterPhase::Disabled as u8;

#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum Pickup {
    /// ContainerHandPickup, or with `mixed` MixedContainerHandPickup (the item of the last slot that holds one it takes)
    Container { container: usize, offered: Vec<Item>, pick_order: Vec<usize>, mixed: bool },
    Machine { machine: usize, offered: Vec<Item> },
    /// BeltHandPickup: its reach on each lane of the belt (indices into the stocks), the lanes in the order it tries
    /// them, and where a stack lies from the inserter by lane and position (world/belts/pickup_geometry.rs)
    Belt { belt: usize, stocks: Vec<usize>, lane_order: Vec<usize>, radius: crate::belts::PickupRadius, side_straight: bool, sink_is_chest: bool },
}

#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub enum Drop {
    Container { container: usize },
    Machine { machine: usize, slots: Vec<isize> },
    /// BeltHandDrop: the lane of its spot, or each lane of its own local tile, with the traffic it lands on
    /// `max_stack`: the most the inserter puts down in one drop (4 for a stack inserter, 1 for every other inserter); a
    /// drop is the smaller of it and the lane's stack
    Belt { belt: usize, lanes: Vec<usize>, traffics: Vec<usize>, spot_ticks: f64, at_spot: bool, max_stack: f64 },
}

/// An inserter: its state (state/inserter-state.ts), its Hand and scratch (components/hand.ts), its ports and Control
#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct Inserter {
    pub index: usize,
    // InserterState
    pub held: Option<(Item, f64)>,
    pub items_picked_up: f64,
    pub items_dropped: f64,
    /// On an output inserter that carries other items beside a target counted as made: the target
    pub output_item: Option<Item>,
    /// What it dropped of each item of the build, where `output_item` is set or it puts more than one item onto a belt; else empty
    pub dropped_by_item: Vec<f64>,
    pub status: InserterPhase,
    pub waits_for_sink: bool,
    pub enabled: bool,
    pub inventory: Inventory,
    // Hand
    pub phase: InserterPhase,
    pub swings_part_hands: bool,
    pub swing_ticks: i64,
    pub notification_scheduling: bool,
    pub items: Vec<Item>,
    /// CarriedItems.handSizeOf, for every item of the build
    pub hand_size_of: Vec<f64>,
    // HandScratch
    pub pickup_ticks: i64,
    pub window_opened: bool,
    pub ticks_in_pickup: i64,
    pub drop_ticks: i64,
    pub saw_sink_blocked: bool,
    pub window_opens: bool,
    pub swing_entered_tick: Option<i64>,
    pub swing_from: Option<InserterPhase>,
    pub belt_grab_decided: bool,
    pub after_swap: bool,
    /// HandBinding.from_belt
    pub from_belt: bool,
    /// InserterState.pickup_arm
    pub arm: Option<Arm>,
    /// The arm at a belt of every inserter that has no calibrated one: it turns and extends (world/belts/turning_arm.rs).
    /// With one, `swing_ticks` is the length of the swing the hand is in
    pub turning: Option<TurningArm>,
    pub pickup: Pickup,
    pub drop: Drop,
    pub control: Control,
}

impl Inserter {
    /// What an output inserter has dropped of the target
    pub fn output_dropped(&self) -> f64 {
        self.output_item.map_or(self.items_dropped, |item| self.dropped_by_item[item])
    }

    /// What it has dropped of an item it carries
    pub fn dropped_of(&self, item: Item) -> f64 {
        self.dropped_by_item.get(item).copied().unwrap_or(self.items_dropped)
    }

    /// What it has taken of an item: what it dropped of it and what it holds of it
    pub fn taken_of(&self, item: Item) -> f64 {
        self.dropped_of(item) + self.held.filter(|&(held, _)| held == item).map_or(0.0, |(_, q)| q)
    }

    #[inline]
    fn index_of(&self, item: Item) -> isize {
        self.items.iter().position(|&i| i == item).map(|p| p as isize).unwrap_or(-1)
    }
}

/// What a hand reaches in a tick besides itself
pub struct Env<'a> {
    pub rule_read: Option<&'a std::cell::Cell<u8>>,
    pub machines: &'a mut [Machine],
    pub containers: &'a mut [Container],
    pub belts: &'a mut Belts,
    pub sched: &'a mut Scheduling,
    pub(crate) casting: Option<&'a mut crate::fluid::pacing::CastingStock>,
    pub tick: i64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SleepReason {
    DestinationFull,
    ControlDisabled,
    DestinationRefused,
    SourceEmpty,
}

// ---- hand.ts: takeIntoHand, dropFromHand ----

fn fluid_pickup_denied(
    empty: bool, drop: &Drop, casting: &mut Option<&mut crate::fluid::pacing::CastingStock>,
) -> bool {
    if let (true, Drop::Machine { machine, .. }, Some(stock)) = (empty, drop, casting) {
        return stock.denies_pickup(*machine);
    }
    false
}

fn take_into_hand(ins: &mut Inserter, env: &mut Env, item: Item, quantity: f64) {
    if let (Some(timeline), Drop::Machine { machine, .. }, None) =
        (env.sched.fluid_timeline.as_mut(), &ins.drop, ins.held)
    {
        if quantity > 0.0 {
            timeline.pickup(ins.index, *machine);
        }
    }
    match &mut ins.held {
        Some((in_hand, held)) => {
            assert!(*in_hand == item, "A hand that holds item {in_hand} cannot take item {item}");
            *held += quantity;
        }
        None => ins.held = Some((item, quantity)),
    }
    ins.items_picked_up += quantity;
    ins.inventory.add(item, quantity);
    if quantity > 0.0 {
        env.sched.hand_transferred(ins.index);
    }
}

fn drop_from_hand(ins: &mut Inserter, env: &mut Env, amount: f64) {
    let (item, quantity) = ins.held.expect("Held item should not be null when dropping off");
    let actual = libm::fminimum(amount, quantity);
    ins.inventory.remove(item, actual);
    let left = quantity - actual;
    ins.items_dropped += actual;
    if let Some(dropped) = ins.dropped_by_item.get_mut(item) {
        *dropped += actual;
    }
    assert!(left >= 0.0, "Held item quantity went below 0");
    ins.held = if left == 0.0 { None } else { Some((item, left)) };
    if actual > 0.0 {
        env.sched.hand_transferred(ins.index);
    }
}

// ---- the drop ports: container-hand-drop.ts, machine-hand-drop.ts ----

fn drop_enter(ins: &mut Inserter) {
    match ins.drop {
        Drop::Belt { .. } => {}
        _ => ins.drop_ticks = 0,
    }
}

/// belt-hand-drop.ts laneForDrop: the lane of the held item, else the first lane of the largest stack
fn lane_for_drop(env: &Env, lanes: &[usize], item: Item) -> usize {
    if let Some(index) = lanes.iter().position(|&l| env.belts.lanes[l].item == Some(item)) {
        return index;
    }
    let mut max = 0;
    for index in 1..lanes.len() {
        if env.belts.lanes[lanes[index]].stack_size > env.belts.lanes[lanes[max]].stack_size {
            max = index;
        }
    }
    max
}

/// `drop.roomForStack?.()`: a belt's lane has room for a stack at the drop spot in this tick (it advances the traffic)
pub(super) fn drop_room_for_stack(ins: &Inserter, env: &mut Env) -> Option<bool> {
    let Drop::Belt { lanes, traffics, spot_ticks, at_spot, .. } = &ins.drop else { return None };
    let index = match ins.held { Some((item, _)) if !*at_spot => lane_for_drop(env, lanes, item), _ => 0 };
    Some(env.belts.traffic_has_room(traffics[index], env.tick, *spot_ticks))
}

pub(crate) fn drop_drop(ins: &mut Inserter, env: &mut Env) -> Result<(), String> {
    // the drop is read in place (no clone): what the hand's steps below change is not the drop
    match &ins.drop {
        &Drop::Belt { belt, ref lanes, ref traffics, spot_ticks, at_spot, max_stack } => {
            if let Some((item, _)) = ins.held {
                if env.belts.belts[belt].refused[item] {
                    return Ok(());
                }
            }
            let (item, _) = ins.held.expect("Held item should not be null when dropping off to belt");
            let index = if at_spot { 0 } else { lane_for_drop(env, lanes, item) };
            let (traffic, lane) = (traffics[index], lanes[index]);
            let stack = libm::fminimum(env.belts.lanes[lane].stack_size, max_stack);
            if env.belts.traffic_try_place_held(traffic, env.tick, spot_ticks, ins.held.map_or(0.0, |h| h.1), stack) {
                let held = ins.held.map_or(0.0, |h| h.1);
                drop_from_hand(ins, env, stack);
                if env.belts.drop_log.is_some() {
                    let put = crate::world::belts::DropPut {
                        inserter: ins.index,
                        tick: env.tick,
                        lane: env.belts.belts[belt].lanes.iter().position(|&l| l == lane).map_or(0, |k| k + 1),
                        landing: if env.belts.traffics[traffic].output_drop.is_none() { env.belts.traffics[traffic].positions.last().copied() } else { None },
                        count: held - ins.held.map_or(0.0, |h| h.1),
                    };
                    env.belts.drop_log.as_mut().expect("asked").push(put);
                }
            }
        }
        &Drop::Container { container } => {
            if let Some((item, quantity)) = ins.held {
                // `sink.accepts(item, held, HAND)`: a slot storage by the room of the held item
                let amount = env.containers[container].accepts_item(item, quantity);
                if amount > 0.0 {
                    env.containers[container].insert(item, amount)?;
                    drop_from_hand(ins, env, amount);
                    env.sched.items_came(container);
                }
            }
            ins.drop_ticks += 1;
        }
        &Drop::Machine { machine, ref slots } => {
            let (item, quantity) = ins.held.expect("Held item should not be null when dropping off to machine");
            let amount = quantity; // Ingress.accepts by a hand: the whole hand
            let index = ins.index_of(item);
            let slot = if index >= 0 { slots[index as usize] } else { env.machines[machine].slot_of(item) };
            env.machines[machine].insert_at(slot, item, amount, env.sched);
            if let Some(timeline) = env.sched.fluid_timeline.as_mut() {
                timeline.drop_hand(ins.index, machine);
            }
            drop_from_hand(ins, env, amount);
            ins.drop_ticks += 1;
        }
    }
    Ok(())
}

#[inline]
fn drop_accepts_hand(ins: &Inserter, env: &Env) -> bool {
    match &ins.drop {
        Drop::Container { container } => env.containers[*container].accepts_hand(ins.held.map(|h| h.0), &ins.items),
        Drop::Machine { machine, slots } => slots.iter().any(|&slot| !env.machines[*machine].blocked_at(slot)),
        Drop::Belt { .. } => true,
    }
}

#[inline]
fn drop_takes_at(ins: &Inserter, env: &Env, index: usize) -> bool {
    match &ins.drop {
        Drop::Container { .. } | Drop::Belt { .. } => true,
        Drop::Machine { machine, slots } => !env.machines[*machine].blocked_at(slots[index]),
    }
}

#[inline]
fn drop_takes(ins: &Inserter, env: &Env, item: Item) -> bool {
    match &ins.drop {
        Drop::Container { .. } | Drop::Belt { .. } => true,
        Drop::Machine { machine, slots } => {
            let index = ins.index_of(item);
            let m = &env.machines[*machine];
            if index >= 0 {
                !m.blocked_at(slots[index as usize])
            } else {
                !m.blocked_at(m.slot_of(item))
            }
        }
    }
}

/// `drop.fullFor(held item)`: a container by its room for the item (asked with a hand that holds one)
fn drop_full_for(ins: &Inserter, env: &Env) -> bool {
    match &ins.drop {
        Drop::Container { container } => env.containers[*container].is_full_for(ins.held.expect("fullFor asked of a held item").0),
        Drop::Machine { .. } | Drop::Belt { .. } => false,
    }
}

/// `drop.takesNothing?.()`: absent (None) for a container or a belt
pub(super) fn drop_takes_nothing(ins: &Inserter, env: &Env) -> Option<bool> {
    match &ins.drop {
        Drop::Container { .. } | Drop::Belt { .. } => None,
        Drop::Machine { machine, .. } => Some(env.machines[*machine].takes_nothing()),
    }
}

/// The sink machine's Wakes a hand is bound to (HandBinding.sink_wakes), for a machine sink only
fn sink_machine(ins: &Inserter) -> Option<usize> {
    match ins.drop {
        Drop::Machine { machine, .. } => Some(machine),
        _ => None,
    }
}

// ---- the pickup ports: container-hand-pickup.ts, machine-hand-pickup.ts ----

fn pickup_enter(ins: &mut Inserter, env: &Env, from: InserterPhase) {
    match ins.pickup {
        Pickup::Container { .. } => ins.pickup_ticks = 0,
        Pickup::Machine { .. } => {
            ins.pickup_ticks = 0;
            ins.window_opened = from == InserterPhase::Disabled;
            ins.ticks_in_pickup = 0;
        }
        Pickup::Belt { .. } => {
            if let Some(arm) = ins.turning.as_mut() {
                arm.lock = None;
            }
            if let Some(arm) = ins.arm.as_mut() {
                arm.lock = None;
            }
            // BeltHandPickup.enter: a woken hand's first stack is decided, except in its first update after a swap
            if ins.notification_scheduling && !ins.after_swap {
                ins.belt_grab_decided = true;
                return;
            }
            let waited_in_idle = from == InserterPhase::Idle && ins.waits_for_sink;
            ins.belt_grab_decided = !(waited_in_idle || from == InserterPhase::WaitingForSink);
            if let Some(m) = sink_machine(ins).map(|m| &env.machines[m]) {
                // actsInTheTickTheBlockIsLifted, wokenByItsMachinesCraftStart (machine-wakes.ts 106, 123)
                if from == InserterPhase::WaitingForSink && m.acts_when_block_lifts() {
                    ins.belt_grab_decided = true;
                }
                if waited_in_idle && m.started_craft_in_last_tick && !m.output_blocked_after_last_tick {
                    ins.belt_grab_decided = true;
                }
            }
        }
    }
}

/// BeltHandPickup.takeFromBelt: one stack from the nearest lane of the item that has one in reach, none if the hand
/// took one in this tick; the arm, where there is one, must reach the stack first
fn take_from_belt(ins: &mut Inserter, env: &mut Env, item: Item, capacity: f64) -> f64 {
    if capacity <= 0.0 {
        return 0.0;
    }
    let Pickup::Belt { belt, stocks, lane_order, radius, .. } = &ins.pickup else { unreachable!() };
    let tick = env.tick;
    let Belts { belts, lanes, stocks: all_stocks, shared_lanes, arm_waits, .. } = &mut *env.belts;
    if stocks.iter().any(|&s| all_stocks[s].has_taken_at(tick)) {
        return 0.0;
    }
    let belt_lanes = &belts[*belt].lanes;
    // a hand on its way to a stack goes for that one while it stands in reach, also when another one comes into reach
    if let Some((arm, (index, before))) = ins.arm.as_mut().and_then(|arm| arm.went_for(tick - 1).map(|stack| (arm, stack))) {
        let lane = &mut lanes[belt_lanes[index]];
        if ins.held.is_some() && lane.item == Some(item) {
            let stock = &mut all_stocks[stocks[index]];
            let Some((position, count)) = stock.moved_from(tick, before, shared_lanes) else { return 0.0 };
            if !arm.try_collect(tick, radius.target(index, position), false) {
                arm.lock = Some((index, position));
                if let Some(waits) = arm_waits.as_mut() {
                    waits.push((ins.index, tick));
                }
                return 0.0;
            }
            let limit = libm::fminimum(lane.stack_size, capacity);
            return lane.take_from(stock, shared_lanes, tick, position, count, limit);
        }
    }
    let mut matching_lane = false;
    for &index in lane_order {
        if index >= belt_lanes.len() || lanes[belt_lanes[index]].item != Some(item) {
            continue;
        }
        matching_lane = true;
        let stock = &mut all_stocks[stocks[index]];
        let Some(stack) = stock.reached(tick, shared_lanes) else { continue };
        if let Some(arm) = ins.arm.as_mut() {
            if !arm.try_collect(tick, radius.target(index, stack.position), ins.held.is_none()) {
                arm.lock = Some((index, stack.position));
                // the trace's `arm_travel` wait, where a part request watches the arms
                if let Some(waits) = arm_waits.as_mut() {
                    waits.push((ins.index, tick));
                }
                return 0.0;
            }
        }
        if env.casting.is_some() && ins.held.is_none()
            && fluid_pickup_denied(true, &ins.drop, &mut env.casting)
        {
            return 0.0;
        }
        let lane = &mut lanes[belt_lanes[index]];
        let limit = libm::fminimum(lane.stack_size, capacity);
        let quantity = lane.take(stock, shared_lanes, tick, stack, limit);
        if quantity > 0.0 {
            return quantity;
        }
    }
    assert!(matching_lane, "No belt lane found for item {item}");
    0.0
}

/// One update of a turning arm at the belt, after the lanes moved: the stack it goes for is kept from update to update
/// while it stands in reach. When it left, a hand over the belt's tile stands still for this update and searches again in
/// the next, and a hand beside the tile searches at once. A returning hand outside the pickup area goes to its pickup
/// position first. On arrival it can spend the rest of the update's movement budget on a stack, the furthest upstream in
/// reach on the nearest lane that has one.
/// `may_take(item)`: the sink takes the item now; an empty lane holds no item, so nothing is taken from it. Returns the
/// item and quantity taken. An update that finds no stack to go for sets `no_stack`.
fn turning_take(ins: &mut Inserter, env: &mut Env, may_take: &dyn Fn(Item) -> bool, no_stack: &mut bool) -> Option<(Item, f64)> {
    let Pickup::Belt { belt, stocks, lane_order, radius, .. } = &ins.pickup else { unreachable!() };
    let tick = env.tick;
    let Belts { belts, lanes, stocks: all_stocks, shared_lanes, .. } = &mut *env.belts;
    let belt_lanes = &belts[*belt].lanes;
    let arm = ins.turning.as_mut().expect("a turning arm");
    arm.catch_up(tick, ins.held.is_none());
    arm.at = Some(tick);
    if arm.shut > 0 {
        return None;
    }
    let mut budget = arm.motion_budget();
    // The game tests the pickup box on the first update of a pickup. We test it on every update without a
    // target. Both checks give the same results in these pickup replays.
    if arm.lock.is_none() && !arm.in_pickup_area() && !arm.step_with_budget(0.0, arm.reach, &mut budget) {
        return None;
    }
    let taken_already = stocks.iter().any(|&s| all_stocks[s].has_taken_at(tick));
    let mut reach = Vec::new();
    // the locked stack, where it still stands in reach: a stack moves at most half a stack's spacing an update
    let mut found: Option<(usize, f64, f64)> = None;
    if let Some((index, before)) = arm.lock {
        let item = lanes[belt_lanes[index]].item;
        let stock = &mut all_stocks[stocks[index]];
        // Replacing an externally fed lane removes the target even if the replacement has the same position.
        let replaced = radius.is_mapped_bend() && matches!(stock, Stock::Fed { seeded_at, .. } if *seeded_at >= tick - 1);
        if item.is_some_and(may_take) && !replaced {
            stock.stacks_with(tick, shared_lanes, &mut reach);
            found = reach.iter().find(|s| s.0 <= before + 1e-6 && s.0 >= before - 32.5).map(|s| (index, s.0, s.1));
        }
        if found.is_none() {
            arm.lock = None;
            if arm.over_pickup_tile() {
                return None;
            }
        }
    }
    let search_lane = radius.bend_search_lane();
    let mut furthest = |lanes: &[Lane], all_stocks: &mut [Stock], shared_lanes: &mut [SharedLane]| -> Option<(usize, f64, f64)> {
        let order = search_lane.into_iter().chain(lane_order.iter().copied().filter(|&index| Some(index) != search_lane));
        for index in order {
            if index >= belt_lanes.len() || !lanes[belt_lanes[index]].item.is_some_and(may_take) {
                continue;
            }
            all_stocks[stocks[index]].stacks_with(tick, shared_lanes, &mut reach);
            if let Some(s) = reach.last() {
                return Some((index, s.0, s.1));
            }
        }
        None
    };
    if found.is_none() {
        found = furthest(lanes, all_stocks, shared_lanes);
    }
    arm.lock = found.map(|(index, position, _)| (index, position));
    let Some((index, position, count)) = found else {
        *no_stack = true;
        arm.step_with_budget(0.0, arm.reach, &mut budget);
        return None;
    };
    let (angle, radius) = radius.place(index, position);
    if !arm.step_with_budget(angle, radius, &mut budget) || taken_already {
        return None;
    }
    if fluid_pickup_denied(ins.held.is_none(), &ins.drop, &mut env.casting) {
        return None;
    }
    let lane = &mut lanes[belt_lanes[index]];
    let item = lane.item.expect("a stack in reach is on a lane with an item");
    let capacity = ins.hand_size_of[item] - ins.held.map_or(0.0, |h| h.1);
    let limit = libm::fminimum(lane.stack_size, capacity);
    let quantity = lane.take_from(&mut all_stocks[stocks[index]], shared_lanes, tick, position, count, limit);
    if quantity <= 0.0 {
        return None;
    }
    arm.lock = None;
    Some((item, quantity))
}

/// BeltHandPickup.pickup of a turning arm
fn turning_pickup(ins: &mut Inserter, env: &mut Env, belt: usize) {
    let mut no_stack = false;
    let taken = match ins.held {
        Some((held, _)) => {
            let allowed = drop_takes(ins, env, held) && !env.belts.belts[belt].withheld[held];
            turning_take(ins, env, &|item| allowed && item == held, &mut no_stack)
        }
        None => {
            let allowed: Vec<Item> = (0..ins.items.len()).filter(|&index| drop_takes_at(ins, env, index) && !env.belts.belts[belt].withheld[ins.items[index]]).map(|index| ins.items[index]).collect();
            turning_take(ins, env, &|item| allowed.contains(&item), &mut no_stack)
        }
    };
    let arm = ins.turning.as_mut().expect("a turning arm");
    match taken {
        Some((item, quantity)) => {
            arm.since_grab = 0;
            take_into_hand(ins, env, item, quantity);
        }
        // only an update that finds no stack ends the wait of a hand that is not full
        None if ins.held.is_some() && arm.shut == 0 => {
            arm.since_grab = (arm.since_grab + 1).min(if no_stack { PART_HAND_WAIT } else { PART_HAND_WAIT - 1 });
        }
        None => {}
    }
}

/// `pickup.linesStill?.()`: every lane at a straight side pickup is still now (it advances the lanes' motion)
pub(super) fn pickup_lines_still(ins: &Inserter, env: &mut Env) -> Option<bool> {
    let Pickup::Belt { belt, side_straight, .. } = &ins.pickup else { return None };
    if !ins.notification_scheduling || !*side_straight {
        return None;
    }
    let Belts { belts, lanes, .. } = &mut *env.belts;
    for &lane in &belts[*belt].lanes {
        if lanes[lane].moving_at(env.tick) {
            return Some(false);
        }
    }
    Some(true)
}

fn pickup_starts(ins: &Inserter, env: &Env) -> bool {
    match &ins.pickup {
        Pickup::Belt { .. } => true,
        Pickup::Container { container, .. } => {
            let c = &env.containers[*container];
            ins.items.iter().any(|&item| c.current_quantity(item) >= 1.0)
        }
        Pickup::Machine { machine, .. } => {
            let m = &env.machines[*machine];
            if let Some((item, _)) = ins.held {
                return m.inventory.get(item) >= 1.0;
            }
            for &item in &ins.items {
                if m.inventory.get(item) >= 1.0 {
                    return true;
                }
            }
            false
        }
    }
}

fn machine_offers_anything(ins: &Inserter, m: &Machine, offered: &[Item]) -> bool {
    offered.iter().any(|&item| (ins.held.is_none() || ins.held.unwrap().0 == item) && m.inventory.get(item) >= 1.0)
}

/// `pickup.waitsForItems?.()`: absent (None) for a container
pub(super) fn pickup_waits_for_items(ins: &Inserter, env: &Env) -> Option<bool> {
    match &ins.pickup {
        Pickup::Container { .. } | Pickup::Belt { .. } => None,
        Pickup::Machine { machine, offered } => Some(!machine_offers_anything(ins, &env.machines[*machine], offered)),
    }
}

/// What a hand over a container waits for, where it can take nothing there now: more items (`Source`), or also that its
/// sink takes an item it refuses, which the container has (`Both`). None where it can take something
pub(super) fn container_wait(ins: &Inserter, env: &Env) -> Option<WaitList> {
    let Pickup::Container { container, .. } = &ins.pickup else { return None };
    let c = &env.containers[*container];
    let mut wait = WaitList::Source;
    for (index, &item) in ins.items.iter().enumerate() {
        if c.has(item) && ins.held.is_none_or(|(held, _)| held == item) {
            if drop_takes_at(ins, env, index) { return None; }
            wait = WaitList::Both;
        }
    }
    Some(wait)
}

pub(crate) fn pickup_pickup(ins: &mut Inserter, env: &mut Env) -> Result<(), String> {
    if let Pickup::Belt { belt, sink_is_chest, .. } = ins.pickup {
        // BeltHandPickup.pickup
        assert!(sink_machine(ins).is_some() || sink_is_chest, "Inserter sink is not a machine");
        if ins.turning.is_some() {
            if !ins.belt_grab_decided {
                ins.belt_grab_decided = true;
                return Ok(());
            }
            turning_pickup(ins, env, belt);
            return Ok(());
        }
        if let Some((item, quantity)) = ins.held {
            // a part hand from a belt stops at every grab while the machine cannot take its item
            if !drop_takes(ins, env, item) || env.belts.belts[belt].withheld[item] {
                return Ok(());
            }
            if !ins.belt_grab_decided {
                ins.belt_grab_decided = true;
                return Ok(());
            }
            let taken = take_from_belt(ins, env, item, ins.hand_size_of[item] - quantity);
            if taken <= 0.0 {
                return Ok(());
            }
            take_into_hand(ins, env, item, taken);
            return Ok(());
        }
        for index in 0..ins.items.len() {
            let item = ins.items[index];
            if !drop_takes_at(ins, env, index) || env.belts.belts[belt].withheld[item] {
                continue;
            }
            if !ins.belt_grab_decided {
                ins.belt_grab_decided = true;
                return Ok(());
            }
            let taken = take_from_belt(ins, env, item, ins.hand_size_of[item]);
            if taken == 0.0 {
                continue;
            }
            take_into_hand(ins, env, item, taken);
            return Ok(());
        }
        return Ok(());
    }
    // the pickup is read in place (no clone): what the hand's steps below change is not the pickup
    match &ins.pickup {
        Pickup::Belt { .. } => unreachable!(),
        &Pickup::Container { container, ref offered, ref pick_order, mixed } => {
            if !offered.iter().any(|&item| env.containers[container].has(item)) {
                ins.status = InserterPhase::Idle;
                return Ok(());
            }
            // take: the item of the last slot the sink takes now; a partly filled hand takes only more of its own item
            let takes = |index: usize| {
                let item = ins.items[index];
                ins.held.is_none_or(|(held, _)| held == item)
                    && env.containers[container].current_quantity(item) > 0.0
                    && drop_takes_at(ins, env, index)
            };
            let next = if mixed {
                // MixedContainerHandPickup.takesFromSlot: of the items the hand carries
                env.containers[container].slot_items_last_first().into_iter()
                    .find(|&item| usize::try_from(ins.index_of(item)).is_ok_and(takes))
            } else {
                pick_order.iter().find(|&&index| takes(index)).map(|&index| ins.items[index])
            };
            let Some(item) = next else { ins.pickup_ticks += 1; return Ok(()) };
            let held = ins.held;
            let size = ins.hand_size_of[held.map(|h| h.0).unwrap_or(item)];
            let quantity = libm::fminimum(size - held.map(|h| h.1).unwrap_or(0.0), env.containers[container].current_quantity(item));
            if quantity <= 0.0 {
                ins.pickup_ticks += 1;
                return Ok(());
            }
            if fluid_pickup_denied(held.is_none(), &ins.drop, &mut env.casting) {
                return Ok(());
            }
            env.containers[container].check_take(item, quantity)?;
            ins.pickup_ticks += 1;
            take_into_hand(ins, env, item, quantity);
            env.containers[container].take(item, quantity)?;
            env.sched.room_came(container);
        }
        &Pickup::Machine { machine, ref offered } => {
            ins.ticks_in_pickup += 1;
            if !machine_offers_anything(ins, &env.machines[machine], offered) {
                ins.status = InserterPhase::Idle;
                return Ok(());
            }
            ins.pickup_ticks += 1;
            let held = ins.held;
            let (item, output_quantity) = match held {
                Some((item, _)) => {
                    if !drop_takes(ins, env, item) {
                        return Ok(());
                    }
                    (item, env.machines[machine].inventory.get(item))
                }
                None => {
                    let mut first = None;
                    for index in 0..ins.items.len() {
                        if env.machines[machine].inventory.get(ins.items[index]) > 0.0 && drop_takes_at(ins, env, index) {
                            first = Some(index);
                            break;
                        }
                    }
                    let Some(index) = first else { return Ok(()) };
                    let item = ins.items[index];
                    (item, env.machines[machine].inventory.get(item))
                }
            };
            let quantity = libm::fminimum(ins.hand_size_of[item] - held.map(|h| h.1).unwrap_or(0.0), output_quantity);
            if quantity <= 0.0 {
                return Ok(());
            }
            if fluid_pickup_denied(held.is_none(), &ins.drop, &mut env.casting) {
                return Ok(());
            }
            take_into_hand(ins, env, item, quantity);
            env.machines[machine].take_output(item, quantity, env.sched);
            if ins.window_opened && ins.ticks_in_pickup == 1 {
                let order = ins.control.decider_build_order.unwrap_or(-1.0);
                let m = &mut env.machines[machine];
                m.window_opening_take_decider = Some(libm::fmaximum(m.window_opening_take_decider.unwrap_or(-1.0), order));
            }
        }
    }
    Ok(())
}

// ---- hand.ts: the Hand's rules and steps ----

fn opens_window_next_tick(ins: &mut Inserter, now: i64) -> bool {
    let c = &mut ins.control;
    c.is_game_clock && c.looks_ahead && c.enabled_kept(now, 1)
}

/// Hand.wokenThisTick (machine-wakes.ts actsInTheTickTheBlockIsLifted); the hand of a notification scheduling: never
fn woken_this_tick(ins: &Inserter, env: &Env, window_opens: bool) -> bool {
    if ins.notification_scheduling {
        return false;
    }
    let Drop::Machine { machine, .. } = &ins.drop else { return false };
    let m = &env.machines[*machine];
    let lifted = m.output_blocked_after_last_tick && !m.output_blocked();
    if window_opens {
        let updated_after_the_take = match (ins.control.decider_build_order, m.window_opening_take_decider) {
            (Some(own), Some(taker)) => taker > own,
            _ => false,
        };
        return lifted && !updated_after_the_take;
    }
    if ins.from_belt {
        return false;
    }
    ins.saw_sink_blocked && lifted && !(m.acts_when_block_lifts())
}

/// `Control.enabled()` at a hand's rule (a latch sets here)
fn asked(ins: &mut Inserter, env: &Env) -> bool {
    let picked = ins.items_picked_up;
    let held = ins.held.map(|(item, _)| item);
    let answer = ins.control.ask_holding(&*env.machines, &*env.containers, env.tick, picked, held);
    if let Some(read) = env.rule_read { read.set(if answer { 2 } else { 1 }); }
    answer
}

fn idle_rule(ins: &mut Inserter, env: &Env) -> Option<InserterPhase> {
    if !asked(ins, env) {
        ins.waits_for_sink = false;
        ins.saw_sink_blocked = false;
        ins.window_opens = opens_window_next_tick(ins, env.tick);
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(0);
        return Some(InserterPhase::Disabled);
    }
    let window_opens = ins.window_opens;
    ins.window_opens = false;
    if !drop_accepts_hand(ins, env) {
        ins.waits_for_sink = true;
        ins.saw_sink_blocked = true;
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(1);
        return None;
    }
    let woken = woken_this_tick(ins, env, window_opens);
    ins.saw_sink_blocked = false;
    if woken {
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(2);
        return None;
    }
    if pickup_starts(ins, env) {
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(4);
        Some(InserterPhase::Pickup)
    } else {
        #[cfg(feature = "wakecount")]
        crate::wakecount::idle_end(3);
        None
    }
}

fn pickup_rule(ins: &mut Inserter, env: &Env) -> Option<InserterPhase> {
    if let Some((item, quantity)) = ins.held {
        if quantity == ins.hand_size_of[item] {
            return Some(InserterPhase::Swing);
        }
        // a hand that turns waits at the belt for more: it leaves when it took nothing for a while and goes for no stack
        if ins.swings_part_hands && ins.turning.as_ref().is_none_or(|arm| arm.since_grab >= PART_HAND_WAIT) {
            return Some(InserterPhase::Swing);
        }
    }
    if !asked(ins, env) {
        // a control that closes on such a hand: it takes no more, and leaves in the second closed update
        if let (Some(_), true, Some(arm)) = (ins.held, ins.swings_part_hands, ins.turning.as_mut()) {
            arm.lock = None;
            if arm.shut >= 1 {
                return Some(InserterPhase::Swing);
            }
            arm.shut += 1;
            return None;
        }
        return Some(InserterPhase::Disabled);
    }
    if let Some(arm) = ins.turning.as_mut() {
        arm.shut = 0;
    }
    // a part hand from a belt waits while the machine takes no more of its item
    if let Some((item, _)) = ins.held {
        if ins.from_belt && !drop_takes(ins, env, item) {
            return Some(InserterPhase::WaitingForSink);
        }
    }
    None
}

fn swing_rule(ins: &mut Inserter, env: &Env) -> Option<InserterPhase> {
    let entered = ins.swing_entered_tick.expect("A hand swings without having started a swing");
    if env.tick - entered < ins.swing_ticks {
        return None;
    }
    match ins.swing_from {
        Some(InserterPhase::Pickup) => Some(InserterPhase::Drop),
        Some(InserterPhase::Drop) | Some(InserterPhase::TargetFull) => {
            match idle_rule(ins, env) {
                None | Some(InserterPhase::Disabled) => Some(InserterPhase::Idle),
                next => next,
            }
        }
        other => panic!("A swing from {:?} has nowhere to go", other.map(|phase| phase as u8)),
    }
}

fn drop_rule(ins: &mut Inserter, env: &Env) -> Option<InserterPhase> {
    if ins.held.is_none() {
        return Some(InserterPhase::Swing);
    }
    if drop_full_for(ins, env) {
        return Some(InserterPhase::TargetFull);
    }
    None
}

fn target_full_rule(ins: &mut Inserter) -> Option<InserterPhase> {
    if ins.held.is_none() {
        Some(InserterPhase::Swing)
    } else {
        None
    }
}

fn wait_for_sink_rule(ins: &mut Inserter, env: &Env) -> Option<InserterPhase> {
    if !asked(ins, env) {
        return Some(InserterPhase::Disabled);
    }
    match ins.held {
        None => Some(InserterPhase::Pickup),
        Some((item, _)) => {
            if drop_takes(ins, env, item) {
                Some(InserterPhase::Pickup)
            } else {
                None
            }
        }
    }
}

fn disabled_rule(ins: &mut Inserter, env: &Env) -> Option<InserterPhase> {
    if !ins.control.is_game_clock {
        return if asked(ins, env) { Some(InserterPhase::Idle) } else { None };
    }
    match idle_rule(ins, env) {
        None => Some(InserterPhase::Idle),
        Some(InserterPhase::Disabled) => None,
        next => next,
    }
}

fn rule(ins: &mut Inserter, env: &Env) -> Option<InserterPhase> {
    match ins.phase {
        InserterPhase::Idle => idle_rule(ins, env),
        InserterPhase::Pickup => pickup_rule(ins, env),
        InserterPhase::Swing => swing_rule(ins, env),
        InserterPhase::Drop => drop_rule(ins, env),
        InserterPhase::TargetFull => target_full_rule(ins),
        InserterPhase::WaitingForSink => wait_for_sink_rule(ins, env),
        InserterPhase::Disabled => disabled_rule(ins, env),
    }
}

fn exit_and_enter(ins: &mut Inserter, env: &Env, from: InserterPhase, to: InserterPhase) {
    if from == InserterPhase::Swing {
        ins.swing_entered_tick = None;
        ins.swing_from = None;
    }
    match to {
        InserterPhase::Pickup => {
            pickup_enter(ins, env, from);
            ins.waits_for_sink = false;
        }
        InserterPhase::Drop => drop_enter(ins),
        InserterPhase::Swing => {
            ins.swing_entered_tick = Some(env.tick);
            ins.swing_from = Some(from);
            // a turning arm's swing is as long as its way: to the drop, or back to where its belt is in reach
            if let Some(arm) = ins.turning.as_mut() {
                arm.catch_up(env.tick, false);
                arm.shut = 0;
                arm.since_grab = 0;
                ins.swing_ticks = if from == InserterPhase::Pickup { arm.swing_out(env.tick) } else { arm.swing_back(env.tick) };
            }
        }
        _ => {}
    }
    ins.phase = to;
}

/// A change of phase as the observers are told it (after the status is written, before the exit and enter steps):
/// from, to, and `waits_for_sink` then
#[derive(Debug, Clone, Copy)]
pub struct Transition {
    pub from: u8,
    pub to: u8,
    pub waits_for_sink: bool,
    /// What the hand holds then
    pub held: Option<(Item, f64)>,
}

/// InserterArchetype.phaseRule: the status written, then the observers (the change is returned to the caller, which
/// counts it), then the exit and enter steps
pub fn phase_rule(ins: &mut Inserter, env: &mut Env) -> Option<Transition> {
    let from = ins.phase;
    let to = rule(ins, env)?;
    if to == from {
        return None;
    }
    ins.status = to;
    let told = Transition { from: from as u8, to: to as u8, waits_for_sink: ins.waits_for_sink, held: ins.held };
    exit_and_enter(ins, env, from, to);
    Some(told)
}

/// The reason the Hand's rules wrote for a change (`Hand.reasonId`, hand.ts 501-628; the pickup ports' `startsPickup`):
/// from the phases, what the hand held at the rule and what its source holds, none of which the exit and enter steps
/// change. A start of the pickup from idle (also after a swing back or from disabled on a clock of the game) names
/// what the source has: a belt nothing, a container its first carried item it has one of, a machine the held item's
/// or else its first carried item's quantity. None where the change has no reason the rules write (a change no arm names,
/// or a rule's premise that does not hold): the state transitions are then refused by name (`States::unexplained`).
pub fn hand_reason(ins: &Inserter, env: &Env, t: Transition) -> Option<Reason> {
    let from = InserterPhase::from_code(i64::from(t.from));
    let to = InserterPhase::from_code(i64::from(t.to))?;
    Some(match (from, to) {
        (Some(InserterPhase::WaitingForSink), InserterPhase::Pickup) => match t.held {
            None => Reason::NothingToWaitWith,
            Some((item, _)) => Reason::SinkTakesAgain { item },
        },
        (_, InserterPhase::Pickup) => match &ins.pickup {
            Pickup::Belt { .. } => Reason::PickupFromBelt,
            Pickup::Container { container, .. } => {
                let c = &env.containers[*container];
                let item = *ins.items.iter().find(|&&item| c.current_quantity(item) >= 1.0)?;
                Reason::ChestHas { item, quantity: c.current_quantity(item) }
            }
            Pickup::Machine { machine, .. } => {
                let m = &env.machines[*machine];
                let item = match t.held {
                    Some((item, _)) => item,
                    None => *ins.items.iter().find(|&&item| m.inventory.get(item) >= 1.0)?,
                };
                Reason::MachineHas { item, quantity: m.inventory.get(item) }
            }
        },
        (Some(InserterPhase::Pickup), InserterPhase::Swing) => {
            let (item, quantity) = t.held?;
            if quantity == ins.hand_size_of[item] {
                Reason::FullHand { item }
            } else {
                Reason::PartHand { item, quantity }
            }
        }
        (Some(InserterPhase::Pickup), InserterPhase::Disabled) => Reason::DisabledWhilePickingUp { item: t.held.map(|h| h.0), quantity: t.held.map_or(0.0, |h| h.1) },
        (Some(InserterPhase::Pickup), InserterPhase::WaitingForSink) => {
            let (item, quantity) = t.held?;
            Reason::SinkTakesNoMore { item, quantity }
        }
        (Some(InserterPhase::Swing), InserterPhase::Drop) => Reason::SwingToSink,
        (Some(InserterPhase::Swing), InserterPhase::Idle) => Reason::SwingToSource,
        (Some(InserterPhase::Drop), InserterPhase::Swing) => Reason::AllDropped,
        (Some(InserterPhase::Drop), InserterPhase::TargetFull) => Reason::ChestFull,
        (Some(InserterPhase::TargetFull), InserterPhase::Swing) => Reason::AllDroppedToChest,
        (Some(InserterPhase::WaitingForSink), InserterPhase::Disabled) => Reason::DisabledWhileWaiting,
        (Some(InserterPhase::Idle), InserterPhase::Disabled) => Reason::InserterDisabled,
        (Some(InserterPhase::Disabled), InserterPhase::Idle) => Reason::InserterEnabled,
        _ => return None,
    })
}

/// The state the game shows for an inserter (`factorioInserterState`, state/factorio-entity-state.ts 44-90), as a code
/// of `FACTORIO_STATE_NAMES`: with no listing as the state tracker asks it, with where the update list has it
/// (world/scheduling.rs `listing_of`) as the stock recorder asks it
pub fn shown_state(ins: &Inserter, machines: &[Machine], containers: &[Container], listing: Option<u8>) -> u8 {
    use crate::scheduling::{LISTED_ASLEEP_FOR_ITEMS, LISTED_UPDATE_LIST};
    use crate::states::{GAME_DISABLED, GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WORKING};
    if !ins.enabled {
        return GAME_DISABLED;
    }
    if listing == Some(LISTED_UPDATE_LIST) && ins.held.is_some() && (ins.status == InserterPhase::Idle || ins.status == InserterPhase::Disabled) {
        return GAME_WORKING;
    }
    // over a container it waits asleep: one that a take has woken is at work until its next update
    let over_container = matches!(ins.drop, Drop::Container { .. }) && (ins.status == InserterPhase::Drop || ins.status == InserterPhase::TargetFull);
    if listing == Some(LISTED_UPDATE_LIST) && ins.held.is_some() && over_container {
        return GAME_WORKING;
    }
    let shown = shown_while_enabled(ins, machines, containers);
    if listing == Some(LISTED_ASLEEP_FOR_ITEMS) && shown == GAME_WORKING {
        return if ins.held.is_none() { GAME_WAITING_FOR_SOURCE_ITEMS } else { GAME_WAITING_FOR_MORE_ITEMS };
    }
    shown
}

fn shown_while_enabled(ins: &Inserter, machines: &[Machine], containers: &[Container]) -> u8 {
    use crate::states::{GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WAITING_FOR_SPACE, GAME_WORKING};
    // sinkTakesNothing: a machine that takes no item, or a full chest that counts one item. A full container that keeps its
    // slots (a vehicle, a wagon, a silo) is not asked: a hand that is not over it shows its own work
    let sink_takes_nothing = || match &ins.drop {
        Drop::Machine { machine, .. } => machines[*machine].takes_nothing(),
        Drop::Container { container } => containers[*container].slots().is_none() && containers[*container].is_full(),
        Drop::Belt { .. } => false,
    };
    let waits = ins.status == InserterPhase::Idle || ins.status == InserterPhase::WaitingForSink || ins.status == InserterPhase::Disabled;
    match ins.held {
        None if sink_takes_nothing() => GAME_WAITING_FOR_SPACE,
        None if waits => GAME_WAITING_FOR_SOURCE_ITEMS,
        None => GAME_WORKING,
        Some(_) if waits => {
            if sink_takes_nothing() {
                GAME_WAITING_FOR_SPACE
            } else {
                GAME_WAITING_FOR_MORE_ITEMS
            }
        }
        Some((item, quantity)) => {
            let dropped_part = ins.status == InserterPhase::Drop && quantity < ins.hand_size_of[item];
            // it came to a full container in this update and sleeps there: its rule names the full target only when it is woken
            let came_to_full = ins.status == InserterPhase::Drop
                && matches!(ins.drop, Drop::Container { container } if containers[container].is_full_for(item));
            if dropped_part || came_to_full || ins.status == InserterPhase::TargetFull {
                GAME_WAITING_FOR_SPACE
            } else {
                GAME_WORKING
            }
        }
    }
}

/// Hand.step
#[inline]
pub fn phase_step(ins: &mut Inserter, env: &mut Env) -> Result<(), String> {
    match ins.phase {
        InserterPhase::Pickup => pickup_pickup(ins, env)?,
        InserterPhase::Drop | InserterPhase::TargetFull => drop_drop(ins, env)?,
        _ => {}
    }
    ins.after_swap = false;
    Ok(())
}

/// Hand.sleepReason, asked after the hand's step. `stayed`: its rule kept the phase in this update, so what the rule
/// read of the sink still holds; it is asked again in the next update
#[inline]
pub fn sleep_reason(ins: &mut Inserter, env: &Env, stayed: bool) -> Option<SleepReason> {
    if ins.phase == InserterPhase::Swing {
        return None;
    }
    // A hand sleeps from the very update in which it finds the container full, also with what is left after a part fitted
    if ins.phase == InserterPhase::Drop || ins.phase == InserterPhase::TargetFull {
        return (ins.held.is_some() && drop_full_for(ins, env)).then_some(SleepReason::DestinationFull);
    }
    if ins.phase == InserterPhase::Disabled || (ins.phase == InserterPhase::Idle && !asked(ins, env)) {
        return Some(SleepReason::ControlDisabled);
    }
    if let Some((item, quantity)) = ins.held {
        if quantity >= ins.hand_size_of[item] || ins.swings_part_hands {
            return None;
        }
    }
    // A hand that stayed idle just read this sink and stored its answer.
    // One that stayed waiting for a sink still holds a refused item.
    // Neither phase steps the hand or changes the sink.
    if stayed && ins.phase == InserterPhase::WaitingForSink {
        debug_assert!(ins.held.is_some_and(|(item, _)| !drop_takes(ins, env, item)));
        return Some(SleepReason::DestinationRefused);
    }
    let blocked = if stayed && ins.phase == InserterPhase::Idle {
        debug_assert_eq!(ins.saw_sink_blocked, !drop_accepts_hand(ins, env));
        ins.saw_sink_blocked
    } else {
        !drop_accepts_hand(ins, env)
    };
    if blocked || ins.held.is_some_and(|(item, _)| !drop_takes(ins, env, item)) {
        return Some(SleepReason::DestinationRefused);
    }
    if pickup_waits_for_items(ins, env) == Some(true) || container_wait(ins, env).is_some() {
        Some(SleepReason::SourceEmpty)
    } else {
        None
    }
}

/// InserterWakes.endOfTick
pub fn inserter_end_of_tick(ins: &mut Inserter, now: i64) {
    ins.enabled = shown_enabled(ins, now);
}

/// InserterWakes.shownEnabled: from the control, the status and the tick alone; a clock answers from its kept stretches
fn shown_enabled(ins: &mut Inserter, now: i64) -> bool {
    let (looks_ahead, game_clock, disabled) = (ins.control.looks_ahead, ins.control.is_game_clock, ins.status == InserterPhase::Disabled);
    let c = &mut ins.control;
    shown_by(looks_ahead, game_clock, disabled, |ticks| c.enabled_kept(now, ticks))
}

/// `shown_enabled` worked out without the kept stretches (check mode's walk of every inserter)
#[cfg(feature = "wakecheck")]
pub(super) fn shown_enabled_unkept(ins: &Inserter, now: i64) -> bool {
    let c = &ins.control;
    shown_by(c.looks_ahead, c.is_game_clock, ins.status == InserterPhase::Disabled, |ticks| c.enabled_in(now, ticks))
}

/// shownEnabled's rule, the control asked `ticks` after the tick by `ask`
#[inline(always)]
fn shown_by(looks_ahead: bool, game_clock: bool, disabled: bool, mut ask: impl FnMut(i64) -> bool) -> bool {
    if looks_ahead && game_clock {
        ask(1)
    } else if disabled {
        false
    } else if !looks_ahead {
        true
    } else {
        ask(0) && ask(1)
    }
}

/// `InserterArchetype.useControl`: the control, the phase IDLE, the hand's scratch set back (`HandScratch.reset`,
/// `after_swap` = the hand's notification scheduling, which a hand has only once a World bound it:
/// `Hand.useNotificationScheduling`; `first_world` is a swap before the context's first World)
pub fn use_control(ins: &mut Inserter, control: Control, first_world: bool) {
    ins.control = control;
    ins.phase = InserterPhase::Idle;
    ins.pickup_ticks = 0;
    ins.window_opened = false;
    ins.ticks_in_pickup = 0;
    ins.belt_grab_decided = true;
    ins.drop_ticks = 0;
    ins.saw_sink_blocked = false;
    ins.window_opens = false;
    ins.swing_entered_tick = None;
    ins.swing_from = None;
    if let Some(arm) = ins.turning.as_mut() {
        arm.lock = None;
        arm.since_grab = 0;
        arm.shut = 0;
    }
    if let Some(arm) = ins.arm.as_mut() {
        arm.lock = None;
    }
    ins.after_swap = ins.notification_scheduling && !first_world;
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::World;
    use super::super::tests::{belt_machine, clearing_a_machine, game_clock};

    /// An inserter of the kind beside a turbo belt whose two lanes are empty fed lanes, into a chest, with `held` iron
    /// plates in its hand over the belt: a part hand on a dry lane
    fn part_hand_on_a_dry_lane(prototype: &str, quality: &str, held: f64) -> (World, usize) {
        let (w, k) = part_hand_over_empty_lanes(prototype, quality, held);
        assert!(w.inserters[k].turning.is_some(), "an arm that turns and extends");
        (w, k)
    }

    fn part_hand_over_empty_lanes(prototype: &str, quality: &str, held: f64) -> (World, usize) {
        use crate::config::{build_of, config_of_value, world_of, RadiusTable};
        use crate::world::belts::Stock;
        let lane = serde_json::json!({"ingredient": {"name": "iron-plate", "quality": "normal"},"stack_size":4,"lane_end":{"kind":"infinite"}});
        let config = config_of_value(serde_json::json!({
            "setpoint":{"item": {"name": "iron-plate", "quality": "normal"},"items_per_second":1,"copies":1},
            "machines":[],
            "belts":[{"id":1,"type":"turbo-transport-belt","lanes":[lane.clone(), lane]}],
            "inserters":[{"id":1,"source":{"type":"belt","id":1,"near_lane":1,"pickup_length":1,"pickup_layout":"side-straight"},
                          "sink":{"type":"chest","id":1},"prototype":prototype,"quality":quality,"filters": [{"name": "iron-plate", "quality": "normal"}]}],
            "chests":[{"id":1,"type":"buffer-chest","storage_size":48,"item_filter": {"name": "iron-plate", "quality": "normal"},"prototype":"steel-chest"}]
        })).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let mut w = world_of(&build_of(&config, &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap().0;
        let k = w.inserters.iter().position(|ins| ins.from_belt).unwrap();
        let Pickup::Belt { stocks, .. } = &w.inserters[k].pickup else { unreachable!() };
        for &s in stocks.clone().iter() {
            w.belts.stocks[s] = Stock::Fed { stacks: vec![], speed: 32.0, length: 256.0, dead_end: false, tick: 0, seeded_at: 0, last_take_tick: f64::NEG_INFINITY };
        }
        let ins = &mut w.inserters[k];
        let iron = ins.items[0];
        ins.held = Some((iron, held));
        ins.phase = InserterPhase::Pickup;
        ins.status = InserterPhase::Pickup;
        (w, k)
    }

    /// The ticks a part hand stays over the dry lane before it turns to its sink; None when it has not left after `limit`
    fn ticks_over_the_belt(w: &mut World, k: usize, limit: i64) -> Option<i64> {
        (1..=limit).find(|_| {
            w.run_tick().unwrap();
            w.inserters[k].status == InserterPhase::Swing
        })
    }

    #[test]
    fn a_part_hand_on_a_dry_lane_leaves_after_its_wait_and_a_hand_that_waits_for_a_full_hand_stays() {
        use crate::world::belts::PART_HAND_WAIT;
        // a bulk inserter is never put to sleep with a part hand: its wait is counted in every update, and it leaves
        let (mut w, k) = part_hand_on_a_dry_lane("bulk-inserter", "legendary", 4.0);
        assert_eq!(ticks_over_the_belt(&mut w, k, 100), Some(PART_HAND_WAIT + 1));
        let (mut w, k) = part_hand_on_a_dry_lane("fast-inserter", "normal", 1.0);
        assert_eq!(ticks_over_the_belt(&mut w, k, 100), Some(PART_HAND_WAIT + 1));
        // a stack inserter of another quality than legendary waits until its hand is full
        let (mut w, k) = part_hand_on_a_dry_lane("stack-inserter", "normal", 4.0);
        assert_eq!(ticks_over_the_belt(&mut w, k, 200), None);
        assert_eq!(w.inserters[k].held.map(|held| held.1), Some(4.0));
    }

    #[test]
    fn a_calibrated_arm_gives_its_stack_up_while_the_supply_is_withheld() {
        // the near lane's stacks at tick 0, and what stands on each lane after ticks 9 and 10: the arm takes from the near one
        type Stacks = Vec<(f64, f64)>;
        let cases: [(Stacks, [[Stacks; 2]; 2]); 2] = [
            // at tick 9 a stack of each lane is at 232, the far one the stack behind the one the arm went for
            (vec![(304.0, 4.0)], [[vec![], vec![(168.0, 4.0), (232.0, 4.0)]], [vec![], vec![(160.0, 4.0)]]]),
            // at tick 9 the near stack is reached at once, at tick 10 the far stack behind is where the old one could have come to
            (vec![(264.0, 4.0), (328.0, 4.0)], [[vec![], vec![(168.0, 4.0), (232.0, 4.0)]], [vec![], vec![(160.0, 4.0), (224.0, 4.0)]]]),
        ];
        for (near_stacks, after) in cases {
            let (mut w, k) = part_hand_over_empty_lanes("stack-inserter", "legendary", 4.0);
            let Pickup::Belt { belt, ref stocks, .. } = w.inserters[k].pickup else { unreachable!() };
            let lanes = [stocks[0], stocks[1]];
            let iron = w.inserters[k].items[0];
            let fed = |stacks: Stacks| Stock::Fed { stacks, speed: 8.0, length: 256.0, dead_end: false, tick: 0, seeded_at: 0, last_take_tick: f64::NEG_INFINITY };
            w.belts.stocks[lanes[0]] = fed(near_stacks);
            w.belts.stocks[lanes[1]] = fed(vec![(240.0, 4.0), (304.0, 4.0)]);
            let arm = w.inserters[k].arm.as_mut().expect("the calibrated arm");
            // too far in for a stack of either lane
            (arm.radius, arm.last_move_tick) = (Some(100.0), 0.0);
            arm.lock = Some((1, 240.0));
            w.run_tick().unwrap();
            assert_eq!(w.inserters[k].arm.as_ref().unwrap().went_for(1), Some((1, 232.0)), "it goes on to the far lane's first stack");
            w.belts.belts[belt].withheld[iron] = true;
            for _ in 2..=8 { w.run_tick().unwrap(); }
            assert_eq!(w.inserters[k].held, Some((iron, 4.0)));
            w.belts.belts[belt].withheld[iron] = false;
            // between the two lanes
            w.inserters[k].arm.as_mut().unwrap().radius = Some(275.0);
            for (tick, expected) in (9..).zip(after) {
                w.run_tick().unwrap();
                assert_eq!(w.inserters[k].arm.as_ref().unwrap().went_for(tick), None, "tick {tick}");
                let standing = lanes.map(|stock| {
                    let mut stacks = Vec::new();
                    w.belts.stocks[stock].stacks_with(tick, &mut [], &mut stacks);
                    stacks
                });
                assert_eq!(standing, expected, "tick {tick}");
            }
        }
    }

    #[test]
    #[should_panic(expected = "A hand that holds item 0 cannot take item 1")]
    fn a_hand_that_holds_one_item_refuses_another() {
        let mut w = clearing_a_machine(false);
        w.inserters[0].held = Some((0, 4.0));
        let mut env = Env { casting: None, machines: &mut w.machines, containers: &mut w.containers, belts: &mut w.belts,
            sched: &mut w.sched, rule_read: None, tick: w.tick };
        take_into_hand(&mut w.inserters[0], &mut env, 1, 4.0);
    }

    #[test]
    fn a_new_control_sets_the_part_hand_wait_back() {
        let (mut w, k) = part_hand_on_a_dry_lane("bulk-inserter", "legendary", 4.0);
        for _ in 0..10 { w.run_tick().unwrap(); }
        let ins = &mut w.inserters[k];
        let arm = ins.turning.as_mut().unwrap();
        assert_eq!(arm.since_grab, 10);
        arm.lock = Some((0, 64.0));
        arm.shut = 1;
        use_control(ins, crate::world::Control::always(), false);
        let arm = ins.turning.as_ref().unwrap();
        assert_eq!((arm.since_grab, arm.shut, arm.lock), (0, 0, None));
        // the wait starts again: the whole of it passes before the hand leaves
        assert_eq!(ticks_over_the_belt(&mut w, k, 100), Some(crate::world::belts::PART_HAND_WAIT + 1));
    }

    #[test]
    fn the_part_hand_wait_is_part_of_the_state_that_the_repeat_detection_compares() {
        use crate::world::repeat_key::{key_into, StateKey};
        let key_of = |w: &mut World| {
            let mut key = StateKey::default();
            key_into(w, true, &mut key).unwrap();
            key
        };
        let (mut w, k) = part_hand_on_a_dry_lane("bulk-inserter", "legendary", 4.0);
        let before = key_of(&mut w);
        assert!(before == key_of(&mut w));
        w.inserters[k].turning.as_mut().unwrap().since_grab = 5;
        assert!(before != key_of(&mut w), "two states that differ in the wait alone are not the same state");
    }

    #[test]
    fn staying_idle_keeps_the_control_read_and_sink_flags_without_a_transition() {
        let mut w = clearing_a_machine(false);
        let sink = &mut w.machines[1];
        sink.inventory.set(sink.output_item.unwrap(), sink.ingredients_blocked_at);
        let read = std::cell::Cell::new(0);
        let hand = &mut w.inserters[0];
        let mut env = Env {
            casting: None,
            rule_read: Some(&read), machines: &mut w.machines, containers: &mut w.containers,
            belts: &mut w.belts, sched: &mut w.sched, tick: 1,
        };
        assert!(phase_rule(hand, &mut env).is_none());
        assert_eq!(read.get(), 2);
        assert!(hand.waits_for_sink && hand.saw_sink_blocked);
        assert_eq!((hand.phase, hand.status), (InserterPhase::Idle, InserterPhase::Idle));

        hand.control.kind = crate::world::ControlKind::Never;
        env.tick = 2;
        let transition = phase_rule(hand, &mut env).unwrap();
        assert_eq!((transition.from, transition.to), (0, 6));
        assert_eq!(read.get(), 1);
        assert!(!transition.waits_for_sink);
        assert_eq!(hand_reason(hand, &env, transition), Some(Reason::InserterDisabled));
        assert_eq!((hand.phase, hand.status), (InserterPhase::Disabled, InserterPhase::Disabled));
    }

    #[test]
    fn the_sink_answer_reused_by_a_hand_that_stayed_follows_a_sink_that_closes_and_opens() {
        let refused = Some(SleepReason::DestinationRefused);
        for part_hand in [false, true] {
            let mut w = clearing_a_machine(false);
            let hand = &mut w.inserters[0];
            hand.arm = None;
            let mut env = Env { casting: None, rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
                belts: &mut w.belts, sched: &mut w.sched, tick: 0 };
            env.machines[0].inventory.set(hand.items[0], 0.0);
            if part_hand {
                hand.held = Some((hand.items[0], 1.0));
                (hand.phase, hand.status) = (InserterPhase::WaitingForSink, InserterPhase::WaitingForSink);
            }
            let product = env.machines[1].output_item.unwrap();
            let limit = env.machines[1].ingredients_blocked_at;
            let mut stays = vec![];
            for stock in [limit, limit, 0.0, 0.0, limit, limit, 0.0] {
                env.tick += 1;
                env.machines[1].inventory.set(product, stock);
                let stayed = phase_rule(hand, &mut env).is_none();
                let reason = sleep_reason(hand, &env, stayed);
                assert_eq!(reason, sleep_reason(hand, &env, false), "tick {}, stayed {stayed}", env.tick);
                assert_eq!(reason == refused, stock == limit, "tick {}, stayed {stayed}", env.tick);
                stays.push(stayed);
            }
            assert!(stays[..2] == [true, true] && stays.contains(&!part_hand), "{stays:?}");
        }
    }

    #[test]
    fn the_game_state_distinguishes_the_sink_limits_hand_and_swing() {
        use crate::states::{GAME_DISABLED, GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SOURCE_ITEMS, GAME_WAITING_FOR_SPACE, GAME_WORKING};
        let mut w = belt_machine("electronic-circuit", 16);
        let k = w.inserters.iter().position(|ins| ins.from_belt).unwrap();
        let iron = w.inserters[k].items[0];
        let input = |w: &mut World, item: &str, fill: bool| {
            let m = &mut w.machines[0];
            let v = m.inputs.iter().find(|v| w.items[v.item].name == item).unwrap();
            m.inventory.set(v.item, if fill { v.limit } else { 0.0 });
        };
        let shown = |w: &World| shown_state(&w.inserters[k], &w.machines, &w.containers, None);
        w.inserters[k].enabled = false;
        w.inserters[k].status = InserterPhase::Swing;
        w.inserters[k].held = Some((iron, 16.0));
        assert_eq!(shown(&w), GAME_DISABLED);
        w.inserters[k].enabled = true;
        w.inserters[k].held = None;
        w.inserters[k].status = InserterPhase::Idle;
        input(&mut w, "iron-plate", true);
        assert_eq!(shown(&w), GAME_WAITING_FOR_SOURCE_ITEMS);
        input(&mut w, "copper-cable", true);
        assert_eq!(shown(&w), GAME_WAITING_FOR_SPACE);
        for (held, phase, free, full) in [(None, InserterPhase::Swing, GAME_WORKING, GAME_WAITING_FOR_SPACE),
            (Some((iron, 4.0)), InserterPhase::Idle, GAME_WAITING_FOR_MORE_ITEMS, GAME_WAITING_FOR_SPACE),
            (Some((iron, 16.0)), InserterPhase::Swing, GAME_WORKING, GAME_WORKING)] {
            w.inserters[k].held = held;
            w.inserters[k].status = phase;
            input(&mut w, "iron-plate", false);
            input(&mut w, "copper-cable", false);
            assert_eq!(shown(&w), free);
            input(&mut w, "iron-plate", true);
            input(&mut w, "copper-cable", true);
            assert_eq!(shown(&w), full);
        }
        let mut w = belt_machine("iron-gear-wheel", 16);
        let hand = w.inserters.iter_mut().find(|ins| !ins.from_belt).unwrap();
        hand.status = InserterPhase::Drop;
        for (amount, expected) in [(16.0, GAME_WORKING), (8.0, GAME_WAITING_FOR_SPACE), (0.0, GAME_WORKING)] {
            hand.held = (amount > 0.0).then_some((hand.items[0], amount));
            assert_eq!(shown_state(hand, &w.machines, &w.containers, None), expected);
        }
    }

    #[test]
    fn a_partly_loaded_hand_waits_at_the_output_block_and_keeps_its_previous_craft_wake() {
        let mut w = belt_machine("iron-gear-wheel", 16);
        let hand = w.inserters.iter_mut().find(|ins| ins.from_belt).unwrap();
        // The original direct hand port had no notification scheduler or pickup arm.
        hand.notification_scheduling = false;
        hand.arm = None;
        let mut env = Env { casting: None, rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
            belts: &mut w.belts, sched: &mut w.sched, tick: 0 };
        let limit = env.machines[0].ingredients_blocked_at;
        let output = env.machines[0].output_item.unwrap();
        for (amount, resumed, finished, expected) in [(0.0,false,false,4.0), (limit,false,false,4.0),
            (limit,false,false,4.0), (limit-1.0,true,false,4.0), (limit-1.0,false,false,8.0),
            (limit,false,false,8.0), (limit-1.0,true,true,12.0)] {
            env.machines[0].inventory.set(output, amount);
            env.machines[0].output_blocked_after_last_tick = finished;
            env.machines[0].finished_craft_in_last_tick = finished;
            if resumed { pickup_enter(hand, &env, InserterPhase::WaitingForSink); }
            env.tick += 1;
            pickup_pickup(hand, &mut env).unwrap();
            assert_eq!(hand.held.unwrap().1, expected, "belt hand at tick {}", env.tick);
        }
        let mut w = clearing_a_machine(false);
        let hand = &mut w.inserters[0];
        let mut env = Env { casting: None, rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
            belts: &mut w.belts, sched: &mut w.sched, tick: 0 };
        let source = env.machines[0].output_item.unwrap();
        let output = env.machines[1].output_item.unwrap();
        let limit = env.machines[1].ingredients_blocked_at;
        for (source_stock, sink_stock, expected) in [(5.0,0.0,5.0), (5.0,limit,5.0), (5.0,0.0,10.0)] {
            env.machines[0].inventory.set(source, source_stock);
            env.machines[1].inventory.set(output, sink_stock);
            pickup_pickup(hand, &mut env).unwrap();
            assert_eq!(hand.held.unwrap().1, expected);
        }
        let mut w = belt_machine("iron-gear-wheel", 12);
        let hand = w.inserters.iter_mut().find(|ins| ins.from_belt).unwrap();
        hand.arm = None;
        let mut env = Env { casting: None, rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
            belts: &mut w.belts, sched: &mut w.sched, tick: 0 };
        for expected in [4.0, 8.0, 12.0, 12.0] {
            env.tick += 1;
            pickup_pickup(hand, &mut env).unwrap();
            assert_eq!(hand.held.unwrap().1, expected);
        }
    }

    #[test]
    fn an_idle_hand_uses_the_previous_craft_and_the_relative_decider_order_when_the_block_lifts() {
        const D: Option<InserterPhase> = Some(InserterPhase::Disabled);
        const P: Option<InserterPhase> = Some(InserterPhase::Pickup);
        // Each row gives the window's opening tick, own and taker deciders, whether a craft finished
        // the previous tick, and each successive idle rule answer. The products are taken before look 2.
        let check = |base: &World, opens: Option<i64>, own: Option<f64>, taker: Option<f64>, finished: bool, expected: &[Option<InserterPhase>]| {
            let mut w = base.clone();
            let hand = &mut w.inserters[0];
            if let Some(at) = opens {
                hand.control = game_clock(20, vec![at], vec![19], 0);
                hand.control.decider_build_order = own;
            }
            let mut env = Env { casting: None, rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
                belts: &mut w.belts, sched: &mut w.sched, tick: 0 };
            for (index, &answer) in expected.iter().enumerate() {
                let m = &mut env.machines[1];
                env.tick = index as i64 + 1;
                m.output_blocked_after_last_tick = index <= 1;
                m.finished_craft_in_last_tick = index == 1 && finished;
                m.window_opening_take_decider = if index == 1 { taker } else { None };
                m.inventory.set(m.output_item.unwrap(), if index == 0 { m.ingredients_blocked_at } else { 0.0 });
                assert_eq!(idle_rule(hand, &env), answer, "tick {} opening {opens:?}, deciders {own:?}/{taker:?}, finished {finished}", env.tick);
            }
        };
        let machine = clearing_a_machine(false);
        check(&machine, None, None, None, false, &[None, None, P]);
        check(&machine, None, None, None, true, &[None, P]);
        check(&machine, Some(2), None, None, false, &[D, None, P]);
        check(&machine, Some(2), None, None, true, &[D, None]);
        check(&machine, Some(2), Some(1.0), Some(2.0), false, &[D, P]);
        check(&machine, Some(2), Some(1.0), Some(0.0), false, &[D, None, P]);
        check(&machine, Some(2), None, Some(2.0), false, &[D, None]);
        check(&machine, Some(2), Some(1.0), Some(-1.0), false, &[D, None]);
        check(&machine, Some(3), None, None, false, &[D, D, P]);
        let belt = clearing_a_machine(true);
        check(&belt, None, None, None, false, &[None, P, P, P]);
        check(&belt, Some(2), None, None, false, &[D, None, P, P]);
        check(&belt, Some(2), Some(0.0), Some(1.0), false, &[D, P]);
        check(&belt, Some(2), Some(1.0), Some(0.0), false, &[D, None, P]);
        // A hand first looking at the lifted block was never waiting. A hand that already waited one
        // extra look is free on the next take, even if the machine reached the block again in between.
        for already_waiting in [false, true] {
            let mut w = machine.clone();
            let hand = &mut w.inserters[0];
            let mut env = Env { casting: None, rule_read: None, machines: &mut w.machines, containers: &mut w.containers,
                belts: &mut w.belts, sched: &mut w.sched, tick: 1 };
            env.machines[1].output_blocked_after_last_tick = true;
            if already_waiting {
                let m = &mut env.machines[1];
                m.inventory.set(m.output_item.unwrap(), m.ingredients_blocked_at);
                assert_eq!(idle_rule(hand, &env), None);
                let m = &mut env.machines[1];
                m.inventory.set(m.output_item.unwrap(), 0.0);
                env.tick += 1;
                assert_eq!(idle_rule(hand, &env), None);
                env.tick += 1;
            }
            assert_eq!(idle_rule(hand, &env), P);
        }
    }
}
