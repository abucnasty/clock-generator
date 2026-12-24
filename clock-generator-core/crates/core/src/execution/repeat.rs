//! Period arithmetic and repeat boundaries for execution.

use crate::config::{self, Config};
use crate::{keys, planning};
use crate::world::{Control, ControlKind, World};
use crate::hash::FxHashMap;
use super::run::SIMULATION_BUDGET_TICKS;

type Res<T> = Result<T, String>;

/// The controls a run installed, in `useControls`' order: every inserter, then every drill
pub(super) fn installed(world: &World) -> impl Iterator<Item = &Control> {
    world.inserters.iter().map(|a| &a.control).chain(world.drills.iter().map(|d| &d.control))
}

/// `wholeTicksOf` (warm-up-repeat.ts 37-42): the whole ticks a window cycle repeats in, itself or the p of its p/q
pub(super) fn whole_ticks_of(window_cycle_ticks: f64, exact: Option<crate::fraction::Fraction>) -> Option<i64> {
    if window_cycle_ticks.fract() == 0.0 {
        return (window_cycle_ticks > 0.0).then_some(window_cycle_ticks as i64);
    }
    subtick_period(window_cycle_ticks, exact).map(|(p, _)| p)
}

pub(crate) fn subtick_period(w: f64, exact: Option<crate::fraction::Fraction>) -> Option<(i64, i64)> {
    match exact {
        Some(period) => config::exact_subtick_clock(period),
        None => config::subtick_clock_for_window_cycle(w),
    }
}

/// `warmUpRepeatOf` (warm-up-repeat.ts 53-95) over the run's controls: the bin and the ticks keyed from, where armed. A
/// clock's whole-tick repeat is its p (its `window_cycle_ticks`, scale 1 or q).
pub(super) fn warm_up_bin<'a>(controls: impl Iterator<Item = &'a Control>, whole_period: Option<i64>, warm_up_ticks: f64) -> Res<Option<(i64, i64)>> {
    fn gcd(a: i64, b: i64) -> i64 {
        if b == 0 { a } else { gcd(b, a % b) }
    }
    let Some(mut bin) = whole_period else { return Ok(None) };
    let mut keyed_from = 0;
    for control in controls {
        match &control.kind {
            ControlKind::Always | ControlKind::Never => {}
            ControlKind::FloatClock(_) => return Ok(None),
            ControlKind::Clock { window_cycle_ticks: w, dark_until, .. } => {
                // TypeScript merges in doubles: a product past i64 is past the warm-up too
                bin = match (bin / gcd(bin, *w)).checked_mul(*w) {
                    Some(b) => b,
                    None => return Ok(None),
                };
                if bin as f64 > warm_up_ticks {
                    return Ok(None);
                }
                // the latency the clock's start leaves dark (the reset that starts it sets `dark_until` to it)
                keyed_from = keyed_from.max(*dark_until);
            }
            ControlKind::Latch { .. } => return Err("a latch among a run's controls".into()),
            ControlKind::Planned(nodes) => {
                let (mut clocks, mut periods) = (Vec::new(), Vec::new());
                planning::repeats_of(nodes, 0, &mut clocks, &mut periods);
                for whole in clocks {
                    let Some(w) = whole else { return Ok(None) };
                    bin = match (bin / gcd(bin, w)).checked_mul(w) {
                        Some(b) => b,
                        None => return Ok(None),
                    };
                    if bin as f64 > warm_up_ticks {
                        return Ok(None);
                    }
                }
                for period in periods {
                    // a span of a fraction of a tick is worked out in floats: not armed ("inexact clock")
                    if period.fract() != 0.0 || period <= 0.0 {
                        return Ok(None);
                    }
                    let p = period as i64;
                    bin = match (bin / gcd(bin, p)).checked_mul(p) {
                        Some(b) => b,
                        None => return Ok(None),
                    };
                    if bin as f64 > warm_up_ticks {
                        return Ok(None);
                    }
                }
            }
        }
    }
    Ok(if bin as f64 > warm_up_ticks { None } else { Some((bin, keyed_from)) })
}

