//! Physical simulator state and cumulative output at the start-phase proof's bin boundaries.
use crate::config::Labels;
pub(crate) use crate::contracts::options::phase_crossings::{MergerRequest, Request};
use crate::export::{shortfall_of_bins, Watched};
use crate::world::{Control, ControlKind, World};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fmt::Write;

type Key = (i64, Vec<u64>);
type Orbit = HashMap<Key, usize>;

fn indices(labels: &Labels, ids: &[String]) -> Result<Vec<usize>, String> {
    ids.iter()
        .map(|id| {
            labels.inserters.iter().position(|(name, _)| name == id)
                .ok_or_else(|| format!("start phase proof: no inserter {id}"))
        })
        .collect()
}

struct Tallies {
    start: Vec<f64>,
    outputs: Vec<usize>,
    exports: Vec<Vec<usize>>,
}

struct Counts {
    dropped: f64,
    exports: Vec<f64>,
}

impl Tallies {
    fn new(world: &World, outputs: Vec<usize>, exports: Vec<Vec<usize>>) -> Self {
        let start = world.inserters.iter().map(|inserter| inserter.items_dropped).collect();
        Self { start, outputs, exports }
    }

    fn counts(&self, world: &World) -> Counts {
        let sum = |ids: &[usize]| ids.iter()
            .map(|&id| world.inserters[id].items_dropped - self.start[id]).sum();
        Counts { dropped: sum(&self.outputs), exports: self.exports.iter().map(|ids| sum(ids)).collect() }
    }
}

fn crossing(
    world: &mut World,
    start_tick: i64,
    local_tick: i64,
    circuit_latency: i64,
) -> Result<Key, String> {
    let until = start_tick.checked_add(local_tick).ok_or("start phase proof: bin exceeds the tick range")?;
    while world.tick < until {
        crate::step(world)?;
    }
    let blackout_left = (circuit_latency - (world.tick - start_tick)).max(0);
    Ok((blackout_left, crate::keys::observed_words(world, false)?))
}

pub fn record(mut world: World, labels: &Labels, request: &Request) -> Result<Value, String> {
    let start_tick = world.tick;
    if start_tick < 0 || request.offset < 0 || request.bin_ticks <= 0 || request.max_crossings > 48 || request.circuit_latency < 0 {
        return Err("start phase proof: invalid crossing range or start".into());
    }
    let outputs = indices(labels, &request.output_ids)?;
    let exports = request.exports.iter().map(|ids| indices(labels, ids)).collect::<Result<Vec<_>, _>>()?;
    let tallies = Tallies::new(&world, outputs, exports);
    let mut rows = vec![];
    let mut own = HashSet::new();
    for boundary in 0..=request.max_crossings {
        let tick = request.bin_ticks.checked_mul(boundary as i64)
            .and_then(|ticks| request.offset.checked_add(ticks))
            .ok_or("start phase proof: bin exceeds the tick range")?;
        let (blackout, words) = crossing(&mut world, start_tick, tick, request.circuit_latency)?;
        let mut key = format!("{blackout}:");
        for word in words {
            write!(key, "{word:x},").expect("write to String");
        }
        let counts = tallies.counts(&world);
        let done = request.known.contains(&key) || !own.insert(key.clone());
        rows.push(json!({"key": key, "tick": tick, "dropped": counts.dropped, "exports": counts.exports}));
        if done {
            break;
        }
    }
    Ok(Value::Array(rows))
}

/// A window on the integer lattice of the clock's physical counter. Only positions below its modulus
/// can be enabled, including when the configured fractional range ends at the modulus itself.
fn rotate(control: &mut Control, offset: i64) {
    let ControlKind::Clock { window_cycle_ticks: period, scale, starts, ends, memo, .. } = &mut control.kind
    else { unreachable!("a rotatable control was validated against the snapshot") };
    let shift = offset * *scale % *period;
    let mut ranges = Vec::with_capacity(starts.len() + 1);
    for (&start, &end) in starts.iter().zip(ends.iter()) {
        let start = start.max(0);
        let end = end.min(*period - 1);
        if start <= end {
            let rotated = (start + shift) % *period;
            let last = rotated + end - start;
            ranges.push((rotated, last.min(*period - 1)));
            if last >= *period {
                ranges.push((0, last - *period));
            }
        }
    }
    ranges.sort_unstable();
    (*starts, *ends) = ranges.into_iter().unzip();
    *memo = Default::default();
}

