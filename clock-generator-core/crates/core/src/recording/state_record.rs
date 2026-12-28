//! The per-tick state record, slot for slot as a comparison with the TypeScript lays it out: every
//! slot a double (integers, booleans and codes converted exactly), -1 for an absent record or a null.
#![forbid(unsafe_code)]

use crate::world::belts::{DROP_REACH, OPEN_LANE_TAIL, STACK_SPACING, Stock};
use crate::world::*;

pub const MAGIC: &[u8; 8] = b"RSIMREC1";
pub const HEADER_BYTES: usize = 32;

const MIN_TRAFFIC_CAP: usize = 32;
const MAX_VECTOR_SLOTS: usize = isize::MAX as usize / size_of::<f64>();
const ROW_TOO_WIDE: &str = "The raw state record row is too wide";
const CAPTURE_TOO_LARGE: &str = "The raw state recording is too large";

// Leave room for the retention tail, a landing and the spacing comparisons within the region
// where f64 represents every integral coordinate exactly. An advance past this region can move
// a stack beyond retention, but cannot round it back into the retained span.
const PRECISE_SPOT_LIMIT: f64 = ((1_u64 << 53) - 256) as f64;

fn traffic_cap(world: &World) -> Result<usize, String> {
    let belts = &world.belts;
    let mut spans: Vec<Option<(f64, f64)>> = vec![None; belts.traffics.len()];
    let precision_error = |index| format!("Cannot record open lane traffic {index}: geometry exceeds recording precision");
    let precise_spot = |spot| (-PRECISE_SPOT_LIMIT..=PRECISE_SPOT_LIMIT).contains(&spot);
    for inserter in &world.inserters {
        let Drop::Belt { traffics, spot_ticks, .. } = &inserter.drop else { continue };
        for &index in traffics {
            let traffic = &belts.traffics[index];
            if traffic.end_units.is_some() || traffic.output_drop.is_some() {
                continue;
            }
            let spot = traffic.spot_units(*spot_ticks);
            if !matches!(traffic.speed, 8.0 | 16.0 | 24.0 | 32.0) || !precise_spot(spot) {
                return Err(precision_error(index));
            }
            spans[index] = Some(spans[index].map_or((spot, spot), |(first, last)| (first.min(spot), last.max(spot))));
        }
    }
    let mut cap = belts.traffic_cap.max(MIN_TRAFFIC_CAP);
    for (index, (traffic, span)) in belts.traffics.iter().zip(spans).enumerate() {
        if traffic.end_units.is_some() {
            continue;
        }
        // Only a feeder can add positions. Any seed can still be present when it adds its stacks.
        let mut needed = traffic.positions.len();
        if let Some((first, last)) = span {
            let registered = traffic.last_spot_units;
            let precise_registered = registered == f64::NEG_INFINITY || (precise_spot(registered) && registered.fract() == 0.0);
            if !precise_registered || traffic.positions.iter().any(|p| p.fract() != 0.0) {
                return Err(precision_error(index));
            }
            // Successful drops are strictly above the first spot minus the reach, and at most
            // one travel step beyond their spot. Advance retains through the farthest spot's
            // tail. The count is the one of most_stacks.
            let lower = first as i64 - DROP_REACH as i64;
            let upper = last.max(registered) as i64 + OPEN_LANE_TAIL as i64;
            let span = (upper - lower) as u64;
            let gap = traffic.speed.min(STACK_SPACING) as u64;
            let placed = usize::try_from(2 + span.div_ceil(gap)).map_err(|_| ROW_TOO_WIDE)?;
            needed = needed.checked_add(placed).ok_or(ROW_TOO_WIDE)?;
        }
        cap = cap.max(needed);
    }
    Ok(cap)
}

fn add_slots(slots: &mut usize, count: usize, width: usize) -> Option<()> {
    *slots = slots.checked_add(count.checked_mul(width)?)?;
    Some(())
}