#[derive(Default)]
pub(super) struct WarmupBoundaries {
    seen: FxHashMap<keys::StateKey, i64>,
    pub(super) repeat: Option<i64>,
    pub(super) stop_at: Option<i64>,
}

impl WarmupBoundaries {
    pub(super) fn should_key(&self, ticks: i64, bin: Option<(i64, i64)>) -> bool {
        self.stop_at.is_none() && bin.is_some_and(|(period, first)| ticks >= first && ticks % period == 0)
    }

    pub(super) fn observe(&mut self, ticks: i64, full: i64, orbit_judging: bool, key: &mut keys::StateKey) {
        if let Some(earlier) = self.seen.get(key) {
            let repeat = ticks - earlier;
            self.repeat = Some(repeat);
            self.stop_at = Some(if orbit_judging { ticks } else { ticks + (full - ticks) % repeat });
        } else {
            self.seen.insert(std::mem::take(key), ticks);
        }
    }
}

const CUT_KEY_LIMIT: usize = 128;

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct CutReasons {
    pub not_keyed: u64,
    pub no_repeat: u64,
    pub inexact_repeat: u64,
    pub refused_quiet: u64,
    pub jumped: u64,
}

#[derive(Default, Debug, Clone, PartialEq)]
pub(super) struct CutWork {
    pub reasons: CutReasons,
    pub left_out: i64,
    pub proved: bool,
}

impl CutWork {
    pub fn add(&mut self, other: Self) {
        let CutReasons { not_keyed, no_repeat, inexact_repeat, refused_quiet, jumped } = other.reasons;
        let sums = &mut self.reasons;
        sums.not_keyed += not_keyed;
        sums.no_repeat += no_repeat;
        sums.inexact_repeat += inexact_repeat;
        sums.refused_quiet += refused_quiet;
        sums.jumped += jumped;
        self.left_out += other.left_out;
        self.proved |= other.proved;
    }
}

struct CutSample {
    elapsed: i64,
    dropped: f64,
    raw: Vec<u64>,
}

struct CutRepeat {
    first: i64,
    end: i64,
    output: f64,
}

/// The loss wait can omit a repeat inside the cut. Recovery keeps its original repeat test.
#[derive(Default)]
pub(super) struct CutBoundaries {
    seen: FxHashMap<keys::StateKey, CutSample>,
    repeat: Option<CutRepeat>,
    inexact: bool,
    last_quiet: Option<i64>,
}

impl CutBoundaries {
    pub fn stride(world: &World, bin: i64, proof_stride: Option<u64>, enabled: bool) -> Option<i64> {
        // Recovery keeps executing on the stepped timeline. A span budget depends on
        // elapsed world time and on its last absolute span, so leave that run intact.
        let stride = bin.checked_mul(i64::try_from(proof_stride?).ok()?)?;
        (enabled && stride > 0 && installed(world).all(|control| match &control.kind {
            ControlKind::Always | ControlKind::Never => true,
            ControlKind::Clock { window_cycle_ticks, .. } => stride % window_cycle_ticks == 0,
            ControlKind::Planned(_) | ControlKind::Latch { .. } | ControlKind::FloatClock(_) => false,
        })).then_some(stride)
    }

    pub fn should_key(&self, elapsed: i64, stride: Option<i64>) -> bool {
        self.repeat.is_none() && self.seen.len() < CUT_KEY_LIMIT && stride.is_some_and(|n| elapsed % n == 0)
    }

    pub fn observe(&mut self, world: &mut World, elapsed: i64, dropped: f64) -> Res<()> {
        let mut key = keys::StateKey::default();
        let mut raw = Vec::new();
        crate::world::repeat_key::cut_key_into(world, &mut key, &mut raw)?;
        match self.seen.entry(key) {
            std::collections::hash_map::Entry::Occupied(mut old) => {
                let first = old.get();
                if first.raw == raw {
                    self.repeat = Some(CutRepeat { first: first.elapsed, end: elapsed, output: dropped - first.dropped });
                    self.seen.clear();
                } else {
                    self.inexact = true;
                    old.insert(CutSample { elapsed, dropped, raw });
                }
            }
            std::collections::hash_map::Entry::Vacant(slot) => {
                slot.insert(CutSample { elapsed, dropped, raw });
            }
        }
        Ok(())
    }

