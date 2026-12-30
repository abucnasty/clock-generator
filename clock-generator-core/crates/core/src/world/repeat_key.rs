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
pub(crate) fn json_word(x: f64) -> u64 {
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

fn inventory_key(inventory: &Inventory, sorted: bool, encode: fn(f64) -> u64) -> InventoryKey {
    let mut rows: Vec<_> = inventory.records.iter().map(|&(item, n)| (item, encode(n))).collect();
    if sorted {
        rows.sort_by_key(|r| r.0);
    }
    rows
}

/// The belt diagnostic exposes the normalized inventory records as length, item and value words.
pub fn inventory_words(inventory: &Inventory, out: &mut Vec<u64>) {
    inventory_words_with(inventory, out, json_word);
}

pub(crate) fn inventory_words_with(inventory: &Inventory, out: &mut Vec<u64>, encode: fn(f64) -> u64) {
    let rows = inventory_key(inventory, true, encode);
    out.push(rows.len() as u64);
    out.extend(rows.into_iter().flat_map(|(item, n)| [item as u64, n]));
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct ContainerKey {
    inventory: InventoryKey,
    withheld: Vec<Item>,
    refused: Vec<Item>,
    slots: Option<Vec<Option<(Item, u64)>>>,
    /// What the own slots of a car or a tank hold; none where it has none, so that such a build keeps its key
    own: Option<Vec<Option<(Item, u64)>>>,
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
    first_take: bool,
    entered: Option<u64>,
    from: Option<u8>,
    drop: DropKey,
    pickup: PickupKey,
    status: u8,
    waits_for_sink: bool,
    held: Option<(Item, u64)>,
    arm: Option<(Option<u64>, bool, Option<(usize, u64)>)>,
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
    /// Which of several drills at one container fills next (`Scheduling::drill_turns`)
    drill_turns: Vec<(Vec<usize>, Vec<usize>)>,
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

impl StateKey {
    pub(crate) fn continuation_clone_bytes(&self) -> usize {
        use super::clone_bytes::slice_bytes;
        let containers = self.containers.iter().map(|c| {
            slice_bytes(&c.inventory) + slice_bytes(&c.withheld) + slice_bytes(&c.refused)
                + c.slots.as_deref().map_or(0, slice_bytes) + c.own.as_deref().map_or(0, slice_bytes)
        }).sum::<usize>();
        let machines = self.machines.iter().map(|m| {
            slice_bytes(&m.inventory) + slice_bytes(&m.self_inventory) + slice_bytes(&m.fuel) + slice_bytes(&m.carry)
        }).sum::<usize>();
        let hands = self.hands.iter().map(|h| slice_bytes(&h.inventory)).sum::<usize>();
        let drills = self.drills.iter().map(|d| slice_bytes(&d.held)).sum::<usize>();
        let scheduler = &self.scheduler;
        let channels = scheduler.channels.iter().map(|(_, channel)| slice_bytes(channel)).sum::<usize>();
        let turns = scheduler.drill_turns.iter().map(|(asleep, acting)| slice_bytes(asleep) + slice_bytes(acting)).sum::<usize>();
        slice_bytes(&self.belts) + slice_bytes(&self.fluid_stock) + slice_bytes(&self.containers) + containers
            + slice_bytes(&self.machines) + machines + slice_bytes(&self.hands) + hands + slice_bytes(&self.drills) + drills
            + slice_bytes(&scheduler.active) + scheduler.remaining.as_deref().map_or(0, slice_bytes)
            + slice_bytes(&scheduler.channels) + channels + slice_bytes(&scheduler.drill_turns) + turns + slice_bytes(&scheduler.leaving)
            + slice_bytes(&self.controls) + slice_bytes(&self.disturbances)
    }
}

/// The containers that only fill: inserters alone put items in, and nothing takes any out. What lies in one decides
/// nothing but whether the next hand has room.
pub(crate) fn filling_containers(world: &World) -> Vec<usize> {
    (0..world.containers.len()).filter(|&container| {
        let taken = world.inserters.iter().any(|a| matches!(&a.pickup, super::Pickup::Container { container: from, .. } if *from == container));
        let filled = world.inserters.iter().any(|a| matches!(&a.drop, super::Drop::Container { container: into } if *into == container));
        let is_target = |target: &Target| matches!(target, Target::Container { container: into, .. } if *into == container);
        let placed_into = world.machines.iter().filter_map(|m| m.target.as_ref()).chain(world.drills.iter().map(|d| &d.target)).any(is_target);
        !matches!(world.containers[container].kind, ContainerKind::Constant) && filled && !taken && !placed_into
    }).collect()
}

impl StateKey {
    /// The same key with nothing in the named containers. A chest that only fills never holds the same stock twice, so a
    /// build that ends in one repeats only without it.
    pub(crate) fn without_stock_of(&self, containers: &[usize]) -> Self {
        let mut key = self.clone();
        for &container in containers {
            let row = &mut key.containers[container];
            *row = ContainerKey { inventory: Default::default(), withheld: Vec::new(), refused: Vec::new(), slots: None, own: None };
        }
        key
    }
}

/// Taking a key advances the belt state to the current tick. The fill ignores control latches, budgets and shared lanes.
pub fn key_into(world: &mut World, fill: bool, key: &mut StateKey) -> Result<(), String> {
    project(world, fill, !fill, key, &mut ProgressProjection::Rounded)
}

/// Read bonus bars separately where the simulation can bound their drift.
pub(crate) fn certificate_key_into(world: &mut World, key: &mut StateKey, bonus: &mut Vec<f64>) -> Result<(), String> {
    bonus.clear();
    let tolerate_bonus = world.casting.is_none();
    project(world, false, true, key, &mut ProgressProjection::ShortClock { bonus, tolerate_bonus })
}

/// Recovery uses the certificate projection, including raw belt-drill progress.
pub(crate) fn loss_certificate_key_into(world: &mut World, key: &mut StateKey, bonus: &mut Vec<f64>) -> Result<(), String> {
    bonus.clear();
    let tolerate_bonus = world.casting.is_none();
    project_loss(world, key, &mut ProgressProjection::ShortClock { bonus, tolerate_bonus })
}

/// Read bonus bars separately without cloning `world`.
/// Caller must have already advanced all belts and shared lanes to `world.tick` (e.g., via `key_into` or `loss_key_into`).
pub(crate) fn certificate_key_from_advanced(
    world: &World,
    loss: bool,
    key: &mut StateKey,
    bonus: &mut Vec<f64>,
    template: Option<&StateKey>,
) -> Result<(), String> {
    bonus.clear();
    let tolerate_bonus = world.casting.is_none();
    let mut raw = ProgressProjection::ShortClock { bonus, tolerate_bonus };
    project_advanced(world, false, true, key, &mut raw, template)?;
    if loss {
        apply_loss_drill_delays(world, key, &mut raw);
    }
    Ok(())
}

/// Loss recovery compares belt-fed drill progress at the same precision as machine progress.
/// Keep the number of working ticks to the next stone exact even near a mining threshold.
pub(crate) fn loss_key_into(world: &mut World, key: &mut StateKey) -> Result<(), String> {
    project_loss(world, key, &mut ProgressProjection::Rounded)
}

/// The exact part of a loss key, taken from the same projection as its rounded words.
pub(crate) fn cut_key_into(world: &mut World, key: &mut StateKey, raw: &mut Vec<u64>) -> Result<(), String> {
    raw.clear();
    project_loss(world, key, &mut ProgressProjection::RoundedWithRaw(raw))
}

fn apply_loss_drill_delays(world: &World, key: &mut StateKey, raw: &mut ProgressProjection<'_>) {
    for (drill, row) in world.drills.iter().zip(&mut key.drills) {
        if let Some(delay) = belt_drill_mining_delay(drill) {
            row.progress = project_progress(raw, drill.progress, drill.mining_time);
            row.next_mine = Some(delay);
        }
    }
}

fn project_loss(world: &mut World, key: &mut StateKey, raw: &mut ProgressProjection<'_>) -> Result<(), String> {
    project(world, false, true, key, raw)?;
    apply_loss_drill_delays(world, key, raw);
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

enum ProgressProjection<'a> {
    Rounded,
    RoundedWithRaw(&'a mut Vec<u64>),
    ShortClock { bonus: &'a mut Vec<f64>, tolerate_bonus: bool },
}

fn project_bonus(projection: &mut ProgressProjection<'_>, progress: f64) -> u64 {
    if let ProgressProjection::ShortClock { bonus, tolerate_bonus: true } = projection {
        bonus.push(progress);
        return 0;
    }
    project_progress(projection, progress, 1.0)
}

fn project_progress(projection: &mut ProgressProjection<'_>, progress: f64, scale: f64) -> u64 {
    match projection {
        ProgressProjection::Rounded => {}
        ProgressProjection::RoundedWithRaw(raw) => raw.push(progress.to_bits()),
        ProgressProjection::ShortClock { .. } => return progress.to_bits(),
    }
    progress_word(progress / scale)
}

fn project(world: &mut World, fill: bool, controls: bool, key: &mut StateKey, raw: &mut ProgressProjection<'_>) -> Result<(), String> {
    let tick = world.tick;
    world.belts.advance_to(tick);
    if controls {
        world.belts.advance_lanes_to(tick);
    }
    project_advanced(world, fill, controls, key, raw, None)
}

/// Caller must have already advanced belts (and shared lanes when `controls` is true) to `world.tick`.
fn project_advanced(
    world: &World,
    fill: bool,
    controls: bool,
    key: &mut StateKey,
    raw: &mut ProgressProjection<'_>,
    template: Option<&StateKey>,
) -> Result<(), String> {
    let exact = matches!(raw, ProgressProjection::ShortClock { .. });
    let word: fn(f64) -> u64 = if exact { f64::to_bits } else { word };
    let json_word: fn(f64) -> u64 = if exact { f64::to_bits } else { json_word };
    let tick = world.tick;
    debug_assert!(world.belts.is_advanced_to(tick, controls), "project_advanced called before advancing belts to tick {tick}");
    key.belts.clear();
    world.belts.key_into_advanced(tick, &mut key.belts, word, json_word)?;
    key.containers.clear();
    key.containers.extend(world.containers.iter().map(|c| {
        let sorted = |items: &[Item]| {
            let mut items = items.to_vec();
            items.sort_unstable();
            items
        };
        let cells = c.slots();
        let slots = match cells {
            Some([]) if matches!(c.kind, ContainerKind::Weight(_)) => Some(vec![None]),
            Some(slots) => Some(slots.iter().map(|s| s.item.map(|i| (i, word(f64::from(s.count))))).collect()),
            None => None,
        };
        let own = c.own_slots();
        ContainerKey {
            inventory: inventory_key(&c.inventory, true, json_word),
            withheld: sorted(&c.withheld),
            refused: sorted(&c.refused),
            slots,
            own: (!own.is_empty()).then(|| own.iter().map(|s| s.cell.item.map(|i| (i, word(f64::from(s.cell.count))))).collect()),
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
        key.fluid_stock.extend(casting.pools.iter().flat_map(|pool| [
            project_progress(raw, pool.available, 1.0), project_progress(raw, pool.paid, 1.0),
        ]));
    }
    key.machines.clear();
    key.machines.extend(world.machines.iter().map(|m| {
        MachineKey {
            inventory: inventory_key(&m.inventory, true, json_word),
            self_inventory: inventory_key(&m.self_inventory, false, json_word),
            fuel: inventory_key(&m.fuel_inventory, true, json_word),
            status: m.status as u8,
            crafting: m.seconds > 0.0,
            progress: project_progress(raw, m.seconds, m.recipe_seconds),
            pending_output: word(m.pending_output),
            bonus: project_bonus(raw, m.bonus_progress),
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
            burner: m.burner.as_ref().map(|b| [word(b.energy_remaining_j), word(b.energy_buffer_j)]),
        }
    }));
    key.hands.clear();
    key.hands.extend(world.inserters.iter().map(|ins| HandKey {
        inventory: inventory_key(&ins.inventory, true, json_word),
        phase: ins.phase as u8,
        saw_sink_blocked: ins.saw_sink_blocked,
        window_opens: ins.window_opens,
        // The first machine pickup after a window opens can affect visit order.
        first_take: exact && matches!(ins.pickup, Pickup::Machine { .. }) && ins.window_opened && ins.ticks_in_pickup == 0,
        entered: ins.swing_entered_tick.map(|t| word((t - tick) as f64)),
        from: ins.swing_from.map(|phase| phase as u8),
        drop: match ins.drop {
            // A blocked chest drop can count wait ticks forever. They do not affect release.
            _ if (fill || world.casting.is_some()) && ins.phase == InserterPhase::TargetFull => {
                // Recovery can key the timer once the hand leaves TargetFull.
                match raw {
                    ProgressProjection::Rounded => DropKey::Waiting,
                    ProgressProjection::RoundedWithRaw(raw) => {
                        raw.push(ins.drop_ticks as u64);
                        DropKey::Waiting
                    }
                    ProgressProjection::ShortClock { .. } => DropKey::Timed(ins.drop_ticks as u64),
                }
            }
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
            (Some((i, n)), Some(arm)) if n < ins.hand_size_of[i] => Some((arm.radius.map(word), arm.last_move_tick == tick as f64, arm.went_for(tick).map(|(lane, position)| (lane, word(position))))),
            _ => None,
        },
        turning: ins.turning.as_ref().map(|arm| turning_key(arm, ins.held.is_some(), ins.swing_ticks, tick, word)),
        enabled: ins.enabled,
    }));
    key.drills.clear();
    key.drills.extend(world.drills.iter().map(|d| DrillKey {
        held: inventory_key(&d.held, true, json_word),
        status: d.status,
        progress: word(d.progress),
        next_mine: None,
        bonus: word(d.bonus),
        buffer: d.energy.as_ref().map(|e| word(e.buffer)),
        attempted_drop: d.attempted_drop,
        last_update_blocked: d.last_update_blocked,
    }));
    if let Some(tpl) = template {
        key.scheduler = tpl.scheduler.clone();
    } else {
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
                // a list that holds only drills
                .filter(|(_, waiters)| !waiters.is_empty())
                .collect(),
            drill_turns: s.drill_turns(),
            leaving: s.members.iter().enumerate().filter_map(|(i, m)| m.leaving.then_some(i)).collect(),
            updating: s.updating.map(|i| {
                (
                    i,
                    world.inserters[s.members[i].inserter].items_picked_up > s.updating_pickups_before,
                )
            }),
        };
    }
    key.controls.clear();
    key.probe = None;
    if controls {
        world.belts.lanes_key_into_advanced(tick, &mut key.controls, word);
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
    if let Some(tpl) = template {
        key.disturbances.extend_from_slice(&tpl.disturbances);
    } else {
        key.disturbances.extend(world.disturb.iter()
            .filter(|&&(at, _, _)| at > tick)
            .map(|&(at, lane, open)| (at - tick, lane, open)));
    }
    Ok(())
}

/// Decode the machine, hand and shared-lane state of a certificate `StateKey` using only static build metadata.
pub(crate) fn witness_state(
    key: &StateKey,
    bonus: &[f64],
    meta: &crate::execution::return_witness::WitnessMeta,
) -> Option<crate::execution::return_witness::WitnessState> {
    use crate::execution::return_witness::{
        WitnessHand, WitnessItemCount, WitnessKind, WitnessLane, WitnessMachine, WitnessState,
    };

    let expected_bonus = if meta.casting { 0 } else { meta.machines.len() };
    if key.machines.len() != meta.machines.len()
        || key.hands.len() != meta.hands.len()
        || bonus.len() != expected_bonus
    {
        debug_assert!(
            false,
            "return witness shape mismatch: machines={} vs {}, hands={} vs {}, bonus={} vs {}",
            key.machines.len(),
            meta.machines.len(),
            key.hands.len(),
            meta.hands.len(),
            bonus.len(),
            expected_bonus,
        );
        return None;
    }

    let lookup = |records: &[(Item, u64)], target: Item| -> f64 {
        records
            .iter()
            .find(|&&(item, _)| item == target)
            .map_or(0.0, |&(_, bits)| f64::from_bits(bits))
    };

    let mut machines = Vec::with_capacity(meta.machines.len());
    for (i, (m_key, m_meta)) in key.machines.iter().zip(&meta.machines).enumerate() {
        let mut inputs = Vec::with_capacity(m_meta.inputs.len());
        for &(item_idx, self_kept) in &m_meta.inputs {
            let item = meta.items.get(item_idx)?.clone();
            let count = if self_kept {
                lookup(&m_key.self_inventory, item_idx)
            } else {
                lookup(&m_key.inventory, item_idx)
            };
            inputs.push(WitnessItemCount { item, count });
        }
        let mut outputs = Vec::with_capacity(m_meta.outputs.len());
        for &item_idx in &m_meta.outputs {
            let item = meta.items.get(item_idx)?.clone();
            let count = lookup(&m_key.inventory, item_idx);
            outputs.push(WitnessItemCount { item, count });
        }
        let crafting_progress = if m_meta.recipe_seconds == 0.0 {
            0.0
        } else {
            f64::from_bits(m_key.progress) / m_meta.recipe_seconds
        };
        let productivity_progress = if meta.casting {
            f64::from_bits(m_key.bonus)
        } else {
            bonus[i]
        };
        machines.push(WitnessMachine {
            entity_id: m_meta.entity_id.clone(),
            copy: m_meta.copy,
            inputs,
            outputs,
            crafting_progress,
            productivity_progress,
        });
    }

    let mut hands = Vec::with_capacity(meta.hands.len());
    for (h_key, h_meta) in key.hands.iter().zip(&meta.hands) {
        let (item, count) = match h_key.held {
            None => (None, 0.0),
            Some((item_idx, bits)) => {
                let count = f64::from_bits(bits);
                if count == 0.0 {
                    (None, 0.0)
                } else {
                    (Some(meta.items.get(item_idx)?.clone()), count)
                }
            }
        };
        hands.push(WitnessHand {
            inserter_id: h_meta.inserter_id.clone(),
            copy: h_meta.copy,
            item,
            count,
        });
    }

    let mut covered = Vec::with_capacity(3);
    covered.push(WitnessKind::Machines);
    covered.push(WitnessKind::Hands);
    let mut lanes = Vec::new();
    if let Some(meta_lanes) = meta.lanes.as_deref().filter(|l| !l.is_empty()) {
        match crate::world::belts::Belts::lanes_key_items(&key.controls) {
            Some(totals) if totals.len() == meta_lanes.len() => {
                lanes.reserve_exact(meta_lanes.len());
                for (l_meta, total) in meta_lanes.iter().zip(totals) {
                    let mut items = Vec::with_capacity(1);
                    items.push(WitnessItemCount {
                        item: l_meta.item.clone(),
                        count: total,
                    });
                    lanes.push(WitnessLane {
                        belt_id: l_meta.belt_id,
                        lane: l_meta.lane,
                        items,
                    });
                }
                covered.push(WitnessKind::Lanes);
            }
            other => {
                debug_assert!(
                    false,
                    "return witness shared lane decode mismatch: expected {} lanes, got {:?}",
                    meta_lanes.len(),
                    other.as_ref().map(Vec::len),
                );
            }
        }
    }

    Some(WitnessState { machines, hands, lanes, covered })
}

/// Exact projection for the single electric belt drill warm-up. The ordinary bar is replayed separately.
pub(crate) fn drill_warmup_key(world: &mut World, whole_items: fn(f64) -> bool) -> Result<Option<StateKey>, String> {
    let mut key = StateKey::default();
    let mut unused = Vec::new();
    project(world, false, true, &mut key, &mut ProgressProjection::ShortClock { bonus: &mut unused, tolerate_bonus: false })?;
    key.drills[0].progress = 0;

    // Supplement the repeat projection with state that the ordinary keys can normalize away.
    let words = &mut key.controls;
    let inventories = world.containers.iter().map(|c| &c.inventory)
        .chain(world.belts.belts.iter().map(|b| &b.inventory))
        .chain(world.machines.iter().flat_map(|m| [&m.inventory, &m.self_inventory, &m.fuel_inventory]))
        .chain(world.inserters.iter().map(|a| &a.inventory))
        .chain(world.drills.iter().map(|d| &d.held));
    for inv in inventories {
        if inv.records.iter().any(|&(_, n)| !whole_items(n)) {
            return Ok(None);
        }
        words.push(inv.records.len() as u64);
        words.extend(inv.records.iter().flat_map(|&(item, n)| [item as u64, n.to_bits()]));
    }
    for a in &world.inserters {
        if a.held.is_some_and(|(_, n)| !whole_items(n)) {
            return Ok(None);
        }
        words.extend([
            u64::from(a.after_swap), u64::from(a.window_opened), a.ticks_in_pickup as u64,
            a.swing_ticks as u64, a.drop_ticks as u64, a.pickup_ticks as u64,
        ]);
        if let Some(arm) = &a.arm {
            words.extend([arm.radius.map_or(u64::MAX, f64::to_bits), u64::from(arm.last_move_tick == world.tick as f64)]);
            words.extend(arm.went_for(world.tick).map_or([u64::MAX; 2], |(lane, position)| [lane as u64, position.to_bits()]));
        }
    }
    for m in &world.machines {
        if !whole_items(m.pending_output) {
            return Ok(None);
        }
        words.extend([(m.craft_count - m.crafts_seen) as u64, (m.crafts_started - m.starts_seen) as u64]);
        words.push(m.window_opening_take_decider.map_or(u64::MAX, f64::to_bits));
    }
    for traffic in &world.belts.traffics {
        words.extend([traffic.last_spot_units.to_bits(), traffic.positions.len() as u64]);
        words.extend(traffic.positions.iter().map(|p| p.to_bits()));
    }
    let shares = world.belts.shared_lanes.iter().flat_map(|lane| &lane.stacks);
    let stocks = world.belts.stocks.iter().flat_map(|stock| match stock {
        crate::belts::Stock::Backpressure { stock, .. } => stock.as_slice(),
        crate::belts::Stock::Fed { stacks, .. } => stacks.as_slice(),
        _ => &[],
    });
    if shares.chain(stocks).any(|&(_, n)| !whole_items(n)) {
        return Ok(None);
    }
    if let Some(leads) = &world.leads {
        for (blocked, lifted) in leads.blocked.iter().zip(&leads.lifted) {
            words.extend([u64::from(*blocked), u64::from(*lifted == Some(world.tick))]);
        }
    }
    if let Some(history) = &world.transfers {
        history.warmup_key(world.tick, words);
    }
    Ok(Some(key))
}

/// Flatten the existing observations only when a caller requests a key on the wire.
pub(crate) fn observed_words(world: &mut World, controls: bool) -> Result<Vec<u64>, String> {
    let mut key = StateKey::default();
    project(world, false, controls, &mut key, &mut ProgressProjection::Rounded)?;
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
            for slots in [&c.slots, &c.own].into_iter().flatten() {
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
                Some((None, moved, _)) => row.extend([1, moved as u64]),
                Some((Some(radius), moved, None)) => row.extend([2, radius, moved as u64]),
                Some((Some(radius), moved, Some((lane, position)))) => row.extend([3, radius, moved as u64, lane as u64, position]),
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
        for (asleep, acting) in &s.drill_turns {
            ids(&mut row, asleep);
            ids(&mut row, acting);
        }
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
fn turning_key(arm: &crate::world::belts::TurningArm, holds: bool, swing_ticks: i64, tick: i64, word: fn(f64) -> u64) -> [u64; 9] {
    let (lane, position) = arm.lock.map_or((u64::MAX, 0), |(lane, position)| (lane as u64, word(position)));
    let since = match arm.at {
        None => u64::MAX,
        Some(at) if at >= tick => (tick - at) as u64,
        Some(_) if holds => 0,
        Some(at) => {
            let (mut next, mut steps) = (arm.clone(), 1);
            while steps < tick - at && !next.step(0.0, next.reach) {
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
#[test]
fn cut_keys_distinguish_wait_ticks_at_a_full_target_with_casting() {
    let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
    world.casting = Some(crate::fluid::pacing::CastingStock {
        ports: vec![None],
        pools: vec![],
        phase_fixed: vec![false],
        dry: vec![false],
        denied_pickups: 0,
    });
    world.inserters[0].phase = InserterPhase::TargetFull;
    world.inserters[0].drop_ticks = 12;
    let (mut first_key, mut first_raw) = (StateKey::default(), Vec::new());
    cut_key_into(&mut world, &mut first_key, &mut first_raw).unwrap();
    assert_eq!(first_key.hands[0].drop, DropKey::Waiting);

    world.inserters[0].drop_ticks += 1;
    let (mut later_key, mut later_raw) = (StateKey::default(), Vec::new());
    cut_key_into(&mut world, &mut later_key, &mut later_raw).unwrap();
    assert_eq!(first_key, later_key);
    assert_ne!(first_raw, later_raw);
}

#[cfg(test)]
mod drill_tests {
    use super::*;
    use crate::world::Control;

    #[test]
    fn certificate_projection_keeps_values_across_a_bucket_edge() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        world.machines[0].bonus_progress = 0.5e-9 - 1e-14;
        let mut first_rounded = StateKey::default();
        key_into(&mut world, false, &mut first_rounded).unwrap();
        let (mut first, mut first_values) = (StateKey::default(), Vec::new());
        certificate_key_into(&mut world, &mut first, &mut first_values).unwrap();
        world.machines[0].bonus_progress += 2e-14;
        let mut later_rounded = StateKey::default();
        key_into(&mut world, false, &mut later_rounded).unwrap();
        let (mut later, mut later_values) = (StateKey::default(), Vec::new());
        certificate_key_into(&mut world, &mut later, &mut later_values).unwrap();
        assert_ne!(first_rounded, later_rounded);
        assert_eq!(first, later);
        assert_ne!(first_values, later_values);
    }

    #[test]
    fn a_casting_target_at_capacity_keeps_its_drop_wait_in_the_certificate_key() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        world.casting = Some(crate::fluid::pacing::CastingStock {
            ports: vec![None], pools: vec![], phase_fixed: vec![false], dry: vec![false], denied_pickups: 0,
        });
        world.inserters[0].phase = InserterPhase::TargetFull;
        let mut values = Vec::new();
        let mut first = StateKey::default();
        certificate_key_into(&mut world, &mut first, &mut values).unwrap();
        world.inserters[0].drop_ticks += 1;
        let mut later = StateKey::default();
        certificate_key_into(&mut world, &mut later, &mut values).unwrap();
        assert_ne!(first, later);
    }

    #[test]
    fn a_short_clock_only_tolerates_bonus_drift_without_casting() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        world.machines[0].seconds = 0.125;
        let mut bonus = Vec::new();
        let (mut first, mut later) = (StateKey::default(), StateKey::default());
        certificate_key_into(&mut world, &mut first, &mut bonus).unwrap();
        world.machines[0].seconds = world.machines[0].seconds.next_up();
        certificate_key_into(&mut world, &mut later, &mut bonus).unwrap();
        assert_ne!(first, later);

        world.casting = Some(crate::fluid::pacing::CastingStock {
            ports: vec![None], pools: vec![], phase_fixed: vec![false], dry: vec![false], denied_pickups: 0,
        });
        certificate_key_into(&mut world, &mut first, &mut bonus).unwrap();
        assert!(bonus.is_empty());
        world.machines[0].bonus_progress += 1e-14;
        certificate_key_into(&mut world, &mut later, &mut bonus).unwrap();
        assert_ne!(first, later);
    }

    #[test]
    fn judging_repeat_rejects_live_changes_to_a_drill_fed_shared_lane() {
        use crate::shared_lane::{Feeder, SharedLane};

        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        world.drills.push(Drill {
            item: 0,
            status: 0,
            held: Inventory { records: vec![], constant: false, writes: 0 },
            progress: 0.0,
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
        });
        let mut lane = SharedLane::empty_from_producer(32.0, 4.0, 4096.0);
        assert!(lane.place_produced_stack(world.tick, 0.0, 4.0));
        lane.feeders.push(Feeder { spot: 0.0, hand_items: 4.0, drop_items: 4.0, rotation_ticks: 4.0, away_ticks: 8.0, hand: 0.0, away: 0.0 });
        world.belts.shared_lanes.push(lane);
        let project = |world: &mut World, read: fn(&mut World, &mut StateKey, &mut Vec<f64>) -> Result<(), String>| {
            let (mut key, mut raw) = (StateKey::default(), Vec::new());
            read(world, &mut key, &mut raw).unwrap();
            (key, raw)
        };
        let changes: [fn(&mut SharedLane); 4] = [
            |lane| lane.stacks[0].1 -= 1.0,
            |lane| lane.feeders[0].away += 1.0,
            |lane| lane.supply_bank += 1.0,
            |lane| lane.infinite_end_bank += 1.0,
        ];
        for read in [certificate_key_into, loss_certificate_key_into] {
            let (first, first_raw) = project(&mut world, read);
            for change in changes {
                let mut later = world.clone();
                change(&mut later.belts.shared_lanes[0]);
                let (key, raw) = project(&mut later, read);
                assert_eq!(first_raw, raw);
                assert_ne!(first, key);
            }
        }

        let (first, _) = project(&mut world, loss_certificate_key_into);
        let mut rounded = StateKey::default();
        loss_key_into(&mut world, &mut rounded).unwrap();
        world.drills[0].progress = world.drills[0].progress.next_up();
        let mut later_rounded = StateKey::default();
        loss_key_into(&mut world, &mut later_rounded).unwrap();
        assert_eq!(rounded, later_rounded);
        assert_ne!(first, project(&mut world, loss_certificate_key_into).0);
    }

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
    fn cut_keys_use_raw_machine_and_drill_progress() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        world.machines[0].seconds = 0.1;
        world.machines[0].bonus_progress = 0.1;
        world.drills.push(Drill {
            item: 0,
            status: 0,
            held: Inventory { records: vec![], constant: false, writes: 0 },
            progress: 0.1,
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
        });
        let key = |world: &mut World| {
            let (mut rounded, mut raw) = (StateKey::default(), Vec::new());
            cut_key_into(world, &mut rounded, &mut raw).unwrap();
            (rounded, raw)
        };
        let (rounded, raw) = key(&mut world);
        let perturbations: [fn(&mut World); 3] = [
            |w| w.machines[0].seconds += 1e-14,
            |w| w.machines[0].bonus_progress += 1e-14,
            |w| w.drills[0].progress += 1e-14,
        ];
        for change in perturbations {
            let mut later = world.clone();
            change(&mut later);
            let (next_rounded, next_raw) = key(&mut later);
            assert_eq!(next_rounded, rounded);
            assert_ne!(next_raw, raw);
        }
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
            inventory: inventory_key(&crate::world::Inventory { records: vec![], constant: false, writes: 0 }, true, json_word),
            phase: 0,
            saw_sink_blocked: false,
            window_opens: false,
            first_take: false,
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
        let mut arm = TurningArm::new(0.014, 0.03, 1.0, 1.2, 1.0);
        (arm.angle, arm.radius, arm.at) = (0.5, 1.2, Some(100));
        // over a full chest with its hand: the updates since it came there do not count
        assert_eq!(turning_key(&arm, true, 30, 200, word), turning_key(&arm, true, 30, 90_000, word));
        // an empty hand on its way back is moved by every update since, until it is on its pickup position
        assert_ne!(turning_key(&arm, false, 30, 101, word), turning_key(&arm, false, 30, 102, word));
        assert_ne!(turning_key(&arm, false, 30, 102, word), turning_key(&arm, false, 30, 103, word));
        assert_eq!(turning_key(&arm, false, 30, 200, word), turning_key(&arm, false, 30, 90_000, word));
        // the update that brings it there is the last that counts: 0.5 of a turn at 0.014 an update
        let mut there = arm.clone();
        let steps = (1..).find(|_| there.step(0.0, there.reach)).unwrap();
        assert_ne!(turning_key(&arm, false, 30, 100 + steps - 1, word), turning_key(&arm, false, 30, 100 + steps, word));
        assert_eq!(turning_key(&arm, false, 30, 100 + steps, word), turning_key(&arm, false, 30, 100 + steps + 1, word));
        // an empty hand on its pickup position is not moved
        (arm.angle, arm.radius) = (0.0, 1.0);
        assert_eq!(turning_key(&arm, false, 30, 101, word), turning_key(&arm, false, 30, 90_000, word));
        // a swing that still runs is as far from its end as the key says
        arm.at = Some(210);
        assert_ne!(turning_key(&arm, true, 30, 200, word), turning_key(&arm, true, 30, 201, word));
        // the counters stop at the limit they are read against
        arm.at = Some(100);
        (arm.since_grab, arm.shut) = (PART_HAND_WAIT, 1);
        let at_limit = turning_key(&arm, true, 30, 200, word);
        (arm.since_grab, arm.shut) = (PART_HAND_WAIT + 500, 2);
        assert_eq!(turning_key(&arm, true, 30, 200, word), at_limit);
        arm.since_grab = PART_HAND_WAIT - 1;
        assert_ne!(turning_key(&arm, true, 30, 200, word), at_limit);
    }
}

#[cfg(test)]
mod proof_ledger_tests {
    use super::*;
    use crate::world::tests::{clearing_a_machine, game_clock, slot_chest};

    #[test]
    fn wait_counters_are_unread() {
        let window = 120;
        for casting in [false, true] {
            let mut original = clearing_a_machine(false);
            original.inserters[0].control = game_clock(window, vec![0], vec![window - 1], 0);
            if casting {
                original.casting = Some(crate::fluid::pacing::CastingStock {
                    ports: vec![None; 2],
                    pools: vec![],
                    phase_fixed: vec![false; 2],
                    dry: vec![false; 2],
                    denied_pickups: 0,
                });
                let item = original.inserters[0].items[0];
                original.containers.push(slot_chest(vec![(Some(item), 50.0)]));
                let hand = &mut original.inserters[0];
                hand.phase = InserterPhase::TargetFull;
                hand.status = InserterPhase::TargetFull;
                hand.held = Some((item, 16.0));
                hand.inventory.add(item, 16.0);
                hand.drop = Drop::Container { container: 0 };
            }
            original.sched.events = Some(Vec::new());
            let mut changed = original.clone();
            for hand in &mut changed.inserters {
                hand.drop_ticks += 37;
                hand.pickup_ticks += 71;
            }
            for tick in 0..2 * window {
                original.run_tick().unwrap();
                changed.run_tick().unwrap();
                let mut comparable = changed.clone();
                for (expected, actual) in original.inserters.iter().zip(&mut comparable.inserters) {
                    actual.drop_ticks = expected.drop_ticks;
                    actual.pickup_ticks = expected.pickup_ticks;
                }
                assert_eq!(format!("{original:?}"), format!("{comparable:?}"), "casting={casting}, tick={tick}");
                if casting {
                    assert_eq!(original.inserters[0].phase, InserterPhase::TargetFull);
                }
            }
        }
    }

    #[test]
    fn exact_first_take_belongs_to_the_hand() {
        let mut world = clearing_a_machine(false);
        let (mut first, mut second) = (StateKey::default(), StateKey::default());
        let mut bonus = Vec::new();
        world.inserters[0].ticks_in_pickup = 0;
        world.inserters[0].window_opened = false;
        for read in [certificate_key_into, loss_certificate_key_into] {
            world.inserters[0].window_opened = false;
            read(&mut world, &mut first, &mut bonus).unwrap();
            world.inserters[0].window_opened = true;
            read(&mut world, &mut second, &mut bonus).unwrap();
            assert_ne!(first, second);
            assert_ne!(first.hands, second.hands);
            assert_eq!(first.controls, second.controls);
        }
        world.inserters[0].window_opened = false;
        loss_key_into(&mut world, &mut first).unwrap();
        world.inserters[0].window_opened = true;
        loss_key_into(&mut world, &mut second).unwrap();
        assert_eq!(first, second);
    }

    #[test]
    fn advanced_certificate_key_matches_cloned_key_field_by_field() {
        use crate::fluid::pacing::{CastingPool, CastingPort, CastingStock};
        use crate::shared_lane::{Feeder, Ratio, SharedLane, SharedLaneArgs};
        use crate::world::belts::{
            output_belt::{End, Ends, JoinLine, JoinStack, OutputBelt},
            Arm, Belt, Lane, Motion, Stock, Traffic, TurningArm,
        };
        use crate::world::{
            Burner, Control, Drill, Drop, FloatClock, Inventory, Node, Pickup, SuppliedBurner, Target,
        };
        use crate::world::scheduling::{Member, Scheduling};
        use crate::world::tests::{belt_machine, game_clock, slot_chest};

        let assert_exact_match = |world: &mut World, loss: bool| {
            let mut rounded = StateKey::default();
            if loss {
                loss_key_into(world, &mut rounded).unwrap();
            } else {
                key_into(world, false, &mut rounded).unwrap();
            }

            let mut expected = StateKey::default();
            let mut expected_bonus = Vec::new();
            let mut cloned = world.clone();
            if loss {
                loss_certificate_key_into(&mut cloned, &mut expected, &mut expected_bonus).unwrap();
            } else {
                certificate_key_into(&mut cloned, &mut expected, &mut expected_bonus).unwrap();
            }

            let mut actual = StateKey::default();
            let mut actual_bonus = Vec::new();
            certificate_key_from_advanced(world, loss, &mut actual, &mut actual_bonus, Some(&rounded)).unwrap();

            assert_eq!(actual.belts, expected.belts, "belts mismatch (loss={loss})");
            assert_eq!(actual.fluid_stock, expected.fluid_stock, "fluid_stock mismatch (loss={loss})");
            assert_eq!(actual.containers, expected.containers, "containers mismatch (loss={loss})");
            assert_eq!(actual.machines, expected.machines, "machines mismatch (loss={loss})");
            assert_eq!(actual.hands, expected.hands, "hands mismatch (loss={loss})");
            assert_eq!(actual.drills, expected.drills, "drills mismatch (loss={loss})");
            assert_eq!(actual.scheduler, expected.scheduler, "scheduler mismatch (loss={loss})");
            assert_eq!(actual.controls, expected.controls, "controls mismatch (loss={loss})");
            assert_eq!(actual.disturbances, expected.disturbances, "disturbances mismatch (loss={loss})");
            assert_eq!(actual.probe, expected.probe, "probe mismatch (loss={loss})");
            assert_eq!(actual, expected, "StateKey mismatch (loss={loss})");
            assert_eq!(
                actual_bonus.iter().map(|b| b.to_bits()).collect::<Vec<_>>(),
                expected_bonus.iter().map(|b| b.to_bits()).collect::<Vec<_>>(),
                "bonus mismatch (loss={loss})"
            );
        };

        for casting in [false, true] {
            let mut world = belt_machine("iron-gear-wheel", 16);
            world.tick = 15;

            // Every kind of belt, traffic, output belt, lane motion, stock, and shared lane.
            let mut plain_lane = SharedLane::empty_from_producer(32.0, 4.0, 4096.0);
            plain_lane.feeders.push(Feeder {
                spot: 0.0,
                hand_items: 4.0,
                drop_items: 4.0,
                rotation_ticks: 4.0,
                away_ticks: 8.0,
                hand: 2.0,
                away: 3.0,
            });
            plain_lane.supply_bank = 12.0;
            plain_lane.infinite_end_bank = 5.0;
            plain_lane.entry_closed = true;
            assert!(plain_lane.place_produced_stack(0, 0.0, 4.0));

            let mut cut_lane = SharedLane::new(SharedLaneArgs {
                speed: 32.0,
                stack_size: 4.0,
                length_tiles: 8.0,
                supply: Ratio { numerator: 1.0, denominator: 1.0 },
                feeders: vec![],
                infinite_end: None,
                cuts_tiles: Some(vec![4.0]),
            });
            cut_lane.take_at(0, 4.0);
            cut_lane.put_on_at.push(128.0);

            world.belts.shared_lanes.push(plain_lane);
            world.belts.shared_lanes.push(cut_lane);

            world.belts.belts.push(Belt {
                inventory: Inventory { records: vec![(0, 4.0), (1, 2.0)], constant: false, writes: 1 },
                withheld: vec![true, false],
                refused: vec![false, true],
                lanes: vec![0],
            });
            world.belts.lanes.push(Lane {
                item: Some(0),
                stack_size: 4.0,
                shared: 0,
                motion: Motion { tracked: true, speed: 32.0, gap: 64.0, moving: true, at: 5 },
            });
            world.belts.traffics.push(Traffic {
                positions: vec![64.0, 128.0],
                tick: 5,
                last_spot_units: 256.0,
                speed: 32.0,
                end_units: None,
                output_drop: None,
            });
            world.belts.traffics.push(Traffic {
                positions: vec![],
                tick: 0,
                last_spot_units: f64::NEG_INFINITY,
                speed: 32.0,
                end_units: None,
                output_drop: Some(1),
            });
            world.belts.output_belt = Some(OutputBelt {
                closing: vec![],
                done: 5,
                resting: false,
                next_id: 2,
                put: vec![(0, 96)],
                put_cap: 4,
                order: vec![1, 0],
                lines: vec![
                    JoinLine {
                        length: 256,
                        feeds: Some(1),
                        end: End::None,
                        side: None,
                        splitter_input: None, cut: crate::output_belt::NO_CUT,
                        ups: vec![],
                        senders: vec![],
                        stacks: vec![JoinStack { id: 1, position: 64 }].into(),
                        cap: 8,
                    },
                    JoinLine {
                        length: 128,
                        feeds: None,
                        end: End::Loader,
                        side: None,
                        splitter_input: None, cut: crate::output_belt::NO_CUT,
                        ups: vec![0],
                        senders: vec![],
                        stacks: Default::default(),
                        cap: 8,
                    },
                ],
                splitters: vec![],
                drops: vec![(1, 0, 128)],
                ends: Ends {
                    loaders: vec![1],
                    cuts: vec![(1, End::Shut)],
                    pending: vec![(1, End::Opening)],
                    item: None,
                    sections: vec![],
                    ..Default::default()
                },
                hands: Default::default(),
            });
            world.belts.stocks.extend([
                Stock::Backpressure {
                    stock: vec![(0.0, 4.0), (64.0, 3.0)],
                    speed: 32.0,
                    length: 128.0,
                    stack_size: 4.0,
                    head_offset: 0.0,
                    tick: 5,
                    last_take_tick: 15.0,
                },
                Stock::Moving {
                    remaining: vec![(0.0, 2.0), (20.0, 3.0)],
                    speed: 32.0,
                    length: 128.0,
                    stack_size: 4.0,
                    phase: 0.0,
                    last_take_tick: 15.0,
                },
                Stock::Reach { lane: 0, edge: 256.0, length: 128.0, last_take_tick: 15.0 },
                Stock::Fed {
                    stacks: vec![(32.0, 4.0), (96.0, 2.0)],
                    speed: 32.0,
                    length: 128.0,
                    dead_end: true,
                    tick: 5,
                    seeded_at: 0,
                    last_take_tick: 15.0,
                },
            ]);

            // Containers: slot chest and weight silo.
            world.containers.push(slot_chest(vec![(Some(0), 12.0), (None, 0.0)]));
            world.containers[0].withheld = vec![0];
            world.containers[0].refused = vec![1];
            world.containers.push(crate::world::Container {
                kind: ContainerKind::Weight(crate::silo::WeightSlots {
                    slots: vec![],
                    stack_sizes: vec![50],
                    weights: vec![Some(2500.0 * 65536.0)],
                    lift: 1_000_000.0 * 65536.0,
                    used: 0.0,
                    put_in: vec![0],
                    gives: vec![0],
                    slot_cap: 0,
                }),
                inventory: Inventory { records: vec![(0, 0.0)], constant: false, writes: 0 },
                withheld: vec![],
                refused: vec![],
            });

            // Machines: crafting progress, bonus, carry, self_inventory, fuel, burner, and optional casting.
            {
                let m = &mut world.machines[0];
                m.inventory.add(0, 6.0);
                m.self_inventory.add(0, 2.0);
                m.fuel_inventory.add(0, 5.0);
                m.seconds = 0.25;
                m.bonus_progress = 0.375;
                m.pending_output = 2.0;
                m.carry = vec![-1.0, 0.5];
                m.output_blocked_after_last_tick = true;
                m.finished_craft_in_last_tick = true;
                m.started_craft_in_last_tick = true;
                m.crafts_started = 2;
                m.burner = Some(Burner {
                    energy_remaining_j: 1.5,
                    energy_buffer_j: 0.8,
                    fuel_taken: 1.0,
                    fuel_put_in: 5.0,
                    fuel_item: 0,
                    fuel_value_j: 4.0,
                    energy_per_tick: 0.1,
                    buffer_ticks: 16.0 / 15.0,
                    fuel_limit: 5.0,
                });
            }
            if casting {
                world.casting = Some(CastingStock {
                    ports: vec![Some(CastingPort::Consumer { pool: 0, amount: 10.0, free: false })],
                    pools: vec![CastingPool::test_pool(12.5, 3.25)],
                    phase_fixed: vec![false],
                    dry: vec![false],
                    denied_pickups: 0,
                });
            }

            // Inserters: timed machine pickup with first_take, target-full drop, partial arm, turning arm, controls.
            world.inserters[0].phase = InserterPhase::Pickup;
            world.inserters[0].pickup = Pickup::Machine { machine: 0, offered: vec![0] };
            world.inserters[0].window_opened = true;
            world.inserters[0].ticks_in_pickup = 0;
            world.inserters[0].held = Some((0, 1.0));
            world.inserters[0].arm = Some(Arm { extension: 0.05, radius: Some(1.1), last_move_tick: 15.0, lock: Some((1, 64.0)) });
            world.inserters[0].control = game_clock(120, vec![0], vec![60], 2);

            world.inserters[1].phase = InserterPhase::TargetFull;
            world.inserters[1].drop = Drop::Container { container: 0 };
            world.inserters[1].drop_ticks = 9;
            world.inserters[1].swing_entered_tick = Some(10);
            world.inserters[1].swing_from = Some(InserterPhase::Swing);
            world.inserters[1].turning = Some(TurningArm {
                turn: 0.014,
                extension: 0.03,
                reach: 1.0,
                drop: 1.2,
                angle: 0.25,
                radius: 1.15,
                turned: -1.0,
                lock: Some((0, 96.0)),
                since_grab: 3,
                shut: 1,
                at: Some(12),
            });
            world.inserters[1].control = Control {
                kind: crate::world::ControlKind::FloatClock(FloatClock {
                    period: 60.0,
                    ranges: vec![(0.0, 30.0)],
                    offset: 1,
                    dark_until: 20,
                }),
                ..Control::always()
            };

            let mut latched_ins = world.inserters[1].clone();
            latched_ins.index = 2;
            latched_ins.control = Control {
                kind: crate::world::ControlKind::Planned(vec![
                    Node::Latched { latched: true, base: 1, release: 2 },
                    Node::Fixed(true),
                    Node::SpanBudget { items: 2.0, span_ticks: 10.0, exact_span: None, slack: 0.0, span: Some(5.0), allowed: 1.0, start: 0 },
                ]),
                ..Control::always()
            };
            world.inserters.push(latched_ins);
            world.world_inserter_order.push(2);

            // Drills: belt-fed electric drill (triggers belt_drill_mining_delay on loss) and burner drill.
            world.drills.extend([
                Drill {
                    item: 0,
                    status: 0,
                    held: Inventory { records: vec![(0, 1.0)], constant: false, writes: 0 },
                    progress: 0.75,
                    bonus: 0.125,
                    mining_time: 1.0,
                    step: 0.25,
                    bonus_step: 0.0,
                    results_placed: 0.0,
                    target: Target::Belt { belt: 0, lane: 0, spot: 0.0, stack: 4.0 },
                    control: Control::always(),
                    energy: None,
                    attempted_drop: true,
                    last_update_blocked: false,
                    reports_chest_refusal: false,
                },
                Drill {
                    item: 0,
                    status: 2,
                    held: Inventory { records: vec![], constant: false, writes: 0 },
                    progress: 0.3,
                    bonus: 0.2,
                    mining_time: 1.0,
                    step: 0.25,
                    bonus_step: 0.05,
                    results_placed: 1.0,
                    target: Target::Container { container: 0, trunk_only: true },
                    control: Control::always(),
                    energy: Some(SuppliedBurner { per_tick: 0.05, buffer: 0.04 }),
                    attempted_drop: false,
                    last_update_blocked: true,
                    reports_chest_refusal: true,
                },
            ]);

            // Scheduler with active order, pending, channel waiters, leaving, and updating.
            let mut sched = Scheduling::new(
                vec![
                    Member::new(0, Some(0), None, false, vec![], vec![], vec![]),
                    Member::new(1, None, Some(0), false, vec![], vec![], vec![]),
                    Member::new(2, None, Some(0), true, vec![], vec![], vec![]),
                ],
                2,
                3,
                &[1, 0],
                4,
                true,
                true,
            );
            sched.register_entry(0, &[0]);
            sched.begin_updates();
            let _ = sched.next_update_node();
            sched.activate_node(2);
            sched.members[0].leaving = true;
            sched.updating = Some(1);
            sched.updating_pickups_before = world.inserters[1].items_picked_up - 1.0;
            world.sched = sched;

            // Disturbances: expired (<= tick) and pending (> tick).
            world.disturb = vec![(10, 0, false), (20, 0, false), (25, 1, true)];

            for loss in [false, true] {
                let mut w = world.clone();
                assert_exact_match(&mut w, loss);
            }
        }
    }
}
