//! In-memory projections used to detect fill and warm-up repeats.
#![forbid(unsafe_code)]

use crate::world::{ContainerKind, ControlKind, Drill, Drop, Inventory, Item, Pickup, Target, World, InserterPhase};

/// JavaScript numeric text coalesces both signed zeros and every NaN payload.
pub fn word(x: f64) -> u64 {
    if x == 0.0 {
        0
    } else if x.is_nan() {
        f64::NAN.to_bits()
    } else {
        x.to_bits()
    }
}

/// A number formatted inside a JSON array also coalesces every nonfinite value to null.
fn json_word(x: f64) -> u64 {
    if x.is_finite() {
        word(x)
    } else {
        0x7ff8_0000_0000_0001
    }
}

fn progress_word(progress: f64) -> u64 {
    word((progress / 1e-9).round())
}

type InventoryKey = Vec<(Item, u64)>;

fn inventory_key(inventory: &Inventory, sorted: bool) -> InventoryKey {
    let mut rows: Vec<_> = inventory.records.iter().map(|&(item, n)| (item, json_word(n))).collect();
    if sorted {
        rows.sort_by_key(|r| r.0);
    }
    rows
}

/// The belt diagnostic exposes the normalized inventory records as length, item and value words.
pub fn inventory_words(inventory: &Inventory, out: &mut Vec<u64>) {
    let rows = inventory_key(inventory, true);
    out.push(rows.len() as u64);
    out.extend(rows.into_iter().flat_map(|(item, n)| [item as u64, n]));
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct ContainerKey {
    inventory: InventoryKey,
    withheld: Vec<Item>,
    refused: Vec<Item>,
    slots: Option<Vec<Option<(Item, u64)>>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct MachineKey {
    inventory: InventoryKey,
    self_inventory: InventoryKey,
    fuel: InventoryKey,
    status: u8,
    crafting: bool,
    progress: u64,
    pending_output: u64,
    bonus: u64,
    carry: Vec<(usize, u64)>,
    output_blocked: bool,
    finished: bool,
    started: bool,
    burner: Option<[u64; 2]>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum DropKey {
    Waiting,
    Belt,
    Timed(u64),
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum PickupKey {
    Timed(u64),
    Belt { grab_decided: bool, after_swap: bool },
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct HandKey {
    inventory: InventoryKey,
    phase: u8,
    saw_sink_blocked: bool,
    window_opens: bool,
    entered: Option<u64>,
    from: Option<u8>,
    drop: DropKey,
    pickup: PickupKey,
    status: u8,
    waits_for_sink: bool,
    held: Option<(Item, u64)>,
    arm: Option<(Option<u64>, bool)>,
    /// A turning arm: angle, radius, last turn, the stack it goes for, its waits, its swing's length, how long ago it
    /// was brought up
    turning: Option<[u64; 9]>,
    enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct DrillKey {
    held: InventoryKey,
    status: u8,
    progress: u64,
    next_mine: Option<u8>,
    bonus: u64,
    buffer: Option<u64>,
    attempted_drop: bool,
    last_update_blocked: bool,
}

#[derive(Default, Debug, Clone, PartialEq, Eq, Hash)]
struct SchedulerKey {
    active: Vec<(usize, bool)>,
    remaining: Option<Vec<usize>>,
    channels: Vec<(usize, Vec<usize>)>,
    leaving: Vec<usize>,
    updating: Option<(usize, bool)>,
}

/// A comparison is always within one build. Belt and controller words are also recorded as public observations.
#[derive(Default, Debug, Clone, PartialEq, Eq, Hash)]
pub struct StateKey {
    belts: Vec<u64>,
    fluid_stock: Vec<u64>,
    containers: Vec<ContainerKey>,
    machines: Vec<MachineKey>,
    hands: Vec<HandKey>,
    drills: Vec<DrillKey>,
    scheduler: SchedulerKey,
    controls: Vec<u64>,
    disturbances: Vec<(i64, usize, bool)>,
    pub(crate) probe: Option<u64>,
}

/// How far an unrounded field may move and still be the same state. Floating-point
/// drift around a long orbit reaches about 4e-12; the key itself rounds to 1e-9.
const EXACT_GUARD_TOLERANCE: f64 = 1e-10;

/// The fields that the loss key rounds. A matching key can still lie on the
/// other side of a crafting threshold.
pub(crate) struct ExactGuard {
    machines: Vec<MachineGuard>,
    drills: Vec<(f64, f64)>,
    pools: Vec<(f64, f64)>,
}

struct MachineGuard {
    seconds: f64,
    recipe_seconds: f64,
    bonus_progress: f64,
    bonus_ready: bool,
    next_tick_craft_ready: bool,
}

impl MachineGuard {
    fn read(machine: &crate::world::Machine) -> Self {
        // Keep the arithmetic in Machine::powered_share_now and
        // Machine::crafting_tick, including the order of the operations.
        let powered_share = machine.burner.as_ref().map_or(machine.powered_share, |b| {
            libm::fminimum(1.0, b.energy_buffer_mj / b.energy_per_tick)
        });
        let step = (machine.crafting_speed * powered_share) / 60.0;
        Self {
            seconds: machine.seconds,
            recipe_seconds: machine.recipe_seconds,
            bonus_progress: machine.bonus_progress,
            bonus_ready: machine.bonus_progress >= 1.0 - 1e-9,
            next_tick_craft_ready: machine.recipe_seconds - machine.seconds <= step,
        }
    }
}

impl ExactGuard {
    pub(crate) fn read(world: &World) -> Self {
        Self {
            machines: world.machines.iter().map(MachineGuard::read).collect(),
            drills: world.drills.iter().filter(|d| matches!(d.target, Target::Belt { .. }))
                .map(|d| (d.progress, d.mining_time)).collect(),
            pools: world.casting.iter().flat_map(|stock| &stock.pools)
                .map(|pool| (pool.available, pool.paid)).collect(),
        }
    }

    pub(crate) fn matches(&self, world: &World) -> bool {
        fn near(a: f64, b: f64) -> bool {
            (a - b).abs() <= EXACT_GUARD_TOLERANCE
        }
        self.machines.len() == world.machines.len()
            && self.machines.iter().zip(&world.machines).all(|(before, machine)| {
                let now = MachineGuard::read(machine);
                before.bonus_ready == now.bonus_ready && before.next_tick_craft_ready == now.next_tick_craft_ready
                    && near(before.seconds / before.recipe_seconds, now.seconds / now.recipe_seconds)
                    && near(before.bonus_progress, now.bonus_progress)
            })
            && self.drills.len() == world.drills.iter().filter(|d| matches!(d.target, Target::Belt { .. })).count()
            && self.drills.iter().zip(world.drills.iter().filter(|d| matches!(d.target, Target::Belt { .. })))
                .all(|(&(progress, mining_time), drill)| near(progress / mining_time, drill.progress / drill.mining_time))
            && self.pools.len() == world.casting.as_ref().map_or(0, |stock| stock.pools.len())
            && self.pools.iter().zip(world.casting.iter().flat_map(|stock| &stock.pools))
                .all(|(&(available, paid), pool)| near(available, pool.available) && near(paid, pool.paid))
    }

    pub(crate) fn heap_bytes(&self) -> usize {
        allocated(&self.machines) + allocated(&self.drills) + allocated(&self.pools)
    }
}

fn allocated<T>(items: &Vec<T>) -> usize {
    items.capacity() * std::mem::size_of::<T>()
}

impl StateKey {
    /// The allocation behind a saved key, including the inventories and the
    /// variable parts of the scheduler.
    pub(crate) fn heap_bytes(&self) -> usize {
        allocated(&self.belts) + allocated(&self.fluid_stock) + allocated(&self.controls) + allocated(&self.disturbances)
            + allocated(&self.containers) + self.containers.iter().map(|c| {
                allocated(&c.inventory) + allocated(&c.withheld) + allocated(&c.refused) + c.slots.as_ref().map_or(0, allocated)
            }).sum::<usize>()
            + allocated(&self.machines) + self.machines.iter().map(|m| {
                allocated(&m.inventory) + allocated(&m.self_inventory) + allocated(&m.fuel) + allocated(&m.carry)
            }).sum::<usize>()
            + allocated(&self.hands) + self.hands.iter().map(|h| allocated(&h.inventory)).sum::<usize>()
            + allocated(&self.drills) + self.drills.iter().map(|d| allocated(&d.held)).sum::<usize>()
            + allocated(&self.scheduler.active) + self.scheduler.remaining.as_ref().map_or(0, allocated)
            + allocated(&self.scheduler.channels) + self.scheduler.channels.iter().map(|(_, c)| allocated(c)).sum::<usize>()
            + allocated(&self.scheduler.leaving)
    }
}

/// Taking a key advances the belt state to the current tick. The fill ignores control latches, budgets and shared lanes.
pub fn key_into(world: &mut World, fill: bool, key: &mut StateKey) -> Result<(), String> {
    project(world, fill, !fill, key)
}

/// Loss recovery compares belt-fed drill progress at the same precision as machine progress.
/// Keep the number of working ticks to the next stone exact even near a mining threshold.
pub(crate) fn loss_key_into(world: &mut World, key: &mut StateKey) -> Result<(), String> {
    key_into(world, false, key)?;
    for (drill, row) in world.drills.iter().zip(&mut key.drills) {
        if let Some(delay) = belt_drill_mining_delay(drill) {
            row.progress = progress_word(drill.progress / drill.mining_time);
            row.next_mine = Some(delay);
        }
    }
    Ok(())
}

fn belt_drill_mining_delay(drill: &Drill) -> Option<u8> {
    if !matches!(drill.target, Target::Belt { .. }) || drill.energy.is_some() || drill.bonus_step != 0.0 {
        return None;
    }
    let mut progress = drill.progress;
    // Use the same additions and threshold as Drill::tick. Slow drills keep their exact key.
    for ticks in 1..=u8::MAX {
        progress += drill.step;
        if progress >= drill.mining_time {
            return Some(ticks);
        }
    }
    None
}

fn project(world: &mut World, fill: bool, controls: bool, key: &mut StateKey) -> Result<(), String> {
    let tick = world.tick;
    key.belts.clear();
    world.belts.key_into(tick, &mut key.belts)?;
    key.containers.clear();
    key.containers.extend(world.containers.iter().map(|c| {
        let sorted = |items: &[Item]| {
            let mut items = items.to_vec();
            items.sort_unstable();
            items
        };
        let cells = match &c.kind {
            ContainerKind::Slots { slots, .. } => Some(slots.as_slice()),
            ContainerKind::Weight(w) => Some(w.slots.as_slice()),
            _ => None,
        };
        let slots = match cells {
            Some([]) if matches!(c.kind, ContainerKind::Weight(_)) => Some(vec![None]),
            Some(slots) => Some(slots.iter().map(|s| s.item.map(|i| (i, word(f64::from(s.count))))).collect()),
            None => None,
        };
        ContainerKey {
            inventory: inventory_key(&c.inventory, true),
            withheld: sorted(&c.withheld),
            refused: sorted(&c.refused),
            slots,
        }
    }));
    key.fluid_stock.clear();
    if let Some(casting) = &world.casting {
        for (machine, port) in casting.ports.iter().enumerate() {
            if matches!(port, Some(crate::fluid::pacing::CastingPort::Consumer { .. })) {
                key.fluid_stock.push(if casting.phase_fixed[machine] { 2 }
                    else { u64::from(world.machines[machine].crafts_started > 0) });
            }
        }
        key.fluid_stock.extend(casting.pools.iter().flat_map(|pool| [progress_word(pool.available), progress_word(pool.paid)]));
    }
    key.machines.clear();
    key.machines.extend(world.machines.iter().map(|m| {
        MachineKey {
            inventory: inventory_key(&m.inventory, true),
            self_inventory: inventory_key(&m.self_inventory, false),
            fuel: inventory_key(&m.fuel_inventory, true),
            status: m.status as u8,
            crafting: m.seconds > 0.0,
            progress: progress_word(m.seconds / m.recipe_seconds),
            pending_output: word(m.pending_output),
            bonus: progress_word(m.bonus_progress),
            carry: m
                .carry
                .iter()
                .enumerate()
                .filter(|(_, c)| **c >= 0.0)
                .map(|(i, &c)| (i, json_word(c)))
                .collect(),
            output_blocked: m.output_blocked_after_last_tick,
            finished: m.finished_craft_in_last_tick,
            started: m.started_craft_in_last_tick,
            burner: m.burner.as_ref().map(|b| [word(b.energy_remaining_mj), word(b.energy_buffer_mj)]),
        }
    }));
    key.hands.clear();
    key.hands.extend(world.inserters.iter().map(|ins| HandKey {
        inventory: inventory_key(&ins.inventory, true),
        phase: ins.phase as u8,
        saw_sink_blocked: ins.saw_sink_blocked,
        window_opens: ins.window_opens,
        entered: ins.swing_entered_tick.map(|t| word((t - tick) as f64)),
        from: ins.swing_from.map(|phase| phase as u8),
        drop: match ins.drop {
            // A blocked chest drop can count wait ticks forever. They do not affect release.
            _ if (fill || world.casting.is_some()) && ins.phase == InserterPhase::TargetFull => DropKey::Waiting,
            Drop::Belt { .. } => DropKey::Belt,
            _ => DropKey::Timed(word(ins.drop_ticks as f64)),
        },
        pickup: match ins.pickup {
            Pickup::Belt { .. } => PickupKey::Belt {
                grab_decided: ins.belt_grab_decided,
                after_swap: ins.after_swap,
            },
            _ => PickupKey::Timed(word(ins.pickup_ticks as f64)),
        },
        status: ins.status as u8,
        waits_for_sink: ins.waits_for_sink,
        held: ins.held.map(|(i, n)| (i, json_word(n))),
        arm: match (ins.held, &ins.arm) {
            (Some((i, n)), Some(arm)) if n < ins.hand_size_of[i] => Some((arm.radius.map(word), arm.last_move_tick == tick as f64)),
            _ => None,
        },
        turning: ins.turning.as_ref().map(|arm| turning_key(arm, ins.held.is_some(), ins.swing_ticks, tick)),
        enabled: ins.enabled,
    }));
    key.drills.clear();
    key.drills.extend(world.drills.iter().map(|d| DrillKey {
        held: inventory_key(&d.held, true),
        status: d.status,
        progress: word(d.progress),
        next_mine: None,
        bonus: word(d.bonus),
        buffer: d.energy.as_ref().map(|e| word(e.buffer)),
        attempted_drop: d.attempted_drop,
        last_update_blocked: d.last_update_blocked,
    }));
    let s = &world.sched;
    key.scheduler = SchedulerKey {
        active: s.active_order().into_iter().map(|m| (m, s.is_pending(m))).collect(),
        remaining: s.remaining_updates().map(<[usize]>::to_vec),
        channels: s
            .channels
            .iter()
            .enumerate()
            .filter(|(_, channel)| channel.size > 0)
            .map(|(i, _)| (i, s.waiters(i)))
            .collect(),
        leaving: s.members.iter().enumerate().filter_map(|(i, m)| m.leaving.then_some(i)).collect(),
        updating: s.updating.map(|i| {
            (
                i,
                world.inserters[s.members[i].inserter].items_picked_up > s.updating_pickups_before,
            )
        }),
    };
    key.controls.clear();
    key.probe = None;
    if controls {
        world.belts.lanes_key_into(tick, &mut key.controls);
        let controls = world.inserters.iter().map(|ins| (&ins.control.kind, ins.items_picked_up))
            .chain(world.drills.iter().map(|drill| (&drill.control.kind, 0.0)));
        for (control, picked_up) in controls {
            match control {
                ControlKind::Clock { dark_until, offset, .. } =>
                    key.controls.push((dark_until - (tick + offset)).max(0) as u64),
                ControlKind::FloatClock(c) =>
                    key.controls.push((c.dark_until - (tick + c.offset)).max(0) as u64),
                ControlKind::Latch { latched, .. } => key.controls.push(*latched as u64),
                ControlKind::Planned(nodes) => crate::planning::key_words(nodes, 0, tick, picked_up, &word, &mut key.controls),
                _ => {}
            }
        }
    }
    key.disturbances.clear();
    key.disturbances.extend(world.disturb.iter()
        .filter(|&&(at, _, _)| at > tick)
        .map(|&(at, lane, open)| (at - tick, lane, open)));
    Ok(())
}

/// Flatten the existing observations only when a caller requests a key on the wire.
pub(crate) fn observed_words(world: &mut World, controls: bool) -> Result<Vec<u64>, String> {
    let mut key = StateKey::default();
    project(world, false, controls, &mut key)?;
    let mut words = std::mem::take(&mut key.belts);
    key.entity_words(|part| words.extend_from_slice(part));
    words.extend(key.fluid_stock);
    words.extend(key.controls);
    words.extend(key.disturbances.into_iter().flat_map(|(after, lane, open)| [after as u64, lane as u64, u64::from(open)]));
    Ok(words)
}

impl StateKey {
    #[cfg(test)]
    pub(crate) fn with_probe(count: u64) -> Self {
        Self {
            probe: Some(count),
            ..Self::default()
        }
    }

    fn entity_words(&self, mut emit: impl FnMut(&[u64])) {
        fn records(out: &mut Vec<u64>, items: &[(usize, u64)]) {
            out.push(items.len() as u64);
            out.extend(items.iter().flat_map(|&(id, n)| [id as u64, n]));
        }
        fn ids(out: &mut Vec<u64>, items: &[usize]) {
            out.push(items.len() as u64);
            out.extend(items.iter().map(|&i| i as u64));
        }
        fn optional<const N: usize>(out: &mut Vec<u64>, row: Option<[u64; N]>) {
            out.push(row.is_some() as u64);
            if let Some(values) = row {
                out.extend(values);
            }
        }
        let mut row = Vec::new();
        for c in &self.containers {
            row.clear();
            records(&mut row, &c.inventory);
            ids(&mut row, &c.withheld);
            ids(&mut row, &c.refused);
            if let Some(slots) = &c.slots {
                row.push(slots.len() as u64);
                for &slot in slots {
                    optional(&mut row, slot.map(|(i, n)| [i as u64, n]));
                }
            }
            emit(&row);
        }
        for m in &self.machines {
            row.clear();
            for inv in [&m.inventory, &m.self_inventory, &m.fuel] {
                records(&mut row, inv);
            }
            row.extend([m.status as u64, m.crafting as u64, m.progress, m.pending_output, m.bonus]);
            records(&mut row, &m.carry);
            row.extend([m.output_blocked as u64, m.finished as u64, m.started as u64]);
            if let Some(b) = m.burner {
                row.extend(b);
            }
            emit(&row);
        }
        for hand in &self.hands {
            row.clear();
            records(&mut row, &hand.inventory);
            row.extend([hand.phase as u64, hand.saw_sink_blocked as u64, hand.window_opens as u64]);
            optional(&mut row, hand.entered.map(|t| [t]));
            optional(&mut row, hand.from.map(|k| [k as u64]));
            match hand.drop {
                DropKey::Waiting => row.push(0),
                DropKey::Belt => row.push(1),
                DropKey::Timed(t) => row.extend([1, t]),
            }
            match hand.pickup {
                PickupKey::Timed(t) => row.push(t),
                PickupKey::Belt { grab_decided, after_swap } => row.extend([grab_decided as u64, after_swap as u64]),
            }
            row.extend([hand.status as u64, hand.waits_for_sink as u64]);
            optional(&mut row, hand.held.map(|(i, n)| [i as u64, n]));
            match hand.arm {
                None => row.push(0),
                Some((None, moved)) => row.extend([1, moved as u64]),
                Some((Some(radius), moved)) => row.extend([2, radius, moved as u64]),
            }
            optional(&mut row, hand.turning);
            row.push(hand.enabled as u64);
            emit(&row);
        }
        for d in &self.drills {
            row.clear();
            records(&mut row, &d.held);
            row.extend([d.status as u64, d.progress, d.bonus]);
            row.extend(d.buffer);
            row.extend([u64::from(d.attempted_drop), u64::from(d.last_update_blocked)]);
            emit(&row);
        }
        row.clear();
        let s = &self.scheduler;
        row.push(s.active.len() as u64);
        row.extend(s.active.iter().flat_map(|&(i, pending)| [i as u64, pending as u64]));
        row.push(s.remaining.is_some() as u64);
        if let Some(rest) = &s.remaining {
            ids(&mut row, rest);
        }
        for (i, waiters) in &s.channels {
            row.push(*i as u64 + 1);
            ids(&mut row, waiters);
        }
        row.push(0);
        row.extend(s.leaving.iter().map(|&i| i as u64 + 1));
        row.push(0);
        optional(&mut row, s.updating.map(|(i, picked)| [i as u64, picked as u64]));
        emit(&row);
    }
}
/// The individual belt keys used in a capped fill's diagnostic and the cold-start phase replay.
/// The same flat-key writer takes each belt's inventory, lanes, local drops and pickup stocks.
pub(crate) fn belt_keys(world: &World) -> Result<Vec<Vec<u64>>, String> {
    let all = &world.belts;
    let first_output = all.traffics.iter().position(|t| t.output_drop.is_some());
    let mut keys = Vec::with_capacity(all.belts.len());
    for (bi, belt) in all.belts.iter().enumerate() {
        let mut traffic: Vec<usize> = belt.lanes.iter().map(|&lane| all.lanes[lane].shared).collect();
        let mut pickups = Vec::new();
        for arm in &world.inserters {
            if let Pickup::Belt { belt, stocks, .. } = &arm.pickup {
                if bi == *belt {
                    pickups.extend(stocks.iter().copied());
                }
            }
            if let Drop::Belt { belt, traffics, .. } = &arm.drop {
                if bi == *belt {
                    traffic.extend(traffics.iter().copied());
                }
            }
        }
        traffic.sort_unstable();
        traffic.dedup();
        pickups.sort_unstable();
        pickups.dedup();
        let mut belt_parts = crate::belts::Belts {
            belts: vec![belt.clone()],
            lanes: belt.lanes.iter().map(|&i| all.lanes[i].clone()).collect(),
            traffics: traffic
                .into_iter()
                .filter(|&i| all.traffics[i].output_drop.is_none() || Some(i) == first_output)
                .map(|i| all.traffics[i].clone())
                .collect(),
            stocks: pickups.iter().map(|&i| all.stocks[i].clone()).collect(),
            shared_lanes: all.shared_lanes.clone(),
            output_belt: all.output_belt.clone(),
            ..Default::default()
        };
        let mut words = vec![];
        belt_parts.key_into(world.tick, &mut words)?;
        keys.push(words);
    }
    Ok(keys)
}

/// A turning arm's part of the key. Its counters are read against a limit only, so they stop at it. The updates since
/// the arm was last brought up move only an empty hand, towards its pickup position, and no more once it is there: they
/// count up to the update that brings it there. A hand that holds items is the same however long it has stood.
fn turning_key(arm: &crate::world::belts::TurningArm, holds: bool, swing_ticks: i64, tick: i64) -> [u64; 9] {
    let (lane, position) = arm.lock.map_or((u64::MAX, 0), |(lane, position)| (lane as u64, word(position)));
    let since = match arm.at {
        None => u64::MAX,
        Some(at) if at >= tick => (tick - at) as u64,
        Some(_) if holds => 0,
        Some(at) => {
            let (mut next, mut steps) = (arm.clone(), 1);
            while steps < tick - at && !next.step(0.0, next.reach, false) {
                steps += 1;
            }
            steps as u64
        }
    };
    let since_grab = arm.since_grab.min(crate::world::belts::PART_HAND_WAIT) as u64;
    [word(arm.angle), word(arm.radius), word(arm.turned), lane, position, since_grab, arm.shut.min(1) as u64, swing_ticks as u64, since]
}

/// The labelled values Brent last compared, in the same order as the fill report.
pub(crate) fn fill_components(world: &mut World) -> Result<Vec<Vec<u64>>, String> {
    let mut key = StateKey::default();
    key_into(world, true, &mut key)?;
    let mut parts = belt_keys(world)?;
    key.entity_words(|words| parts.push(words.to_vec()));
    Ok(parts)
}

#[cfg(test)]
mod drill_tests {
    use super::*;
    use crate::world::Control;

    #[test]
    fn pending_disturbances_are_relative_and_keep_application_order() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        let read = |world: &mut World| {
            let mut key = StateKey::default();
            key_into(world, false, &mut key).unwrap();
            (key, observed_words(world, true).unwrap())
        };
        let (key, words) = read(&mut world);
        world.disturb = vec![(1, 0, false), (1, 0, true)];
        let (pending_key, pending_words) = read(&mut world);
        assert_ne!(pending_key, key);
        assert_ne!(pending_words, words);
        world.disturb.reverse();
        assert_ne!(read(&mut world), (pending_key, pending_words));
        world.tick = 1;
        let elapsed = read(&mut world);
        world.disturb.clear();
        assert_eq!(elapsed, read(&mut world));
    }

    #[test]
    fn the_mining_delay_distinguishes_progress_on_opposite_sides_of_a_threshold() {
        let mut drill = Drill {
            item: 0,
            status: 0,
            held: Inventory { records: vec![], constant: false, writes: 0 },
            progress: 0.75 - 1e-12,
            bonus: 0.0,
            mining_time: 1.0,
            step: 0.25,
            bonus_step: 0.0,
            results_placed: 0.0,
            target: Target::Belt { belt: 0, lane: 0, spot: 0.0, stack: 4.0 },
            control: Control::always(),
            energy: None,
            attempted_drop: false,
            last_update_blocked: false,
            reports_chest_refusal: false,
        };
        assert_eq!(progress_word(drill.progress), progress_word(0.75));
        assert_ne!(progress_word(0.75 + 0.6e-9), progress_word(0.75));
        assert_eq!(belt_drill_mining_delay(&drill), Some(2));
        drill.progress = 0.75;
        assert_eq!(belt_drill_mining_delay(&drill), Some(1));
    }

    #[test]
    fn both_drill_waiting_flags_change_the_key_and_its_words() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        world.drills.push(Drill {
            item: 0, status: 0, held: Inventory { records: vec![], constant: false, writes: 0 },
            progress: 0.0, bonus: 0.0,
            mining_time: 1.0, step: 0.25, bonus_step: 0.0, results_placed: 0.0,
            target: Target::Belt { belt: 0, lane: 0, spot: 0.0, stack: 4.0 },
            control: Control::always(), energy: None, attempted_drop: false,
            last_update_blocked: false, reports_chest_refusal: false,
        });
        let read = |world: &mut World| {
            let mut key = StateKey::default();
            key_into(world, false, &mut key).unwrap();
            (key, observed_words(world, true).unwrap())
        };
        let (key, words) = read(&mut world);
        for (attempted_drop, last_update_blocked) in [(true, false), (false, true)] {
            world.drills[0].attempted_drop = attempted_drop;
            world.drills[0].last_update_blocked = last_update_blocked;
            let (changed_key, changed_words) = read(&mut world);
            assert_ne!(changed_key, key);
            assert_ne!(changed_words, words);
        }
    }
}

#[cfg(test)]
mod turning_arm_tests {
    use super::*;

    fn hand(turning: Option<[u64; 9]>) -> HandKey {
        HandKey {
            inventory: inventory_key(&crate::world::Inventory { records: vec![], constant: false, writes: 0 }, true),
            phase: 0,
            saw_sink_blocked: false,
            window_opens: false,
            entered: None,
            from: None,
            drop: DropKey::Waiting,
            pickup: PickupKey::Belt { grab_decided: true, after_swap: false },
            status: 0,
            waits_for_sink: false,
            held: None,
            arm: None,
            turning,
            enabled: true,
        }
    }

    /// The fill's report of what still changes at its cap reads the same arm state as the repeat key
    #[test]
    fn the_words_of_a_hand_hold_its_turning_arm() {
        let words = |turning| {
            let key = StateKey { hands: vec![hand(turning)], ..StateKey::default() };
            let mut parts: Vec<Vec<u64>> = Vec::new();
            key.entity_words(|part| parts.push(part.to_vec()));
            parts
        };
        assert_ne!(words(Some([1, 2, 3, 4, 5, 6, 7, 8, 9])), words(Some([1, 2, 3, 4, 5, 6, 7, 8, 10])));
        assert_ne!(words(Some([0; 9])), words(None));
    }

    #[test]
    fn an_arm_that_stands_has_the_same_key_however_long_it_stood() {
        use crate::world::belts::{TurningArm, PART_HAND_WAIT};
        let mut arm = TurningArm::new(0.014, 0.03, 1.0, 1.2, 1.0, 128.0, 0);
        (arm.angle, arm.radius, arm.at) = (0.5, 1.2, Some(100));
        // over a full chest with its hand: the updates since it came there do not count
        assert_eq!(turning_key(&arm, true, 30, 200), turning_key(&arm, true, 30, 90_000));
        // an empty hand on its way back is moved by every update since, until it is on its pickup position
        assert_ne!(turning_key(&arm, false, 30, 101), turning_key(&arm, false, 30, 102));
        assert_ne!(turning_key(&arm, false, 30, 102), turning_key(&arm, false, 30, 103));
        assert_eq!(turning_key(&arm, false, 30, 200), turning_key(&arm, false, 30, 90_000));
        // the update that brings it there is the last that counts: 0.5 of a turn at 0.014 an update
        let mut there = arm.clone();
        let steps = (1..).find(|_| there.step(0.0, there.reach, false)).unwrap();
        assert_ne!(turning_key(&arm, false, 30, 100 + steps - 1), turning_key(&arm, false, 30, 100 + steps));
        assert_eq!(turning_key(&arm, false, 30, 100 + steps), turning_key(&arm, false, 30, 100 + steps + 1));
        // an empty hand on its pickup position is not moved
        (arm.angle, arm.radius) = (0.0, 1.0);
        assert_eq!(turning_key(&arm, false, 30, 101), turning_key(&arm, false, 30, 90_000));
        // a swing that still runs is as far from its end as the key says
        arm.at = Some(210);
        assert_ne!(turning_key(&arm, true, 30, 200), turning_key(&arm, true, 30, 201));
        // the counters stop at the limit they are read against
        arm.at = Some(100);
        (arm.since_grab, arm.shut) = (PART_HAND_WAIT, 1);
        let at_limit = turning_key(&arm, true, 30, 200);
        (arm.since_grab, arm.shut) = (PART_HAND_WAIT + 500, 2);
        assert_eq!(turning_key(&arm, true, 30, 200), at_limit);
        arm.since_grab = PART_HAND_WAIT - 1;
        assert_ne!(turning_key(&arm, true, 30, 200), at_limit);
    }
}