// The width without traffic positions. These columns depend only on the installed world.
fn fixed_slots(world: &World) -> Option<usize> {
    let items = world.items.len();
    let n = world.inserters.len();
    let mut slots = 1;
    add_slots(&mut slots, world.containers.len(), items.checked_add(2)?)?;
    let b = &world.belts;
    add_slots(&mut slots, b.belts.len(), items.checked_mul(3)?)?;
    add_slots(&mut slots, b.lanes.len(), 4)?;
    add_slots(&mut slots, b.traffics.len(), 3)?;
    for &cap in &b.stock_caps {
        slots = slots.checked_add(3)?;
        add_slots(&mut slots, cap, 2)?;
    }
    for (lane, caps) in b.shared_lanes.iter().zip(&b.shared_caps) {
        slots = slots.checked_add(10)?.checked_add(caps.active)?.checked_add(caps.taken_at)?.checked_add(caps.put_on_at)?;
        add_slots(&mut slots, caps.stacks, 2)?;
        add_slots(&mut slots, lane.feeders.len(), 2)?;
    }
    for c in &world.containers {
        if let ContainerKind::Slots { slots: cells, .. } = &c.kind {
            add_slots(&mut slots, cells.len() + c.own_slots().len(), 2)?;
        }
        if let ContainerKind::Weight(w) = &c.kind {
            slots = slots.checked_add(2)?;
            add_slots(&mut slots, w.slot_cap, 2)?;
        }
    }
    add_slots(&mut slots, world.drills.len(), items.checked_add(4)?)?;
    if let Some(o) = &world.belts.output_belt {
        slots = slots.checked_add(5)?;
        add_slots(&mut slots, o.put_cap, 2)?;
        for l in &o.lines {
            slots = slots.checked_add(2)?;
            add_slots(&mut slots, l.cap, 2)?;
        }
    }
    for m in &world.machines {
        add_slots(&mut slots, items, 3)?;
        slots = slots.checked_add(14 + 4 * usize::from(m.burner.is_some()))?.checked_add(m.carry.len())?;
    }
    add_slots(&mut slots, n, items.checked_add(22)?)?;
    add_slots(&mut slots, n, 4)?;
    add_slots(&mut slots, world.sched.channels.len(), n.checked_add(1)?)?;
    slots.checked_add(5)
}

struct Layout {
    slots: usize,
    traffic_cap: usize,
}

impl Layout {
    fn of(world: &World) -> Result<Self, String> {
        let traffic_cap = traffic_cap(world)?;
        let mut slots = fixed_slots(world).ok_or(ROW_TOO_WIDE)?;
        add_slots(&mut slots, world.belts.traffics.len(), traffic_cap).ok_or(ROW_TOO_WIDE)?;
        if slots > MAX_VECTOR_SLOTS {
            return Err(ROW_TOO_WIDE.into());
        }
        Ok(Self { slots, traffic_cap })
    }

    fn from_slots(world: &World, slots: usize) -> Result<Self, String> {
        let fixed = fixed_slots(world).ok_or(ROW_TOO_WIDE)?;
        if slots > MAX_VECTOR_SLOTS {
            return Err(ROW_TOO_WIDE.into());
        }
        let count = world.belts.traffics.len();
        let traffic_cap = match slots.checked_sub(fixed) {
            Some(0) if count == 0 => 0,
            Some(extra) if count != 0 && extra.is_multiple_of(count)
                && extra / count >= world.belts.traffic_cap.max(MIN_TRAFFIC_CAP) => extra / count,
            _ => return Err("The raw state record width does not match the world".into()),
        };
        Ok(Self { slots, traffic_cap })
    }

    fn append(&self, world: &World, out: &mut Vec<f64>) -> Result<(), String> {
        if let Some(t) = world.belts.traffics.iter().find(|t| t.positions.len() > self.traffic_cap) {
            return Err(format!("A traffic holds {} stacks, beyond its {} raw record slots", t.positions.len(), self.traffic_cap));
        }
        let start = out.len();
        write_row(world, self.traffic_cap, out);
        debug_assert_eq!(out.len() - start, self.slots);
        Ok(())
    }
}

/// Measure one row before the capture starts. Use this same width for every call to [record]
/// and for the [header]; the initial traffic can include stacks outside the feeders' span.
pub fn slots_of(world: &World) -> Result<usize, String> {
    Ok(Layout::of(world)?.slots)
}