    pub fn record_quiet(&mut self, elapsed: i64) {
        self.last_quiet = Some(elapsed);
    }

    fn refused_quiet(&self, quiet: i64) -> bool {
        self.repeat.as_ref().is_some_and(|repeat| self.last_quiet.is_some_and(|last| last >= repeat.first + quiet))
    }

    pub fn jump(&self, elapsed: i64, end: i64, quiet: i64, dropped: impl FnOnce() -> f64) -> Option<(i64, f64)> {
        let repeat = self.repeat.as_ref()?;
        let period = repeat.end - repeat.first;
        // Observe one quiet horizon past the matching boundary to cover stretches across it.
        // Leave the loop at the same phase as the end of the original wait.
        let left = end - elapsed;
        if elapsed < repeat.end + quiet || self.refused_quiet(quiet) || left <= 0 || left % period != 0 {
            return None;
        }
        let dropped = dropped();
        let output = (left / period) as f64 * repeat.output;
        // Integer hand totals can be credited exactly. The bound also covers the live total.
        (repeat.output >= 0.0 && repeat.output.fract() == 0.0 && dropped.fract() == 0.0
            && dropped + output < 2f64.powi(53)).then_some((left, output))
    }

    pub fn finish(self, work: &mut CutWork, stride: Option<i64>, quiet: i64, left_out: i64) {
        work.proved |= self.repeat.is_some();
        work.left_out += left_out;
        let reasons = &mut work.reasons;
        if stride.is_none() {
            reasons.not_keyed += 1;
        } else if left_out != 0 {
            reasons.jumped += 1;
        } else if self.refused_quiet(quiet) {
            reasons.refused_quiet += 1;
        } else if self.repeat.is_none() && self.inexact {
            reasons.inexact_repeat += 1;
        } else {
            reasons.no_repeat += 1;
        }
    }
}

/// Seek for at most 40 bins (at least four minutes where the budget permits),
/// with two bins reserved at the end of the horizon.
pub(super) fn orbit_seek_ticks(bin: i64, horizon: i64) -> i64 {
    (horizon - 2 * bin).min((40 * bin).max(14_400))
}

/// `ticksUntil` (warmup-step.ts 86-91): the whole ticks from a whole start tick to the first tick at or past `end`
pub(super) fn ticks_until(start: f64, end: f64) -> i64 {
    let mut ticks = 0f64.max((end - start).ceil());
    while ticks > 0.0 && start + ticks - 1.0 >= end {
        ticks -= 1.0;
    }
    while start + ticks < end {
        ticks += 1.0;
    }
    ticks as i64
}

/// `provenRepeatBin` (unclocked-run.ts 2773-2807): the bin in ticks and the window cycles in it, where every config
/// inserter is ALWAYS or CLOCKED with a stated window cycle; none where one is not. The bin is a whole-tick window cycle
/// (one a bin), or the p of a p/q-tick one (q a bin); none where the float has no small p/q. With clocks of other window
/// cycles, the bin is merged with them (`mergedClockTicks`, blueprint.ts 316-329: whole ticks only, the lcm at most
/// 2^31 - 1) and must stay under the simulation budget.
pub(crate) fn repeat_bin_on_period(config: &Config, window_cycle_ticks: f64, exact: Option<crate::fraction::Fraction>) -> Res<Option<(f64, f64)>> {
    let mut own_moduli: Vec<f64> = Vec::new();
    for control in overrides_of(config) {
        match control {
            Some(e) if e.mode == "ALWAYS" => {}
            Some(e) if e.mode == "CLOCKED" && e.window_cycle_ticks.is_some() => {
                let m = e.window_cycle_ticks.expect("stated");
                if m != window_cycle_ticks && !own_moduli.contains(&m) {
                    own_moduli.push(m);
                }
            }
            _ => return Ok(None),
        }
    }
    let base = if window_cycle_ticks.fract() == 0.0 {
        (window_cycle_ticks, 1.0)
    } else {
        match subtick_period(window_cycle_ticks, exact) {
            Some((p, q)) => (p as f64, q as f64),
            None => return Ok(None),
        }
    };
    if own_moduli.is_empty() {
        return Ok(Some(base));
    }
    // mergedClockTicks
    if base.0.fract() != 0.0 || own_moduli.iter().any(|&m| m.fract() != 0.0 || m < 1.0) {
        return Ok(None);
    }
    fn gcd(a: f64, b: f64) -> f64 {
        if b == 0.0 { a } else { gcd(b, a % b) }
    }
    let mut merged = base.0;
    for m in own_moduli {
        merged = merged / gcd(merged, m) * m;
        if merged > 2f64.powi(31) - 1.0 {
            return Ok(None);
        }
    }
    if merged >= SIMULATION_BUDGET_TICKS {
        return Ok(None);
    }
    Ok(Some((merged, (merged / base.0) * base.1)))
}

