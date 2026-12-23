//! Output buffer geometry and a lower bound from optimistic join service.
use super::{config_inserter, graph_of, preflight, Status};
use crate::config::{Config, LineEnd, ReceivingEntity, SideLoadSide};
use crate::output_belt::{GAP, STEP};
use crate::plan::{PlanBuild, PlanInserter, Setpoint};
use serde::Serialize;
#[cfg(test)]
use std::ops::Range;

const TILE: i64 = 256;
const DROP_SPOT: i64 = 128;
const JOIN_POINT: i64 = 67;
const HAND: f64 = 16.0;

/// A bound for each whole count through `through_count`; every other count is unknown.
#[derive(Debug, Clone, Serialize)]
pub struct OutputSwingLimit {
    pub through_count: u64,
    pub wait: i64,
    pub swing_ticks: i64,
    pub placement: Placement,
}

impl OutputSwingLimit {
    pub(crate) fn known_wait(&self, count: u64) -> Option<u64> {
        (count > 0 && count <= self.through_count).then_some(self.wait as u64)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Placement {
    pub belt: u64,
    pub tiles: u64,
    pub sender: String,
    pub receiver: String,
    pub copy: u64,
    pub upstream_copy: u64,
}

/// Aligned four-stack trains in two isolated one-tile buffers. The arms and
/// their supply must run independently of the generated windows. Geometry
/// alone can identify the travel shift, but cannot identify the hand phases.
pub(crate) fn output_swing_limit(config: &Config, build: &PlanBuild, setpoint: &Setpoint) -> Option<OutputSwingLimit> {
    if setpoint.destroyed || setpoint.copies != 2.0 || config.drills.is_some() || config.fluid_topology.is_some()
        || config.belts.len() != 1 || config.output_belt.is_some() {
        return None;
    }
    let graph = graph_of(config).ok()??;
    if graph.copies != 2 || !graph.splitters.is_empty() || !graph.fallbacks.is_empty()
        || graph.drops.len() != 2 || graph.side_loads.len() != 2 || graph.lines.len() != 5 {
        return None;
    }
    let drop = |copy| graph.drops.iter().find(|drop| drop.copy == copy);
    let upstream = drop(1)?;
    let downstream = drop(2)?;
    if upstream.inserter != downstream.inserter || upstream.line == downstream.line {
        return None;
    }
    let sender = config_inserter(config, downstream.inserter)?;
    let belt = &config.belts[0];
    // Factorio 2.1.24 straight-buffer check set (turbo, stack 4).
    // the output belt carries the item on both lanes alike (a converted one-lane output belt)
    if belt.kind != "turbo-transport-belt" || belt.id != sender.sink.id || belt.lanes.len() != 2
        || belt.lanes.iter().any(|lane| lane.stack_size != 4.0 || lane.ingredient.as_ref() != Some(&setpoint.item))
        || sender.sink.drop.is_some() {
        return None;
    }
    if preflight(config).ok()?.iter().any(|row| row.status != Status::Graph) {
        return None;
    }
    let line = |id: &str| graph.lines.iter().find(|line| line.id == id);
    let receiver = |drop: &crate::config::OutputDrop| {
        let buffer = line(&drop.line)?;
        let load = graph.side_loads.iter().find(|load| load.sender == drop.line)?;
        (drop.spot == DROP_SPOT && buffer.length == TILE && buffer.feeds.is_none() && buffer.end.is_none()
            && load.side == SideLoadSide::Downstream && load.onto == ReceivingEntity::Belt)
            .then(|| line(&load.receiver)).flatten()
    };
    let upstream_main = receiver(upstream)?;
    let downstream_main = receiver(downstream)?;
    if upstream_main.length != TILE || upstream_main.feeds.as_deref() != Some(&downstream_main.id)
        || upstream_main.end.is_some() || downstream_main.end.is_some() || downstream_main.length % TILE != 0 {
        return None;
    }
    let loader = line(downstream_main.feeds.as_deref()?)?;
    if loader.end != Some(LineEnd::Loader) || loader.feeds.is_some() || loader.length != TILE / 2 {
        return None;
    }

    let (hand_ticks, repeats, swing_ticks) = fixed_hand_cadence(config, build, setpoint, downstream.inserter)?;
    if downstream_main.length / STEP != hand_ticks {
        return None;
    }

    let buffer = Buffer { route_after_drop: 0, spot: DROP_SPOT, step: STEP, join_point: JOIN_POINT };
    let first_crossing = buffer.free_join().1.0;
    // Four upstream stacks spaced GAP apart. At the downstream join the
    // first two prevent the first crossing, and a head can land only when
    // the fourth is the sole stack in its receiving range.
    let service = first_crossing + buffer.room() as i64 * GAP / STEP;
    let last_free_put = 4;
    let wait = service - last_free_put;
    // All listed variants use an integral number of these hand intervals.
    // Restrict to the existing 2,400-tick observed-window horizon. Divide by
    // three because Time Study and Coordinated Sources can set a longer repeat
    // than the configured or natural LCM read here. A lower count only skips less.
    let through_count = 2400 / hand_ticks / repeats / 3;
    (through_count > 0).then_some(OutputSwingLimit {
        through_count: through_count as u64,
        wait,
        swing_ticks,
        placement: Placement { belt: belt.id, tiles: 1, sender: downstream.line.clone(), receiver: downstream_main.id.clone(),
            copy: 2, upstream_copy: 1 },
    })
}

fn fixed_hand_cadence(config: &Config, build: &PlanBuild, setpoint: &Setpoint, sender: u64) -> Option<(i64, i64, i64)> {
    let machine = match build.machines.as_slice() { [machine] => machine, _ => return None };
    let [output] = machine.outputs.as_slice() else { return None };
    let [(ingredient, amount)] = machine.ingredients.as_slice() else { return None };
    let [limit] = machine.limits.as_slice() else { return None };
    if machine.productivity != 0.0 || machine.fuel.is_some() || machine.target.is_some() || machine.places_results
        || output.item != setpoint.item || output.item == *ingredient || output.chance != 1.0 || output.extra != 0.0
        || output.amount <= 0.0 || output.amount.fract() != 0.0 || (HAND % output.amount) != 0.0
        || amount.fract() != 0.0 || *amount <= 0.0 {
        return None;
    }
    let arm = build.inserters.iter().find(|arm| arm.key == format!("inserter:{sender}"))?;
    if build.inserters.len() != 2 {
        return None;
    }
    let feed = build.inserters.iter().find(|other| other.key != arm.key)?;
    let source: u64 = feed.source.strip_prefix("chest:")?.parse().ok()?;
    let chest = config.chests.as_ref()?.iter().find(|chest| chest.id == source && chest.kind == "infinity-chest")?;
    let crate::contracts::config::ChestFilters::Infinity(filters) = chest.item_filter.as_ref()? else { return None };
    let input_hand = feed.hand_for(ingredient);
    if !filters.iter().any(|filter| &filter.item_name == ingredient && filter.request_count >= input_hand) {
        return None;
    }
    let plain = |arm: &PlanInserter, item: &crate::ItemRef| {
        let id = arm.key.strip_prefix("inserter:")?.parse().ok()?;
        let entity = config_inserter(config, id)?;
        (arm.always_by_config && matches!(arm.items.as_slice(), [only] if only == item) && entity.overrides.as_ref()?.animation.is_none()
            && entity.prototype.as_deref() == Some("stack-inserter") && entity.quality.as_deref() == Some("legendary")
            && arm.swing_ticks == 3.0).then_some(())
    };
    plain(arm, &output.item)?;
    plain(feed, ingredient)?;
    if arm.source != machine.key || feed.sink != machine.key || arm.hand_for(&output.item) != HAND {
        return None;
    }

    let craft_step = machine.crafting_speed / 60.0;
    let craft_ticks = machine.energy_required / craft_step;
    // A binary-exact step and a small integral count make the machine's
    // addition/subtraction exact, with no residual progress carried.
    if !craft_step.is_normal() || craft_step.to_bits() & ((1u64 << 52) - 1) != 0
        || !(1.0..=40.0).contains(&craft_ticks) || craft_ticks.fract() != 0.0 {
        return None;
    }
    let hand_ticks = (craft_ticks * HAND / output.amount) as i64;
    // A 12-tick supply swing plus one visit to start refilling must fit
    // before the in-flight ingredients are exhausted. A full return from
    // the longest blocked output drop takes less than 20 ticks.
    let needed_during_refill = (13.0 / craft_ticks).ceil() * amount + amount;
    let output_during_return = (20.0 / craft_ticks).ceil() * output.amount;
    if hand_ticks < 24 || input_hand < needed_during_refill || *limit < needed_during_refill
        || output.stack? <= output_during_return + output.amount
        || crate::build::overload_multiplier(machine.crafting_speed, machine.energy_required) * output.amount
            <= output_during_return + output.amount
        || setpoint.items_per_second * hand_ticks as f64 != 2.0 * 60.0 * HAND {
        return None;
    }
    // The only ingredient transfer is a ratio with an integral denominator
    // at most the full input hand. A stated larger LCM must fit as well.
    let stated_lcm = config.overrides.as_ref().and_then(|overrides| overrides.get("lcm"))
        .and_then(serde_json::Value::as_f64).unwrap_or(1.0);
    let transfers = crate::fraction::Fraction::parse(HAND * amount / output.amount).ok()?
        .div(&crate::fraction::Fraction::parse(input_hand).ok()?).ok()?;
    let repeats = stated_lcm.max(transfers.denominator());
    if !repeats.is_finite() || repeats.fract() != 0.0 || repeats > 2400.0 {
        return None;
    }
    Some((hand_ticks, repeats as i64, 12))
}

pub(super) struct Buffer {
    /// Length of the lines downstream of the drop line, through the sender.
    pub route_after_drop: i64,
    pub spot: i64,
    pub step: i64,
    pub join_point: i64,
}

impl Buffer {
    pub fn room(&self) -> usize {
        // A refused head stands at zero. The queue closes up across line
        // boundaries (OutputBelt::ahead_on_path). A put at spot + GAP is refused
        // (OutputBelt::landing_among).
        let refusal = self.route_after_drop + self.spot + GAP;
        ((refusal + GAP - 1) / GAP) as usize
    }

    /// Last tick and position on the sender, then first tick and position on
    /// the receiver. The head crosses only when its next position is negative.
    pub fn free_join(&self) -> ((i64, i64), (i64, i64)) {
        let first_put = self.route_after_drop + self.spot - self.step;
        let (last_tick, sender) = (first_put / self.step, first_put % self.step);
        (
            (last_tick, sender),
            (last_tick + 1, self.join_point - self.step + sender),
        )
    }
}

/// A burst starts with empty storage, and the earliest possible service is
/// independently known. If capacity is exhausted before then, the next put
/// must have been refused by its scheduled tick. A judge must see some of
/// that wait, even if it cuts the observation short.
#[cfg(test)]
pub(super) fn blocked_burst_wait(
    room: usize,
    free_puts: &[i64],
    first_service: Option<i64>,
    judged: &[Range<i64>],
) -> Option<i64> {
    let Some(&refusal) = free_puts.get(room) else {
        return Some(0);
    };
    let first_service = first_service?;
    if refusal >= first_service {
        return Some(0);
    }
    judged
        .iter()
        .map(|span| {
            let end = span.end.min(first_service);
            (end > refusal && end > span.start).then_some(end - refusal)
        })
        .collect::<Option<Vec<_>>>()?
        .into_iter()
        .min()
}

#[cfg(test)]
#[path = "output_swing_limit_check_set.rs"]
mod check_set;
#[cfg(test)]
pub(super) use check_set::replay_check_set;