fn b(x: bool) -> f64 {
    if x {
        1.0
    } else {
        0.0
    }
}

fn inventory(out: &mut Vec<f64>, inv: &Inventory, items: usize) {
    for item in 0..items {
        out.push(inv.record_of(item).unwrap_or(-1.0));
    }
}

/// The output of [record], either a standalone row or part of a fixed-width capture.
pub enum RecordOutput<'a> {
    Snapshot(&'a mut Vec<f64>),
    Capture(usize, &'a mut Vec<f64>),
}

impl<'a> From<&'a mut Vec<f64>> for RecordOutput<'a> {
    fn from(out: &'a mut Vec<f64>) -> Self {
        Self::Snapshot(out)
    }
}

impl<'a> From<(usize, &'a mut Vec<f64>)> for RecordOutput<'a> {
    fn from((width, out): (usize, &'a mut Vec<f64>)) -> Self {
        Self::Capture(width, out)
    }
}

/// Append the world as it stands. Pass `&mut out` for a standalone snapshot or
/// `(width, &mut out)` for a capture, with the width measured once by [slots_of].
pub fn record<'a>(world: &World, output: impl Into<RecordOutput<'a>>) {
    let (layout, out) = match output.into() {
        RecordOutput::Snapshot(out) => (Layout::of(world), out),
        RecordOutput::Capture(width, out) => (Layout::from_slots(world, width), out),
    };
    let layout = layout.unwrap_or_else(|err| panic!("{err}"));
    out.try_reserve(layout.slots).unwrap_or_else(|err| panic!("{CAPTURE_TOO_LARGE}: {err}"));
    layout.append(world, out).unwrap_or_else(|err| panic!("{err}"));
}