/// Each config inserter's override, then each drill's (`isClockedThroughout`, `provenRepeatBin`)
fn overrides_of(config: &Config) -> impl Iterator<Item = Option<&config::EnableControl>> {
    let inserters = config.inserters.iter().map(|c| c.overrides.as_ref().and_then(|o| o.enable_control.as_ref()));
    let drills = config.drills.iter().flat_map(|d| &d.configs).map(|d| d.overrides.as_ref().and_then(|o| o.enable_control.as_ref()));
    inserters.chain(drills)
}

/// `isPurelyClocked` (unclocked-run.ts 2762-2774): a whole-tick window cycle, and every inserter and drill ALWAYS or
/// CLOCKED on it
pub(super) fn purely_clocked(config: &Config, window_cycle_ticks: f64) -> bool {
    window_cycle_ticks.fract() == 0.0 && overrides_of(config).all(|c| match c {
        Some(e) => e.mode == "ALWAYS" || (e.mode == "CLOCKED" && e.window_cycle_ticks == Some(window_cycle_ticks)),
        None => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orbit_warmup_stops_at_the_repeat_boundary() {
        let mut boundaries = WarmupBoundaries::default();
        boundaries.observe(640, 2134, true, &mut keys::StateKey::with_probe(1));
        boundaries.observe(1280, 2134, true, &mut keys::StateKey::with_probe(1));
        assert_eq!(boundaries.stop_at, Some(1280));
    }

    #[test]
    fn floating_clock_cannot_arm_an_empty_or_installed_warmup() {
        use crate::fraction::Fraction;
        let small = Fraction::of(640.0, 3.0).unwrap();
        let large = Fraction::of(10499999999.0, 100000000.0).unwrap();
        let control = |p: Fraction| Control {
            kind: config::clock_kind(p.to_decimal(), &[(0.0, 1.0)], Some(p), 0).unwrap(),
            ..Control::always()
        };
        let clock = control(small);
        let small_bin = whole_ticks_of(small.to_decimal(), Some(small));
        assert_eq!(warm_up_bin([&clock].into_iter(), small_bin, 6400.0 / 3.0), Ok(Some((640, 0))));
        let float = control(large);
        let no_bin = whole_ticks_of(large.to_decimal(), Some(large));
        assert_eq!(warm_up_bin(std::iter::empty(), no_bin, 1050.0), Ok(None));
        assert_eq!(warm_up_bin([&float].into_iter(), no_bin, 1050.0), Ok(None));
        assert_eq!(warm_up_bin([&float].into_iter(), Some(105), 1050.0), Ok(None));
        let ControlKind::FloatClock(c) = float.kind else { panic!("the exact pair selected a subtick clock") };
        let nested = Control { kind: ControlKind::Planned(vec![crate::world::Node::FloatClock(c)]), ..Control::always() };
        assert_eq!(warm_up_bin([&nested].into_iter(), Some(105), 1050.0), Ok(None));
        assert_eq!(config::exact_subtick_clock(Fraction::of(1073741825.0, 2.0).unwrap()), None);
        assert_eq!(config::exact_subtick_clock(Fraction::of(1073741823.0, 2.0).unwrap()), Some((1073741823, 2)));
    }

    #[test]
    fn a_window_cycle_with_p_0_is_refused_not_divided_by() {
        // under 1e-6 ticks the p/q search of subtickClockForWindowCycle gives p = 0
        assert_eq!(whole_ticks_of(1e-7, None), Some(0));
        assert_eq!(whole_ticks_of(0.5, None), Some(1));
        assert!(config::clock_windows(1e-7, &[(0.0, 1e-7)]).is_err_and(|e| e.contains("p = 0")));
        assert!(config::clock_windows(0.5, &[(0.0, 0.25)]).is_ok());
    }

    /// After `enable-control.test.ts`, "answers a window with fractional bounds at its whole ticks": a planner clock's
    /// window between ticks on a whole-tick window cycle is the whole ticks inside it (`wholeBounds`), the exported
    /// decider's; a window with no whole tick inside is dropped
    #[test]
    fn a_clock_window_between_ticks_on_a_whole_tick_cycle_is_rounded_inward() {
        let (w, scale, starts, ends) = config::clock_windows(20.0, &[(3.5, 10.2), (14.2, 14.8)]).expect("answered");
        assert_eq!((w, scale, starts.clone(), ends.clone()), (20, 1, vec![4], vec![10]));
        let open = |t: i64| (4..=10).contains(&(t % 20));
        assert!((0..60).all(|t| crate::world::clock_ask(w, scale, &starts, &ends, t) == open(t)));
        assert!([11, 31, 51].iter().all(|&t| !crate::world::clock_ask(w, scale, &starts, &ends, t)));
    }

    #[test]
    fn the_warmup_bin_merges_installed_clock_and_planner_periods_and_respects_dark_start() {
        use crate::world::{ClockMemo, Node};
        let mut w = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        let clock = |period, dark_until| ControlKind::Clock {window_cycle_ticks: period, scale: 1,
            starts: vec![0], ends: vec![1], offset: 0, dark_until, memo: ClockMemo::default()};
        let plan = |node| ControlKind::Planned(vec![node]);
        let count = |span_ticks| Node::SpanBudget {items: 4.0, span_ticks, exact_span: None, slack: 0.0, span: None, allowed: 0.0, start: 0};
        let bin = |w: &World| warm_up_bin(installed(w), Some(60), 600.0).unwrap();
        w.inserters[0].control.kind = clock(60, 2);
        w.inserters[1].control.kind = ControlKind::Always;
        assert_eq!(bin(&w), Some((60,2)));
        w.inserters[0].control.kind = clock(60, 0);
        assert_eq!(bin(&w), Some((60,0)));
        w.inserters[1].control.kind = clock(90, 0);
        assert_eq!(bin(&w), Some((180,0)));
        w.inserters[1].control.kind = plan(Node::Fixed(true));
        assert_eq!(bin(&w), Some((60,0)));
        w.inserters[1].control.kind = ControlKind::Planned(vec![Node::Latched {latched:false, base:1, release:2},
            Node::Fixed(true), Node::Fixed(false)]);
        assert_eq!(bin(&w), Some((60,0)));
        w.inserters[0].control.kind = clock(90, 3);
        assert_eq!(bin(&w), Some((180,3)));
        w.inserters[0].control.kind = clock(60, 0);
        w.inserters[1].control.kind = plan(count(120.0));
        assert_eq!(bin(&w), Some((120,0)));
        w.inserters[1].control.kind = plan(count(640.0/3.0));
        assert_eq!(bin(&w), None);
        w.inserters[1].control.kind = plan(count(1001.0));
        assert_eq!(bin(&w), None);
        w.inserters[1].control.kind = clock(1001, 0);
        assert_eq!(bin(&w), None);
    }

    #[test]
    fn warmup_stops_on_the_same_phase_as_the_full_span() {
        fn run(asked: f64, period: i64, from: i64, key: fn(i64) -> u64) -> (i64, Option<i64>, Vec<i64>) {
            let full = ticks_until(0.0, asked);
            let mut boundaries = WarmupBoundaries::default();
            let mut keys = Vec::new();
            for tick in 0..full {
                if boundaries.should_key(tick, Some((period, from))) {
                    keys.push(tick);
                    boundaries.observe(tick, full, false, &mut keys::StateKey::with_probe(key(tick)));
                }
                if boundaries.stop_at == Some(tick) { return (tick, boundaries.repeat, keys); }
            }
            (full, boundaries.repeat, keys)
        }
        let settled = |t| u64::from(t != 0);
        assert_eq!(run(600.0, 60, 0, settled), (120, Some(60), vec![0,60,120]));
        assert_eq!(run(600.0, 60, 0, |t| if t == 0 {2} else {(t / 60 % 2) as u64}),
            (240, Some(120), vec![0,60,120,180]));
        assert_eq!(run(6400.0 / 3.0, 640, 0, settled), (1494, Some(640), vec![0,640,1280]));
        let alternating = |t| u64::from(t % 120 == 0);
        assert_eq!(run(600.0, 60, 0, alternating), (120, Some(120), vec![0,60,120]));
        assert_eq!(run(600.0, 60, 2, alternating), (240, Some(120), vec![60,120,180]));
        assert_eq!(run(600.0, 60, 0, |t| t as u64), (600, None, vec![0,60,120,180,240,300,360,420,480,540]));
    }
}

#[cfg(test)]
mod cut_key_tests {
    use super::*;

    fn world() -> World {
        crate::world::tests::belt_machine("iron-gear-wheel", 16)
    }

    #[test]
    fn a_rounded_machine_match_with_other_raw_bits_is_inexact() {
        let mut world = world();
        world.machines[0].seconds = 0.1;
        let mut first = keys::StateKey::default();
        keys::loss_key_into(&mut world, &mut first).unwrap();
        let mut proof = CutBoundaries::default();
        proof.observe(&mut world, 0, 0.0).unwrap();
        world.machines[0].seconds += 1e-14;
        let mut later = keys::StateKey::default();
        keys::loss_key_into(&mut world, &mut later).unwrap();
        assert_eq!(first, later);
        proof.observe(&mut world, 20, 0.0).unwrap();
        let mut work = CutWork::default();
        proof.finish(&mut work, Some(20), 10, 0);
        assert!(!work.proved);
        assert_eq!(work.reasons.inexact_repeat, 1);
    }

    #[test]
    fn the_cut_key_distinguishes_shared_lane_stacks_and_supply_banks() {
        let mut world = world();
        let lane = crate::shared_lane::SharedLane::empty_from_producer(32.0, 4.0, 4096.0);
        world.belts.shared_lanes.push(lane);
        let tick = world.tick;
        let mut proof = CutBoundaries::default();
        proof.observe(&mut world, 0, 0.0).unwrap();
        assert!(world.belts.shared_lanes[0].place_produced_stack(tick, 0.0, 4.0));
        proof.observe(&mut world, 20, 0.0).unwrap();
        world.belts.shared_lanes[0].supply_bank += 1.0;
        proof.observe(&mut world, 40, 0.0).unwrap();
        assert_eq!(proof.seen.len(), 3);
        assert!(!proof.inexact);
        assert!(proof.repeat.is_none());
        proof.observe(&mut world, 60, 0.0).unwrap();
        assert!(proof.repeat.is_some());
    }

    #[test]
    fn a_cut_that_fills_its_key_table_keeps_stepping() {
        let mut world = world();
        let mut proof = CutBoundaries::default();
        for at in 0..CUT_KEY_LIMIT {
            assert!(proof.should_key(at as i64, Some(1)));
            world.machines[0].pending_output = at as f64;
            proof.observe(&mut world, at as i64, 0.0).unwrap();
        }
        assert!(!proof.should_key(CUT_KEY_LIMIT as i64, Some(1)));
        let mut work = CutWork::default();
        proof.finish(&mut work, Some(1), 10, 0);
        assert_eq!(work.reasons.no_repeat, 1);
    }

    #[test]
    fn a_span_budget_keeps_a_keyed_cut_on_the_world_timeline() {
        let mut world = world();
        assert_eq!(CutBoundaries::stride(&world, 20, Some(1), true), Some(20));
        world.inserters[0].control.kind = ControlKind::Planned(vec![crate::world::Node::SpanBudget {
            items: 1.0, span_ticks: 20.0, exact_span: None, slack: 0.0, span: Some(0.0), allowed: 1.0, start: 0,
        }]);
        assert_eq!(CutBoundaries::stride(&world, 20, Some(1), true), None);
    }
}