pub(in crate::execution) struct Rotations {
    inserters: Vec<usize>,
    drills: Vec<usize>,
}

impl Rotations {
    pub(in crate::execution) fn new(world: &World, labels: &Labels, request: &MergerRequest) -> Result<Self, String> {
        let mut rotations = Self { inserters: vec![], drills: vec![] };
        let mut seen = HashSet::new();
        for id in &request.rotated_ids {
            if !seen.insert(id) {
                return Err(format!("start phase proof: duplicate rotated id {id}"));
            }
            let control = if let Some(k) = labels.inserters.iter().position(|(name, _)| name == id) {
                rotations.inserters.push(k);
                &world.inserters[k].control
            } else if let Some(k) = labels.drills.iter().position(|name| name == id) {
                rotations.drills.push(k);
                &world.drills[k].control
            } else {
                return Err(format!("start phase proof: no clock entity {id}"));
            };
            if !control.is_game_clock || !matches!(control.kind,
                ControlKind::Clock { window_cycle_ticks, dark_until, scale, .. }
                if window_cycle_ticks == request.counter_ticks && dark_until == request.circuit_latency
                    && (!request.can_merge || scale == 1))
            {
                return Err(format!("start phase proof: {id} is not on the main counter"));
            }
        }
        Ok(rotations)
    }

    pub(in crate::execution) fn phase(&self, snapshot: &World, offset: i64) -> World {
        let mut world = snapshot.clone();
        for &k in &self.inserters {
            rotate(&mut world.inserters[k].control, offset);
        }
        for &k in &self.drills {
            rotate(&mut world.drills[k].control, offset);
        }
        world.controls_changed();
        world
    }
}

#[derive(Serialize)]
pub struct MergerOutcome {
    holds: bool,
    phases_checked: i64,
    proven: bool,
    unresolved_phases: i64,
    merged_phases: i64,
    ticks: i64,
    /// Includes the snapshot's single fill, whereas ticks counts the starts from the prepared state.
    simulated_ticks: i64,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    failure: Option<Failure>,
}

#[derive(Serialize)]
struct Failure {
    failed_start_offset: i64,
    failed_output_items: f64,
    failed_target_production: TargetProduction,
    failed_output_basis: &'static str,
}

#[derive(Serialize)]
struct TargetProduction {
    valid: bool,
    shortfall: f64,
    output_items_per_window_cycle: f64,
    evidence: &'static str,
}

struct Verdict {
    holds: bool,
    target: TargetProduction,
}

fn verdict(
    request: &MergerRequest,
    watched: &[Watched],
    bins: &[Counts],
    end: &Counts,
    proven: bool,
) -> Verdict {
    let count = bins.len() as f64;
    let total = end.dropped - bins[0].dropped;
    let expected = request.expected_per_bin * count;
    let target = TargetProduction {
        valid: total >= expected,
        shortfall: (expected - total).max(0.0),
        output_items_per_window_cycle: total / (count * request.stride_window_cycles),
        evidence: if proven { "repeating-cycle" } else { "sample" },
    };
    let between = bins.iter().zip(bins.iter().skip(1).chain(std::iter::once(end)));
    let holds = target.valid
        && between.clone().all(|(a, b)| (b.dropped - a.dropped - request.expected_per_bin).abs() <= request.tolerance)
        && !watched.iter().enumerate().any(|(index, export)| {
            let delivered: Vec<_> = between.clone().map(|(a, b)| b.exports[index] - a.exports[index]).collect();
            shortfall_of_bins(export, &delivered, request.bin_ticks as f64, proven).is_some()
        });
    Verdict { holds, target }
}