fn write_row(world: &World, cap: usize, out: &mut Vec<f64>) {
    let items = world.items.len();
    let n = world.inserters.len();
    let tick = world.tick;
    out.push(tick as f64);
    for c in &world.containers {
        inventory(out, &c.inventory, items);
        out.push(c.withheld.len() as f64);
        out.push(c.refused.len() as f64);
    }
    // belts and lanes: raw fields, nothing advanced
    let belts = &world.belts;
    for belt in &belts.belts {
        inventory(out, &belt.inventory, items);
        out.extend(belt.withheld.iter().map(|&x| b(x)));
        out.extend(belt.refused.iter().map(|&x| b(x)));
    }
    for lane in &belts.lanes {
        let m = &lane.motion;
        out.extend_from_slice(&[b(m.tracked), m.gap, b(m.moving), m.at as f64]);
    }
    for t in &belts.traffics {
        out.extend_from_slice(&[t.tick as f64, t.last_spot_units, t.positions.len() as f64]);
        out.extend((0..cap).map(|k| t.positions.get(k).copied().unwrap_or(-1.0)));
    }
    for (s, &cap) in belts.stocks.iter().zip(&belts.stock_caps) {
        let (tick, last_take_tick, mut entries) = match s {
            Stock::Backpressure { stock, tick, last_take_tick, .. } => (*tick as f64, *last_take_tick, stock.clone()),
            Stock::Moving { remaining, last_take_tick, .. } => {
                let mut sorted = remaining.clone();
                sorted.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
                (0.0, *last_take_tick, sorted)
            }
            Stock::Reach { last_take_tick, .. } => (0.0, *last_take_tick, vec![]),
            Stock::Fed { stacks, tick, last_take_tick, .. } => (*tick as f64, *last_take_tick, stacks.clone()),
        };
        assert!(entries.len() <= cap, "a pickup stock beyond its {cap} slots");
        out.extend_from_slice(&[tick, last_take_tick, entries.len() as f64]);
        entries.resize(cap, (-1.0, -1.0));
        for (x, y) in entries {
            out.push(x);
            out.push(y);
        }
    }
    // shared lanes: raw fields, never advanced
    let list = |out: &mut Vec<f64>, values: &[f64], cap: usize| {
        assert!(values.len() <= cap, "a shared lane list of {} beyond its {cap} slots", values.len());
        out.push(values.len() as f64);
        out.extend((0..cap).map(|k| values.get(k).copied().unwrap_or(-1.0)));
    };
    for (lane, caps) in belts.shared_lanes.iter().zip(&belts.shared_caps) {
        out.extend_from_slice(&[lane.tick as f64, b(lane.entry_closed), lane.supply_bank, lane.infinite_end_bank, lane.supplied, lane.drained]);
        assert!(lane.stacks.len() <= caps.stacks, "a shared lane of {} stacks beyond its {} slots", lane.stacks.len(), caps.stacks);
        out.push(lane.stacks.len() as f64);
        for k in 0..caps.stacks {
            let (x, count) = lane.stacks.get(k).copied().unwrap_or((-1.0, -1.0));
            out.push(x);
            out.push(count);
        }
        for f in &lane.feeders {
            out.push(f.hand);
            out.push(f.away);
        }
        let active: Vec<f64> = lane.active.iter().map(|&a| a as f64).collect();
        list(out, &active, caps.active);
        list(out, &lane.taken_at, caps.taken_at);
        list(out, &lane.put_on_at, caps.put_on_at);
    }
    // slot storages' slots, drills, the output belt run: raw, never advanced
    for c in &world.containers {
        if let ContainerKind::Slots { slots, .. } = &c.kind {
            for s in slots.iter().chain(c.own_slots().iter().map(|own| &own.cell)) {
                out.push(s.item.map(|i| i as f64).unwrap_or(-1.0));
                out.push(f64::from(s.count));
            }
        }
        // a rocket silo's rocket inventory: its slot count, the weight held, then its slots up to the bound
        if let ContainerKind::Weight(w) = &c.kind {
            assert!(w.slots.len() <= w.slot_cap, "a rocket inventory of {} slots beyond its {} record slots", w.slots.len(), w.slot_cap);
            out.extend_from_slice(&[w.slots.len() as f64, w.used]);
            for k in 0..w.slot_cap {
                let s = w.slots.get(k);
                out.push(s.and_then(|s| s.item).map(|i| i as f64).unwrap_or(-1.0));
                out.push(s.map_or(-1.0, |s| f64::from(s.count)));
            }
        }
    }
    for d in &world.drills {
        out.extend_from_slice(&[d.status as f64, d.progress, d.bonus]);
        inventory(out, &d.held, items);
        out.push(d.results_placed);
    }
    if let Some(o) = &world.belts.output_belt {
        assert!(o.put.len() <= o.put_cap, "output belt puts beyond their slots");
        out.extend_from_slice(&[o.done as f64, o.next_id as f64, o.put.len() as f64]);
        for k in 0..o.put_cap {
            let (line, position) = o.put.get(k).map(|&p| o.recorded_put(p)).map(|(l, p)| (l as f64, p as f64)).unwrap_or((-1.0, -1.0));
            out.push(line);
            out.push(position);
        }
        // the run's cuts and the model's pending end changes (`run.ends.length`, `model.pending.length`)
        out.extend_from_slice(&[o.ends.cuts.len() as f64, o.ends.pending.len() as f64]);
        for (index, l) in o.lines.iter().enumerate() {
            let mut stacks = o.recorded_stacks(index);
            assert!(stacks.len() <= l.cap, "a join line of {} stacks beyond its {} slots", stacks.len(), l.cap);
            out.push(l.end.code());
            out.push(stacks.len() as f64);
            for _ in 0..l.cap {
                let (id, position) = stacks.next().map(|s| (s.id as f64, s.position as f64)).unwrap_or((-1.0, -1.0));
                out.push(id);
                out.push(position);
            }
        }
    }
    for m in &world.machines {
        inventory(out, &m.inventory, items);
        inventory(out, &m.fuel_inventory, items);
        inventory(out, &m.self_inventory, items);
        out.push(f64::from(m.status as u8));
        out.push(m.seconds);
        out.push(m.pending_output);
        out.push(m.bonus_progress);
        out.extend_from_slice(&m.carry);
        out.push(b(m.output_blocked_after_last_tick));
        out.push(b(m.finished_craft_in_last_tick));
        out.push(b(m.started_craft_in_last_tick));
        out.push(b(m.window_opening_take_decider.is_some()));
        out.push(m.window_opening_take_decider.unwrap_or(0.0));
        out.push(m.craft_count as f64);
        out.push(m.crafts_started as f64);
        out.push(m.total_crafted);
        out.push(m.products_finished as f64);
        out.push(m.results_placed);
        if let Some(burner) = &m.burner {
            out.extend_from_slice(&[burner.energy_remaining_j / 1e6, burner.energy_buffer_j / 1e6, burner.fuel_taken, burner.fuel_put_in]);
        }
    }
    for ins in &world.inserters {
        inventory(out, &ins.inventory, items);
        out.push(f64::from(ins.phase as u8));
        out.push(f64::from(ins.status as u8));
        out.push(b(ins.saw_sink_blocked));
        out.push(b(ins.window_opens));
        out.push(b(ins.swing_entered_tick.is_some()));
        out.push(ins.swing_entered_tick.map(|e| (e - tick) as f64).unwrap_or(0.0));
        out.push(ins.swing_from.map(|phase| f64::from(phase as u8)).unwrap_or(-1.0));
        out.push(ins.drop_ticks as f64);
        out.push(ins.pickup_ticks as f64);
        out.push(ins.ticks_in_pickup as f64);
        out.push(b(ins.window_opened));
        out.push(b(ins.waits_for_sink));
        out.push(ins.held.map(|h| h.0 as f64).unwrap_or(-1.0));
        out.push(ins.held.map(|h| h.1).unwrap_or(-1.0));
        out.push(b(ins.enabled));
        out.push(b(ins.belt_grab_decided));
        out.push(b(ins.after_swap));
        match &ins.arm {
            None => out.extend_from_slice(&[-1.0, 0.0, 0.0]),
            Some(arm) => out.extend_from_slice(&[if arm.radius.is_some() { 1.0 } else { 0.0 }, arm.radius.unwrap_or(0.0), arm.last_move_tick]),
        }
        out.push(ins.items_picked_up);
        out.push(ins.items_dropped);
    }
    let s = &world.sched;
    let inserter_of = |member: usize| s.members[member].inserter as f64;
    let list = |out: &mut Vec<f64>, members: &[usize]| {
        for k in 0..n {
            out.push(if k < members.len() { inserter_of(members[k]) } else { -1.0 });
        }
    };
    let active = s.active_order();
    out.push(active.len() as f64);
    list(out, &active);
    let remaining = s.remaining_updates();
    out.push(b(remaining.is_some()));
    out.push(remaining.map(|r| r.len()).unwrap_or(0) as f64);
    list(out, remaining.unwrap_or(&[]));
    for i in 0..n {
        out.push(b(s.is_pending(s.member_of[i])));
    }
    for channel in 0..s.channels.len() {
        let waiters = s.waiters(channel);
        out.push(waiters.len() as f64);
        list(out, &waiters);
    }
    for i in 0..n {
        out.push(b(s.members[s.member_of[i]].leaving));
    }
    match s.updating {
        None => {
            out.push(-1.0);
            out.push(0.0);
        }
        Some(member) => {
            out.push(inserter_of(member));
            let picked = world.inserters[s.members[member].inserter].items_picked_up > s.updating_pickups_before;
            out.push(b(picked));
        }
    }
}

/// The header of a record file: magic, slots per record, records, reserved
pub fn header(slots: usize, records: usize) -> Vec<u8> {
    let mut h = Vec::with_capacity(HEADER_BYTES);
    h.extend_from_slice(MAGIC);
    h.extend_from_slice(&(slots as u64).to_le_bytes());
    h.extend_from_slice(&(records as u64).to_le_bytes());
    h.extend_from_slice(&0u64.to_le_bytes());
    h
}

/// Runs `ticks` ticks of a world, appending its record before the first tick and after each one when `recording`
pub fn run(world: &mut World, ticks: u64, recording: Option<&mut Vec<f64>>) -> Result<(), String> {
    match recording {
        Some(out) => {
            let layout = Layout::of(world)?;
            let rows = usize::try_from(ticks).ok().and_then(|ticks| ticks.checked_add(1));
            let slots = rows.and_then(|rows| rows.checked_mul(layout.slots)).ok_or(CAPTURE_TOO_LARGE)?;
            out.try_reserve_exact(slots).map_err(|err| format!("{CAPTURE_TOO_LARGE}: {err}"))?;
            layout.append(world, out)?;
            for _ in 0..ticks {
                crate::step(world)?;
                layout.append(world, out)?;
            }
        }
        None => {
            for _ in 0..ticks {
                crate::step(world)?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build::{build_of, world_of};
    use crate::config::{FactorioGameData, RadiusTable, config_of_value};
    use serde_json::json;

    fn open_lane_world(feeder_positions: &[f64]) -> World {
        let data: FactorioGameData = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json"
        ))).unwrap();
        let chest = |id| json!({"id": id, "type": "buffer-chest", "storage_size": 48,
            "item_filter": {"name": "iron-plate", "quality": "normal"}, "prototype": "steel-chest"});
        let mut chests = vec![chest(1)];
        let mut inserters = Vec::new();
        for (k, position) in feeder_positions.iter().enumerate() {
            let id = k + 2;
            chests.push(chest(id));
            inserters.push(json!({"id": id, "source": {"type": "chest", "id": id},
                "sink": {"type": "belt", "id": 1, "drop": {"position": position}},
                "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16}));
        }
        let config = config_of_value(json!({
            "setpoint": {"item": {"name": "iron-plate", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [{"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}, {"ingredient": null, "stack_size": 4}]}],
            "chests": chests, "inserters": inserters
        })).unwrap();
        let (mut world, _) = world_of(&build_of(&config, &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap();
        for container in &mut world.containers[1..] {
            container.inventory.set(0, 4800.0);
        }
        assert_eq!(world.belts.traffics[0].end_units, None);
        world
    }

    #[test]
    fn raw_record_keeps_every_stack_on_an_open_lane() {
        const TICKS: u64 = 1500;
        let mut world = open_lane_world(&[-30.0, 7.0]);
        let mut plain = world.clone();
        let width = slots_of(&world).unwrap();
        let mut snapshots = Vec::new();
        for tick in 0..=TICKS {
            let t = &plain.belts.traffics[0];
            let hand = &plain.inserters[0];
            snapshots.push((t.tick, t.last_spot_units, t.positions.clone(), hand.phase as u8, hand.items_dropped));
            if tick < TICKS {
                run(&mut plain, 1, None).unwrap();
            }
        }
        let peak = snapshots.iter().map(|(_, _, positions, _, _)| positions.len()).max().unwrap();
        eprintln!("open lane: peak {peak}, record width {width}");
        assert!(peak > 32);

        let mut output = Vec::new();
        run(&mut world, TICKS, Some(&mut output)).unwrap();
        assert_eq!(output.len(), (TICKS as usize + 1) * width);
        // Tick, three one-item chests, one one-item belt and its two lanes precede lane 1's traffic.
        let traffic_col = 1 + 3 * 3 + 3 + 2 * 4;
        // Each traffic has three fields and 304 position slots at this span and speed; lane 2's traffic follows lane 1's.
        let lane_two_col = traffic_col + 3 + 304;
        let hand_col = lane_two_col + 3 + 304;
        for (tick, (row, (traffic_tick, last_spot, positions, phase, dropped))) in
            output.chunks_exact(width).zip(&snapshots).enumerate()
        {
            assert_eq!(row[0], tick as f64);
            assert_eq!(row[traffic_col], *traffic_tick as f64);
            assert_eq!(row[traffic_col + 1].to_bits(), last_spot.to_bits());
            assert_eq!(row[traffic_col + 2], positions.len() as f64);
            let start = traffic_col + 3;
            assert_eq!(row[start..start + positions.len()].iter().map(|p| p.to_bits()).collect::<Vec<_>>(),
                positions.iter().map(|p| p.to_bits()).collect::<Vec<_>>());
            assert!(row[start + positions.len()..lane_two_col].iter().all(|&p| p == -1.0));
            // nothing drops onto lane 2: its traffic holds no stack
            assert_eq!(row[lane_two_col + 2], 0.0);
            assert_eq!(row[hand_col + 1], f64::from(*phase));
            assert_eq!(row[hand_col + 22], *dropped);
        }
        assert_eq!(world.belts.traffics[0].positions, plain.belts.traffics[0].positions);
        assert_eq!(world.inserters[0].items_dropped, plain.inserters[0].items_dropped);
    }

    #[test]
    fn raw_record_rejects_imprecise_open_lane_geometry() {
        let spot = (2_f64.powi(59) + 128.0) / 256.0;
        let mut world = open_lane_world(&[spot]);
        let mut plain = world.clone();
        run(&mut plain, 4, None).unwrap();
        assert_eq!(plain.tick, world.tick + 4);
        let mut output = vec![42.0];
        let err = run(&mut world, 4, Some(&mut output)).unwrap_err();
        assert!(err.contains("open lane") && err.contains("precision"), "{err}");
        assert_eq!(world.tick, 0);
        assert_eq!(output, [42.0]);
    }

    #[test]
    fn raw_record_diagnoses_unrepresentable_row_size() {
        let mut world = open_lane_world(&[0.0]);
        world.belts.traffic_cap = usize::MAX;
        run(&mut world, 1, None).unwrap();
        let mut output = vec![42.0];
        assert_eq!(slots_of(&world).unwrap_err(), "The raw state record row is too wide");
        assert_eq!(run(&mut world, 1, Some(&mut output)).unwrap_err(), "The raw state record row is too wide");
        assert_eq!(world.tick, 1);
        assert_eq!(output, [42.0]);

        let mut world = open_lane_world(&[0.0]);
        assert_eq!(run(&mut world, u64::MAX, Some(&mut output)).unwrap_err(), "The raw state recording is too large");
        assert_eq!(world.tick, 0);
        assert_eq!(output, [42.0]);
    }

    #[test]
    fn raw_record_seeded_capture_keeps_fixed_columns() {
        let mut world = open_lane_world(&[0.0]);
        // A legacy description can carry positions beyond the registered spot and its padding cap.
        // These seeds disappear on the feeder's first advance.
        assert_eq!(world.belts.traffic_cap, 32);
        world.belts.traffics[0].positions = (0..40).map(|k| 512.0 + 64.0 * f64::from(k)).collect();
        let mut manual = world.clone();
        let width = slots_of(&manual).unwrap();
        let ticks = 100;
        let mut output = Vec::new();
        for tick in 0..=ticks {
            record(&manual, (width, &mut output));
            if tick < ticks {
                run(&mut manual, 1, None).unwrap();
            }
        }
        let mut recorded = Vec::new();
        run(&mut world, ticks, Some(&mut recorded)).unwrap();
        assert_eq!(output.len(), width * (ticks as usize + 1));
        assert!(recorded.iter().map(|n| n.to_bits()).eq(output.iter().map(|n| n.to_bits())));
        let h = header(width, ticks as usize + 1);
        assert_eq!(&h[..8], MAGIC);
        assert_eq!(u64::from_le_bytes(h[8..16].try_into().unwrap()), width as u64);
        assert_eq!(u64::from_le_bytes(h[16..24].try_into().unwrap()), ticks + 1);
        assert_eq!(&h[24..], &[0; 8]);
        // The 18-slot prefix, then 3 traffic fields and 48 positions for each lane, one hand and its scheduler.
        let traffic_col = 18;
        let hand_col = 120;
        assert_eq!(width, 156);
        let first = &output[..width];
        let last = &output[output.len() - width..];
        assert_eq!(first[traffic_col + 2], 40.0);
        assert_eq!(first[traffic_col + 3], 512.0);
        assert_eq!(first[hand_col - 1], -1.0);
        assert!(last[traffic_col + 2] < 40.0);
        assert_eq!(last[hand_col + 1], f64::from(manual.inserters[0].phase as u8));
        assert_eq!(last[hand_col + 22], manual.inserters[0].items_dropped);
    }

    #[test]
    fn raw_record_keeps_the_small_open_lane_padding() {
        let mut world = open_lane_world(&[0.0]);
        let mut output = Vec::new();
        run(&mut world, 100, Some(&mut output)).unwrap();
        let width = slots_of(&world).unwrap();
        assert_eq!(width, 124);
        assert_eq!(output.len(), 101 * width);
        let row = &output[100 * width..];
        let count = row[20] as usize;
        assert!(count > 0 && count < 32);
        assert!(row[21 + count..53].iter().all(|&p| p == -1.0));
    }

    #[test]
    fn raw_record_keeps_every_stack_in_a_long_bounded_queue() {
        let data: FactorioGameData = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json"
        ))).unwrap();
        let config = config_of_value(json!({
            "setpoint": {"item": {"name": "iron-plate", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [{"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}, {"ingredient": null, "stack_size": 4}]}],
            "chests": [
                {"id": 1, "type": "buffer-chest", "storage_size": 48, "item_filter": {"name": "iron-plate", "quality": "normal"}, "prototype": "steel-chest"},
                {"id": 2, "type": "buffer-chest", "storage_size": 48, "item_filter": {"name": "iron-plate", "quality": "normal"}, "prototype": "steel-chest"}
            ],
            "inserters": [
                {"id": 1, "source": {"type": "chest", "id": 1},
                    "sink": {"type": "belt", "id": 1, "drop": {"position": -1}},
                    "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16},
                {"id": 2, "source": {"type": "chest", "id": 2},
                    "sink": {"type": "belt", "id": 1, "drop": {"position": 7.3, "front_end_position": 8}},
                    "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16}
            ]
        })).unwrap();
        let (mut world, _) = world_of(&build_of(&config, &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap();
        world.containers[0].inventory.set(0, 4800.0);
        let mut plain = world.clone();
        let ticks = 450;
        let mut queues = vec![vec![]];
        for _ in 0..ticks {
            run(&mut plain, 1, None).unwrap();
            queues.push(plain.belts.traffics[0].positions.clone());
        }
        let max_queue = queues.iter().map(Vec::len).max().unwrap();
        let width = slots_of(&world).unwrap();
        assert!(max_queue > 32);
        eprintln!("maximum queue: {max_queue}, record width: {width}");

        let mut output = Vec::new();
        run(&mut world, ticks, Some(&mut output)).unwrap();
        assert_eq!(output.len(), (ticks as usize + 1) * width);
        // Tick, two one-item chests, one one-item belt and its two lanes precede lane 1's traffic.
        let traffic_col = 1 + 2 * 3 + 3 + 2 * 4;
        for (tick, (row, queue)) in output.chunks_exact(width).zip(&queues).enumerate() {
            assert_eq!(row[0], tick as f64);
            assert_eq!(row[traffic_col + 2], queue.len() as f64);
            assert_eq!(&row[traffic_col + 3..traffic_col + 3 + queue.len()], queue);
        }
        assert_eq!(world.belts.traffics[0].positions, plain.belts.traffics[0].positions);
        // The sink is full and the feeder has no room to put down the next stack.
        assert_eq!(world.belts.traffics[0].positions.len(), max_queue);
        let mut final_plain = Vec::new();
        record(&plain, (width, &mut final_plain));
        assert!(output[output.len() - width..].iter().zip(final_plain).all(|(recorded, plain)| recorded.to_bits() == plain.to_bits()));
    }

    #[test]
    fn raw_record_keeps_machine_status_hand_phase_status_and_nullable_swing_origin() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        assert_eq!(world.belts.traffic_cap, 32);
        let mut before = Vec::new();
        record(&world, &mut before);
        world.machines[0].status = MachineStatus::NoFuel;
        let hand = &mut world.inserters[0];
        hand.phase = InserterPhase::Swing;
        hand.status = InserterPhase::Pickup;
        hand.swing_from = Some(InserterPhase::Idle);
        let mut after = Vec::new();
        record(&world, &mut after);
        assert_eq!(before.len(), after.len());
        let changed: Vec<_> = before.iter().zip(after).enumerate()
            .filter_map(|(i, (&old, new))| (old.to_bits() != new.to_bits()).then_some((i, old, new)))
            .collect();
        let values: Vec<_> = changed.iter().map(|&(_, old, new)| (old, new)).collect();
        assert_eq!(values, [(1.0, 3.0), (0.0, 2.0), (0.0, 1.0), (-1.0, 0.0)]);
        assert_eq!(changed[2].0, changed[1].0 + 1);
        assert_eq!(changed[3].0, changed[1].0 + 6);
    }
}