enum Resolution {
    Merged,
    Judged { proven: bool, verdict: Verdict },
}

fn observe_phase(
    world: &mut World,
    request: &MergerRequest,
    offset: i64,
    tallies: &Tallies,
    watched: &[Watched],
    orbit_of: &mut Orbit,
) -> Result<Resolution, String> {
    let start_tick = world.tick;
    let mut own_crossing = Orbit::new();
    let mut counts = Vec::new();
    let resolution = loop {
        let boundary = counts.len();
        let tick = offset + request.bin_ticks * boundary as i64;
        let key = crossing(world, start_tick, tick, request.circuit_latency)?;
        if let Some(&earlier) = own_crossing.get(&key) {
            let verdict = verdict(request, watched, &counts[earlier..], &tallies.counts(world), true);
            break Resolution::Judged { proven: true, verdict };
        }
        if request.can_merge && orbit_of.contains_key(&key) {
            break Resolution::Merged;
        }
        if boundary == request.max_crossings {
            let verdict = verdict(request, watched, &counts[boundary - 1..], &tallies.counts(world), false);
            break Resolution::Judged { proven: false, verdict };
        }
        own_crossing.insert(key, boundary);
        counts.push(tallies.counts(world));
    };
    // Prefix crossings of a successful run also lead to the holding orbit.
    if request.can_merge && matches!(resolution, Resolution::Merged | Resolution::Judged { proven: true, verdict: Verdict { holds: true, .. } }) {
        orbit_of.extend(own_crossing.into_keys().map(|key| (key, offset as usize)));
    }
    Ok(resolution)
}

pub fn merge(
    snapshot: World,
    labels: &Labels,
    request: &MergerRequest,
    watched: &[Watched],
) -> Result<MergerOutcome, String> {
    let rotations = Rotations::new(&snapshot, labels, request)?;
    let tallies = Tallies::new(&snapshot, indices(labels, &request.output_ids)?,
        watched.iter().map(|export| export.fillers.clone()).collect());
    let mut outcome = MergerOutcome {
        holds: true, phases_checked: 0, proven: true, unresolved_phases: 0, merged_phases: 0,
        ticks: 0, simulated_ticks: snapshot.tick, failure: None,
    };
    let mut orbit_of = Orbit::new();
    for offset in 0..request.counter_ticks {
        let mut world = rotations.phase(&snapshot, offset);
        let resolution = observe_phase(&mut world, request, offset, &tallies, watched, &mut orbit_of)?;
        outcome.phases_checked += 1;
        outcome.ticks += world.tick - snapshot.tick;
        match resolution {
            Resolution::Merged => outcome.merged_phases += 1,
            Resolution::Judged { proven, verdict } => {
                if !proven {
                    outcome.proven = false;
                    outcome.unresolved_phases += 1;
                }
                if !verdict.holds {
                    outcome.holds = false;
                    outcome.failure = Some(Failure {
                        failed_start_offset: offset,
                        failed_output_items: verdict.target.output_items_per_window_cycle,
                        failed_target_production: verdict.target,
                        failed_output_basis: if proven || request.stride_window_cycles > 1.0 { "long-run mean" } else { "one period" },
                    });
                    break;
                }
            }
        }
    }
    outcome.simulated_ticks += outcome.ticks;
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> MergerRequest {
        MergerRequest {
            counter_ticks: 4, bin_ticks: 4, max_crossings: 1, circuit_latency: 2,
            output_ids: vec![], rotated_ids: vec![], can_merge: false,
            expected_per_bin: 16.0, tolerance: 1.0, stride_window_cycles: 1.0,
        }
    }

    fn counts(dropped: f64, exported: f64) -> Counts {
        Counts { dropped, exports: vec![exported] }
    }

    #[test]
    fn phase_production_checks_the_exact_total_and_each_bin() {
        let mut request = request();
        let bins = [counts(0.0, 0.0), counts(15.0, 0.0)];
        let repeat = verdict(&request, &[], &bins, &counts(32.0, 0.0), true);
        assert!(repeat.holds);
        assert_eq!(repeat.target.output_items_per_window_cycle, 16.0);
        let uneven = verdict(&request, &[], &bins, &counts(33.0, 0.0), true);
        assert!(!uneven.holds && uneven.target.valid);

        for stride in [1.0, 2.0] {
            request.stride_window_cycles = stride;
            request.expected_per_bin = 16.0 * stride;
            request.tolerance = stride;
            for proven in [true, false] {
                let output = request.expected_per_bin - 1.0;
                let short = verdict(&request, &[], &bins[0..1], &counts(output, 0.0), proven);
                assert!(!short.holds && !short.target.valid);
                assert_eq!(short.target.shortfall, 1.0);
                assert_eq!(short.target.output_items_per_window_cycle, output / stride);
                assert_eq!(short.target.evidence, if proven { "repeating-cycle" } else { "sample" });
            }
        }
    }

    #[test]
    fn phase_export_shortfall_uses_the_proven_total_and_the_sample_hand() {
        let request = request();
        let exports = [Watched {
            exported: crate::export::Exported {
                items_per_second: 60.0, hand: 3.0, belt_number: 1.0, item: "iron-plate".into(),
                fillers: vec![], filler_numbers: vec![],
            },
            label: "iron plate".into(),
            fillers: vec![],
        }];
        let start = [counts(0.0, 0.0)];
        let end = counts(16.0, 2.0);
        let repeat = verdict(&request, &exports, &start, &end, true);
        assert!(!repeat.holds && repeat.target.valid);
        assert!(verdict(&request, &exports, &start, &end, false).holds);
        assert!(!verdict(&request, &exports, &start, &counts(16.0, 0.0), false).holds);
    }

    #[test]
    fn phase_failure_stops_at_the_first_unresolved_sample() {
        let world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        let request = MergerRequest { counter_ticks: 2, bin_ticks: 2, ..request() };
        let answer = merge(world, &Labels::default(), &request, &[]).unwrap();
        assert!(!answer.holds && !answer.proven);
        assert_eq!((answer.phases_checked, answer.unresolved_phases, answer.merged_phases, answer.ticks), (1, 1, 0, 2));
        let failure = answer.failure.unwrap();
        assert_eq!(failure.failed_start_offset, 0);
        assert_eq!(failure.failed_output_basis, "one period");
        assert_eq!(failure.failed_target_production.evidence, "sample");
    }

    #[test]
    fn phase_rotation_keeps_an_own_clock_with_the_same_modulus() {
        let mut snapshot = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        let labels = Labels {
            inserters: vec![("inserter:1".into(), 1), ("inserter:2".into(), 2)],
            ..Default::default()
        };
        let clock = |dark_until| Control {
            kind: crate::world::control::clock_kind(640.0 / 3.0, &[(210.0, 640.0 / 3.0)], None, dark_until).unwrap(),
            is_game_clock: true, looks_ahead: true, decider_build_order: Some(2.0),
        };
        snapshot.inserters[0].control = clock(2);
        snapshot.inserters[1].control = clock(0);
        let request = MergerRequest { counter_ticks: 640, bin_ticks: 640,
            rotated_ids: vec!["inserter:1".into()], ..request() };
        let rotations = Rotations::new(&snapshot, &labels, &request).unwrap();
        let shifted = rotations.phase(&snapshot, 3);
        let main = &shifted.inserters[0].control;
        assert_eq!(main.decider_build_order, Some(2.0));
        assert!(!main.enabled_in(0, 0) && !main.enabled_in(1, 0));
        assert!(main.enabled_in(2, 0));
        assert!(!main.enabled_in(3, 0), "the unreachable modulus endpoint must not rotate to 3");
        let own = &shifted.inserters[1].control;
        let original = &snapshot.inserters[1].control;
        assert_eq!(own.decider_build_order, original.decider_build_order);
        for tick in 0..640 {
            assert_eq!(own.enabled_in(tick, 0), original.enabled_in(tick, 0), "own clock tick {tick}");
        }
    }
}
