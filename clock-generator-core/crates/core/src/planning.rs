//! The planner's controls of a planning run (`withEnableControls`, plan/unclocked-run.ts 1179-1277, and
//! `EnableControlFactory.createForEntityId`, crafting/sequence/interceptors/inserter-enable-control-factory.ts) as data:
//! a tree of `world::Node` an inserter. Ported are the branches the planning runs of
//! the samples reach; every other branch is refused by its name. The modes are simulation-mode.ts's.
#![forbid(unsafe_code)]

use crate::config::{self, Labels};
use crate::fraction::Fraction;
use crate::numbers::js_min;
use crate::plan::{per_craft, Plan, PlanBuild, PlanDrill, PlanInserter, PlanMachine, Transfer};
use crate::world::{Control, ControlKind, InvKind, Node, Target, World};

type Res<T> = Result<T, String>;

fn parse(x: f64) -> Res<Fraction> {
    Fraction::parse(x)
}

/// SimulationMode
#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode {
    LowInsertionLimits,
    PreventDesyncs,
    Normal,
}

/// An inclusive range of ticks (OpenRange)
type Range = (f64, f64);

/// `OpenRange.fromStartAndDuration`
fn from_start_and_duration(start: f64, duration: f64) -> Range {
    (start, start + duration - 1.0)
}

/// `computeSimulationMode` of an inserter that takes from a machine is NORMAL (`trimEndsToAvoidBackSwingWakeLists`)
pub(crate) fn output_mode_is_normal(world: &World, labels: &Labels, b: &PlanBuild, plan: &Plan, a: &PlanInserter) -> Res<bool> {
    let f = Factory { world, labels, b, plan, cycle: plan.total_duration_ticks.to_decimal(), fractional: false, fill_late: false };
    let (mi, m) = f.machine(&a.source).ok_or(format!("{}: its source {} is not a machine of the build", a.key, a.source))?;
    Ok(f.output_mode(a, mi, m)? == Mode::Normal)
}

/// `OpenRange.reduceRanges`: sorted by start (stable), merged where one ends a tick or less before the next starts
pub(crate) fn reduce_ranges(ranges: &[Range]) -> Vec<Range> {
    let mut sorted = ranges.to_vec();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut out: Vec<Range> = Vec::new();
    for r in sorted {
        match out.last_mut() {
            Some(last) if last.1 + 1.0 >= r.0 => last.1 = last.1.max(r.1),
            _ => out.push(r),
        }
    }
    out
}

/// `inserter.animation.total`: pickup, drop and two rotations
fn animation_total(a: &PlanInserter) -> Res<f64> {
    Ok(a.pickup_ticks + a.drop_ticks.clone()? + 2.0 * a.swing_ticks)
}

struct Factory<'a> {
    world: &'a World,
    labels: &'a Labels,
    b: &'a PlanBuild,
    plan: &'a Plan,
    /// `total_duration.ticks`
    cycle: f64,
    fractional: bool,
    /// `RunOptions.fill_late_output_hands`
    fill_late: bool,
}

impl<'a> Factory<'a> {
    fn inserter(&self, key: &str) -> Res<&'a PlanInserter> {
        self.b.inserters.iter().find(|a| a.key == key).ok_or(format!("{key}: not in the plan's build"))
    }

    fn machine(&self, key: &str) -> Option<(usize, &'a PlanMachine)> {
        let m = self.b.machines.iter().find(|m| m.key == key)?;
        Some((self.labels.machines.iter().position(|l| l == key)?, m))
    }

    /// `transferCountOf`
    fn transfer(&self, a: &PlanInserter) -> Res<&'a Transfer> {
        self.plan
            .transfers
            .iter()
            .find(|t| t.entity == a.key)
            .ok_or(format!("Inserter {} ({} to {}) is missing from the transfer plan, so no enable windows can be made for it.", a.key, a.source, a.sink))
    }

    /// `simulationModeForOutput`
    fn output_mode(&self, a: &PlanInserter, mi: usize, m: &PlanMachine) -> Res<Mode> {
        if a.source != m.key {
            // computeSimulationMode (simulation-mode.ts 96-102): an output inserter out of the container the machine's
            // inserters put its product into holds the stock there, so it is in the normal mode
            if self.labels.containers.iter().any(|(c, _)| *c == a.source) {
                return Ok(Mode::Normal);
            }
            return Err(format!("Inserter {} is not connected to machine {}", a.key, m.key));
        }
        let wm = &self.world.machines[mi];
        let hand = a.hand_for(m.main());
        let expected = self.transfer(a)?.total.mul(&parse(hand)?)?.to_decimal();
        let held = js_min(wm.output_stack_size, wm.ingredients_blocked_at);
        if expected > held {
            return Ok(Mode::PreventDesyncs);
        }
        if m.limits.iter().any(|&l| l < hand) {
            return Ok(Mode::LowInsertionLimits);
        }
        if wm.ingredients_blocked_at < wm.output_stack_size {
            return Ok(Mode::PreventDesyncs);
        }
        Ok(Mode::Normal)
    }

    /// `simulationModeForInput` over `getInsertableInputs`: the ingredients, and a burner's fuel where it is no ingredient
    /// (its fuel slot's automated insertion limit)
    fn input_mode(&self, a: &PlanInserter, m: &PlanMachine) -> Mode {
        let low = m.ingredients.iter().zip(&m.limits).any(|((item, _), &limit)| a.items.contains(item) && limit < a.hand_for(item));
        let fuel_low = only_fuel(m).is_some_and(|fuel| a.items.contains(&fuel.item) && fuel.slot_limit < a.hand_for(&fuel.item));
        if low || fuel_low { Mode::LowInsertionLimits } else { Mode::Normal }
    }

    /// `ticksToProduceStack`
    fn ticks_to_produce_stack(&self, m: &PlanMachine, stack: f64) -> Res<f64> {
        let amount = per_craft(&m.outputs[0], m.productivity)?.to_decimal();
        let ticks_per_craft = parse(m.energy_required)?.div(&parse(m.crafting_speed)?)?.mul(&parse(60.0)?)?.to_decimal();
        Ok(((stack / amount).ceil() * ticks_per_craft).ceil())
    }

    /// `isSlowMachine`
    fn is_slow_machine(&self, m: &PlanMachine, a: &PlanInserter, total_transfer_count: f64) -> Res<bool> {
        let stack = a.hand_for(m.main());
        let ticks_to_stack = self.ticks_to_produce_stack(m, stack)?;
        let amount = per_craft(&m.outputs[0], m.productivity)?.to_decimal();
        let ticks_per_craft = parse(m.energy_required)?.div(&parse(m.crafting_speed)?)?.mul(&parse(60.0)?)?.to_decimal();
        let made_per_cycle = (amount / ticks_per_craft) * self.cycle;
        if made_per_cycle >= stack && ticks_to_stack <= self.cycle * 1.2 {
            return Ok(false);
        }
        if made_per_cycle < stack {
            return Ok(false);
        }
        if total_transfer_count <= 1.0 {
            return Ok(ticks_to_stack > self.cycle);
        }
        Ok(made_per_cycle < stack * total_transfer_count)
    }

    /// `computeEnableRangeFromMachine`
    fn range_from_machine(&self, a: &PlanInserter, mi: usize, m: &PlanMachine) -> Res<Range> {
        let n = self.transfer(a)?.total.to_decimal().ceil();
        let total = animation_total(a)?;
        Ok(match self.output_mode(a, mi, m)? {
            Mode::LowInsertionLimits => from_start_and_duration(0.0, total * n + 4.0),
            Mode::PreventDesyncs => {
                if self.is_slow_machine(m, a, n)? {
                    let ticks_to_stack = self.ticks_to_produce_stack(m, a.hand_for(m.main()))?;
                    let pickup_start = 0f64.max(ticks_to_stack + 1.0) % self.cycle;
                    let per_swing = total.max(ticks_to_stack);
                    from_start_and_duration(pickup_start, js_min(per_swing * n + 4.0, self.cycle))
                } else {
                    from_start_and_duration(0.0, total * n + 4.0)
                }
            }
            Mode::Normal => from_start_and_duration(0.0, total * n - a.swing_ticks - a.drop_ticks.clone()?),
        })
    }

    /// `clockedForCycle`: a planner clock on the extended window cycle, with `exact_subtick_positions` (the factory's
    /// default): whole bounds on a whole-tick one, a p/q clock of whole subticks (`SubtickPositions`) on any other
    fn clock(&self, ranges: &[Range]) -> Res<Node> {
        let w = match (self.fractional, self.plan.cycle_multiplier) {
            (true, Some(k)) => self.plan.ticks_of_cycles(k)?.to_decimal(),
            _ => self.cycle,
        };
        self.clock_on(w, ranges)
    }

    /// `EnableControl.clocked` with the factory's `exact_subtick_positions` on a window cycle of `w` ticks
    fn clock_on(&self, w: f64, ranges: &[Range]) -> Res<Node> {
        // under a rate pair the clock's duration carries the ratio, and `subtickClockForWindowCycle` takes it in place of
        // the float search (subtick-window-cycle.ts 20-24): not ported for a window cycle that is not whole
        if self.plan.exact.is_some() && w.fract() != 0.0 {
            return Err(format!("a planner clock of {w} ticks from a rate pair (its p/q from the ratio, not ported)"));
        }
        let (window_cycle_ticks, scale, starts, ends) = config::clock_windows(w, ranges).map_err(|e| format!("a planner clock: {e}"))?;
        Ok(Node::Clock { window_cycle_ticks, scale, starts, ends, offset: 0 })
    }

    /// `rangesAfterOutputInserters`: the merged windows of the machine's output inserters, each mapped, merged and sorted
    fn ranges_after_output_inserters(&self, mi: usize, m: &PlanMachine, after: impl Fn(Range) -> Range) -> Res<Vec<Range>> {
        let mut ranges = Vec::new();
        for (id, _) in &self.labels.inserters {
            let o = self.inserter(id)?;
            if o.source != m.key {
                continue;
            }
            if !self.plan.transfers.iter().any(|t| t.entity == o.key) {
                return Err(format!("{}: an inserter that takes only a by-product away", o.key));
            }
            ranges.push(self.range_from_machine(o, mi, m)?);
        }
        let mapped: Vec<Range> = reduce_ranges(&ranges).into_iter().map(after).collect();
        Ok(reduce_ranges(&mapped))
    }

    /// `computeEnableRangesToMachineNonFractional`: after each output window of the machine, the input's swings, moved
    /// back to end at the window cycle's end where they would pass it
    fn ranges_to_machine(&self, a: &PlanInserter, mi: usize, m: &PlanMachine) -> Res<Vec<Range>> {
        let duration = animation_total(a)? * self.transfer(a)?.total.to_decimal().ceil();
        let cycle = self.cycle;
        self.ranges_after_output_inserters(mi, m, |r| {
            let (mut start, mut end) = (r.1, r.1 + duration);
            if end > cycle {
                start = cycle - duration;
                end = cycle;
            }
            (start, end)
        })
    }
}

/// A burner's fuel where it is no ingredient of its recipe: the input `getInsertableInput` gives for that item (machine.ts
/// 66-72), which `quantityPutInOf` reads in the fuel slot
fn only_fuel(m: &PlanMachine) -> Option<&crate::plan::PlanFuel> {
    m.fuel.as_ref().filter(|fuel| !m.takes(&fuel.item))
}

/// The refusal where a planner control would take the fuel input of a burner (`getInsertableInput` of the fuel): no run
/// reaches one
fn fuel_input_refused(a: &PlanInserter, m: &PlanMachine, how: &str) -> String {
    format!("{}: {how} of the fuel of {}, a burner (its fuel slot as the input, not ported)", a.key, m.key)
}

/// `ConsumptionRate.fromCraftingSpeed(...).rate_per_tick`: Fraction(amount) x speed / energy / 60, a double
fn consumption_per_tick(m: &PlanMachine, amount: f64) -> Res<f64> {
    Ok(parse(amount)?.mul(&parse(m.crafting_speed)?)?.div(&parse(m.energy_required)?)?.div(&parse(60.0)?)?.to_decimal())
}

/// `machine.insertion_duration.tick_duration.toDecimal()` (insertion-duration.ts): `fraction(overload) /
/// production_rate.amount_per_tick`, the production rate `fromCraftingRate` of the crafting rate's amount a second (a
/// double: `CraftingRate.fromCraftingSpeed` of the main product's expected amount) with the machine's productivity
fn insertion_duration(m: &PlanMachine) -> Res<f64> {
    let main = &m.outputs[0];
    if main.ignored != 0.0 {
        return Err(format!("{}: insertion_duration of a main product whose amount productivity ignores in part (ProductionRate.perTick, not ported)", m.key));
    }
    // OverloadMultiplier.fromCraftingSpeed (as config.rs `machine_of`)
    let overload = ((1.166 / (m.energy_required / m.crafting_speed)).ceil() + 1.0).clamp(2.0, 100.0);
    let ticks_per_craft = parse(m.energy_required)?.div(&parse(m.crafting_speed)?)?.mul(&parse(60.0)?)?;
    let crafts_per_tick = parse(1.0)?.div(&ticks_per_craft)?;
    let amount_per_second = parse(main.expected)?.mul(&crafts_per_tick)?.mul(&parse(60.0)?)?.to_decimal();
    let bonus = parse(1.0)?.add(&parse(m.productivity)?.div(&parse(100.0)?)?)?;
    let per_tick = parse(amount_per_second)?.mul(&bonus)?.div(&parse(60.0)?)?;
    Ok(parse(overload)?.div(&per_tick)?.to_decimal())
}

/// `shouldUseClockedControlForInputs`: every item's count the same double, and its swings take longer than the machine's
/// insertion duration
fn should_use_clocked_control_for_inputs(a: &PlanInserter, t: &Transfer, m: &PlanMachine) -> Res<bool> {
    let insertion = insertion_duration(m)?;
    let total = animation_total(a)? * t.total.to_decimal().ceil();
    let counts: Vec<f64> = t.items.iter().map(|(_, x)| x.to_decimal()).collect();
    if counts.is_empty() || counts.iter().any(|&c| c != counts[0]) {
        return Ok(false);
    }
    Ok(total > insertion)
}

/// `transferCountToMachine` (the factory 664-693) on a whole-swing window cycle: the input's window into a terminal
/// machine, by its input mode. The normal mode: after the output windows; the low one: the same where
/// `shouldUseClockedControlForInputs`, else `enabledAfterOutputInserter` (each output window's end less 2 to the window
/// cycle's end; none: always)
fn to_machine_window(f: &Factory, a: &PlanInserter, mi: usize, m: &PlanMachine, tree: &mut Tree) -> Res<usize> {
    let t = f.transfer(a)?;
    let clocked = match f.input_mode(a, m) {
        Mode::Normal => true,
        _ => should_use_clocked_control_for_inputs(a, t, m)?,
    };
    if clocked {
        let ranges = f.ranges_to_machine(a, mi, m)?;
        return Ok(tree.push(f.clock(&ranges)?));
    }
    let cycle = f.cycle;
    let ranges = f.ranges_after_output_inserters(mi, m, |r| (r.1 - 2.0, cycle))?;
    if ranges.is_empty() {
        return Ok(tree.push(Node::Fixed(true)));
    }
    Ok(tree.push(f.clock(&ranges)?))
}

/// `fromBeltToMachine` (the factory 295-373): always in the low mode; else, for each item of the belt's lanes (in lane
/// order, each once) the inserter carries, a refill, any of them (the short-circuit of `some`); the refills of one
/// inserter share its count of dropped hands (`HandsDropped`)
fn from_belt_to_machine(f: &Factory, a: &PlanInserter, t: &Transfer, mi: usize, m: &PlanMachine, tree: &mut Tree) -> Res<usize> {
    if f.input_mode(a, m) == Mode::LowInsertionLimits {
        return Ok(tree.push(Node::Fixed(true)));
    }
    let (_, lanes) = f.b.belt_lanes.iter().find(|(belt, _)| *belt == a.source).ok_or(format!("{}: its belt {} is not in the build", a.key, a.source))?;
    let mut items: Vec<&str> = Vec::new();
    for (item, _) in lanes {
        if !item.is_empty() && !items.contains(&item.as_str()) && a.items.iter().any(|i| i == item) {
            items.push(item);
        }
    }
    // pickup_to_drop: pickup + rotation + drop
    let to_drop = a.pickup_ticks + a.swing_ticks + a.drop_ticks.clone()?;
    let counter = tree.push(Node::HandsDropped { held: None, counts: Vec::new() });
    let mut refills = Vec::new();
    for name in items {
        let Some(k) = m.ingredients.iter().position(|(i, _)| i == name) else {
            if only_fuel(m).is_some_and(|fuel| fuel.item == name) {
                return Err(fuel_input_refused(a, m, "a belt refill"));
            }
            return Err(format!("{}: a belt-fed item {name} that is no ingredient of {} (getInsertableInputOrThrow)", a.key, m.key));
        };
        let item = f.world.items.iter().position(|i| i == name).ok_or(format!("{name}: not an item of the World"))?;
        let min = m.ingredients[k].1;
        let rate = consumption_per_tick(m, min)?;
        let planned = t.items.iter().find(|(i, _)| i == name).map_or(f64::INFINITY, |(_, x)| x.numerator());
        let kind = if f.world.machines[mi].self_ingredients.contains(&item) { InvKind::SelfIngredients } else { InvKind::Inventory };
        refills.push(tree.push(Node::BeltRefill {
            counter,
            machine: mi,
            kind,
            item,
            limit: m.limits[k],
            minus: (rate * to_drop).ceil(),
            below: min * 2.0,
            planned,
            refilling: false,
            before: 0.0,
        }));
    }
    Ok(tree.all_or_any(false, refills))
}

/// `computeInputInserterEnableRanges` (the factory 984-1032): on a split window cycle, in each sub-cycle with swings of
/// the inserter's own distribution, a window that lets its swings start so the last ends at the sub-cycle's end
fn input_inserter_ranges(f: &Factory, a: &PlanInserter) -> Res<Vec<Range>> {
    let per_swing = animation_total(a)? + 1.0;
    let c = f.cycle;
    let distribution = f.plan.swing_distribution.iter().find(|(e, _)| *e == a.key).map(|(_, d)| d);
    let mut ranges = Vec::new();
    let mut sub = 0.0;
    while sub < f.plan.cycle_multiplier.unwrap_or(1.0) {
        let swings = distribution.and_then(|d| d.get(sub as usize)).copied().unwrap_or(0.0);
        if swings != 0.0 {
            let offset = sub * c;
            let window = (swings - 1.0) * per_swing;
            let end = offset + c;
            let last_start = end - per_swing;
            let start = offset.max(last_start - window);
            ranges.push((start, start + window));
        }
        sub += 1.0;
    }
    if ranges.is_empty() {
        ranges.push((0.0, c));
    }
    Ok(ranges)
}

/// `fromMachinetoMachine` (the factory 530-603): the sink latched on from at most twice a craft's amount of the source's
/// main product until its insertion limit (`latchedUntilLessThanMinimum`), with the source's next craft ready for a hand
/// (`sourceIsGreaterThan`) unless the source blocks below a hand; on a split window cycle both under the input's
/// sub-cycle windows; in the sink's low mode always where the sink blocks below a hand
fn from_machine_to_machine(f: &Factory, a: &PlanInserter, (si, sm): (usize, &PlanMachine), (mi, m): (usize, &PlanMachine), tree: &mut Tree) -> Res<usize> {
    let name = sm.main();
    let item = f.world.machines[si].output_item;
    let hand = a.hand_for(name);
    let Some(k) = m.ingredients.iter().position(|(i, _)| i == name) else {
        if only_fuel(m).is_some_and(|fuel| fuel.item == name) {
            return Err(fuel_input_refused(a, m, "a machine-to-machine latch"));
        }
        return Err(format!("{}: a machine-to-machine input of {name}, no ingredient of {} (getInsertableInputOrThrow)", a.key, m.key));
    };
    let kind = if f.world.machines[mi].self_ingredients.contains(&item) { InvKind::SelfIngredients } else { InvKind::Inventory };
    let (min, limit) = (m.ingredients[k].1, m.limits[k]);
    let latch = |tree: &mut Tree| {
        let base = tree.push(Node::PutInAtMost { machine: mi, kind, item, at_most: min * 2.0 });
        let release = tree.push(Node::PutInAtLeast { machine: mi, kind, item, at_least: limit });
        tree.push(Node::Latched { latched: false, base, release })
    };
    let ready = |tree: &mut Tree| -> Res<usize> { Ok(tree.push(Node::OutputReady { machine: si, item, per_craft: per_craft(&sm.outputs[0], sm.productivity)?, hand, kept: Default::default() })) };
    if f.fractional {
        let clock = tree.push(f.clock(&input_inserter_ranges(f, a)?)?);
        let r = ready(tree)?;
        let l = latch(tree);
        return Ok(tree.all_or_any(true, vec![clock, r, l]));
    }
    if f.input_mode(a, m) == Mode::LowInsertionLimits {
        if f.world.machines[mi].ingredients_blocked_at < hand {
            return Ok(tree.push(Node::Fixed(true)));
        }
        return Ok(latch(tree));
    }
    if f.world.machines[si].ingredients_blocked_at < hand {
        return Ok(latch(tree));
    }
    let r = ready(tree)?;
    let l = latch(tree);
    Ok(tree.all_or_any(true, vec![r, l]))
}

/// A tree under construction: nodes pushed as they are made, the root put first at the end
struct Tree(Vec<Node>);

impl Tree {
    fn push(&mut self, node: Node) -> usize {
        self.0.push(node);
        self.0.len() - 1
    }

    /// `EnableControl.all` / `.any`: none is always, one is itself
    fn all_or_any(&mut self, all: bool, children: Vec<usize>) -> usize {
        match children.len() {
            0 => self.push(Node::Fixed(true)),
            1 => children[0],
            _ => self.push(if all { Node::All(children) } else { Node::Any(children) }),
        }
    }

    /// The control of the tree rooted at `root`: the root moved to index 0 (children indices remapped); a lone clock is a
    /// `ControlKind::Clock` that looks ahead (it has `isEnabledIn`), not a game clock
    fn control(self, root: usize) -> Control {
        let mut nodes = self.0;
        if let Node::Clock { window_cycle_ticks, scale, starts, ends, offset } = &nodes[root] {
            return Control {
                is_game_clock: false,
                looks_ahead: true,
                decider_build_order: None,
                kind: ControlKind::Clock { window_cycle_ticks: *window_cycle_ticks, scale: *scale, starts: starts.clone(), ends: ends.clone(), offset: *offset, dark_until: 0, memo: Default::default() },
            };
        }
        if let Node::Fixed(on) = nodes[root] {
            return if on { Control::always() } else { Control::never() };
        }
        nodes.swap(0, root);
        let fix = |k: usize| if k == 0 { root } else if k == root { 0 } else { k };
        for node in &mut nodes {
            match node {
                Node::Latched { base, release, .. } => {
                    *base = fix(*base);
                    *release = fix(*release);
                }
                Node::All(c) | Node::Any(c) => c.iter_mut().for_each(|k| *k = fix(*k)),
                Node::BeltRefill { counter, .. } => *counter = fix(*counter),
                _ => {}
            }
        }
        Control { is_game_clock: false, looks_ahead: false, decider_build_order: None, kind: ControlKind::Planned(nodes) }
    }
}

/// What `withEnableControls` puts a planning run on: every inserter's control in the context's order, every drill's in
/// the World's (the registry's), and the output inserters whose hand their machine fills after their window
/// (`late_output_hands`), in the order their controls were made
pub struct PlannerControls {
    pub inserters: Vec<Control>,
    pub drills: Vec<Control>,
    pub late_output_hands: Vec<String>,
}

/// The planner's control of every inserter and drill of the prepared planned build (`withEnableControls` with no
/// inserter override), each span budget counting the run's ticks from `relative_start`. `drill_always[d]`: drill `d`'s
/// config sets it ALWAYS (the configurable factory's; a drill with any other override but AUTO is refused before the
/// run). `unplanned`: the run's unplanned inserter clocks (`unplannedInserterClocks` over the run's own config: which
/// inserters its config sets ALWAYS is no part of the prepared world's key). `configured[k]`: inserter `k`'s control
/// from the configurable factory, where its config's override is not AUTO; the planner's factory is then never asked
/// for it (unclocked-run.ts 1292-1300), so it adds nothing to `late_output_hands`.
#[allow(clippy::too_many_arguments)]
pub fn controls_of(
    world: &World,
    labels: &Labels,
    b: &PlanBuild,
    plan: &Plan,
    unplanned: &[crate::plan::InserterClock],
    relative_start: i64,
    drill_always: &[bool],
    fill_late: bool,
    configured: &[Option<Control>],
) -> Res<PlannerControls> {
    let fractional = plan.cycle_multiplier.is_some();
    let f = Factory { world, labels, b, plan, cycle: plan.total_duration_ticks.to_decimal(), fractional, fill_late };
    // `alwaysEnabledInserters`: the inserters between the machines of a loop of machines
    let free = crate::history::always_enabled(b);
    let mut inserters = Vec::new();
    let mut late = Vec::new();
    for (k, (id, _)) in labels.inserters.iter().enumerate() {
        if let Some(Some(control)) = configured.get(k) {
            inserters.push(control.clone());
            continue;
        }
        let a = f.inserter(id)?;
        // a target that counts an item destroyed (the factory 176-182, before every other branch the core runs: no exhaust
        // plan is made): every inserter of the plan into a machine that destroys it, or out of where such a machine places
        // its results, moves its planned hands and no more (`plannedHandsAndNoMore`)
        if let Some(budget) = planned_hands_and_no_more(&f, a, relative_start)? {
            let mut tree = Tree(Vec::new());
            let root = tree.push(budget);
            inserters.push(tree.control(root));
            continue;
        }
        // an inserter with a clock of its own (`unplannedInserterClocked`), after the output inserters' branch
        if let Some(c) = unplanned.iter().find(|c| c.inserter == *id).filter(|_| !plan.all_output_inserters.contains(id)) {
            inserters.push(unplanned_clock(c)?);
            continue;
        }
        // a fuel-only inserter with no clock is always in TypeScript (`unplannedInserterClocked`); no request reaches it (a
        // fuel-only inserter its config sets ALWAYS takes the configured control above; any other has a clock or the run
        // threw making it), so it is refused by name
        if crate::plan::fuel_only(b, a) && !plan.all_output_inserters.contains(id) {
            return Err(format!("{id}: a fuel-only inserter with no clock of its own on the planner's control (always in TypeScript; no run reaches it)"));
        }
        let mut tree = Tree(Vec::new());
        let root = control_of(&f, a, &mut tree, relative_start, &mut late, &free)?;
        inserters.push(tree.control(root));
    }
    let mut drills = Vec::new();
    for (d, pd) in b.drills.iter().enumerate() {
        if drill_always.get(d).copied().unwrap_or(false) {
            drills.push(Control::always());
            continue;
        }
        let mut tree = Tree(Vec::new());
        let root = drill_control_of(&f, d, pd, &mut tree)?;
        drills.push(tree.control(root));
    }
    Ok(PlannerControls { inserters, drills, late_output_hands: late })
}

/// Under a target that counts an item destroyed, the control of an inserter the plan holds whose sink is a machine of the
/// target, or whose source is where such a machine places its results: `plannedHandsAndNoMore` (the factory 717-724), its
/// planned hands n/d a span of d cycles and no slack; None for any other inserter or target
fn planned_hands_and_no_more(f: &Factory, a: &PlanInserter, relative_start: i64) -> Res<Option<Node>> {
    if !f.plan.counts_destroyed() {
        return Ok(None);
    }
    let Some(t) = f.plan.transfers.iter().find(|t| t.entity == a.key) else { return Ok(None) };
    let into_target = f.plan.output_machines.contains(&a.sink);
    let from_results = f.plan.output_machines.iter().any(|key| f.b.machines.iter().any(|m| m.key == *key && m.target.as_ref() == Some(&a.source)));
    if !into_target && !from_results {
        return Ok(None);
    }
    let span_ticks = f.plan.ticks_of_cycles(t.total.denominator())?.to_decimal();
    Ok(Some(Node::SpanBudget { items: t.total.numerator() * t.stack, span_ticks, slack: 0.0, span: None, allowed: 0.0, start: relative_start }))
}

/// `unplannedInserterClocked` (inserter-enable-control-factory.ts 1298-1314): a clock of the game of window cycle
/// `modulus` open in its window. A whole modulus (every by-product clock's: a divisor of a whole window cycle) is given the
/// game's ticks (`runThroughTicks`): it counts the World's tick and runs through the steps of the run
pub(crate) fn unplanned_clock(c: &crate::plan::InserterClock) -> Res<Control> {
    if c.modulus.fract() != 0.0 {
        return Err(format!("{}: an unplanned clock on a window cycle of {} ticks, not whole", c.inserter, c.modulus));
    }
    let (window_cycle_ticks, scale, starts, ends) = crate::config::clock_windows(c.modulus, &[(c.start, c.end)]).map_err(|e| format!("{}: {e}", c.inserter))?;
    Ok(Control { is_game_clock: true, looks_ahead: true, decider_build_order: None, kind: ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset: 0, dark_until: 0, memo: Default::default() } })
}

/// `createForEntityId` of a drill: into a chest always; into a machine `forDrill` (the factory 605-643), a latch on what
/// the machine holds of the item, set where it runs low or at the clock's tick 1 of each window cycle, released at the
/// placement port's stop
fn drill_control_of(f: &Factory, d: usize, pd: &PlanDrill, tree: &mut Tree) -> Res<usize> {
    let wd = f.world.drills.get(d).ok_or(format!("{}: not a drill of the World", pd.key))?;
    let Target::Machine { machine, inputs } = &wd.target else { return Ok(tree.push(Node::Fixed(true))) };
    let machine = *machine;
    let key = f.labels.machines.get(machine).ok_or(format!("{}: its machine is not in the build", pd.key))?;
    let (_, m) = f.machine(key).ok_or(format!("{key}: not a machine of the plan's build"))?;
    // getInsertableInputOrThrow: an ingredient of its recipe (a fuel-only item, which `quantityPutInOf` reads in the fuel
    // slot, is refused)
    let Some(k) = m.ingredients.iter().position(|(i, _)| *i == pd.item) else {
        return Err(format!("{}: a planner control of a drill whose item {} is no ingredient of {key}", pd.key, pd.item));
    };
    let item = wd.item;
    let min = m.ingredients[k].1;
    // ConsumptionRate.fromCraftingSpeed: Fraction(amount) x speed / energy, a second to a tick
    let rate = parse(min)?.mul(&parse(m.crafting_speed)?)?.div(&parse(m.energy_required)?)?.div(&parse(60.0)?)?.to_decimal();
    let time_to_transfer_minimum = (min / pd.out_per_tick).ceil();
    let Some((_, stop)) = inputs.first().copied().flatten() else {
        return Err(format!("{}: a drill into {key} with no placement input of its item (miningDrillMaxInsertion)", pd.key));
    };
    // quantityPutInOf: the ingredient where the machine keeps it
    let kind = if f.world.machines[machine].self_ingredients.contains(&item) { InvKind::SelfIngredients } else { InvKind::Inventory };
    let clock = tree.push(f.clock(&[(1.0, 1.0)])?);
    let low = tree.push(Node::PutInBelow { machine, kind, item, minus: (rate * time_to_transfer_minimum).ceil(), below: min * 4.0 });
    let base = tree.all_or_any(false, vec![clock, low]);
    let release = tree.push(Node::PutInAtLeast { machine, kind, item, at_least: stop });
    Ok(tree.push(Node::Latched { latched: false, base, release }))
}

/// `fillsItsHandAfterItsWindow`: an output inserter moving one whole hand a window cycle, in the desync-preventing mode,
/// from a machine that is not slow, whose hand is over what the machine holds at its output block and whose rest takes
/// longer to make than the animation and the 4 ticks of its window
fn fills_its_hand_after_its_window(f: &Factory, a: &PlanInserter, t: &Transfer, mode: Mode, m: &PlanMachine, held: f64) -> Res<bool> {
    if t.total.numerator() != 1.0 || t.total.denominator() != 1.0 {
        return Ok(false);
    }
    if mode != Mode::PreventDesyncs || f.is_slow_machine(m, a, 1.0)? {
        return Ok(false);
    }
    let hand = a.hand_for(m.main());
    Ok(hand > held && f.ticks_to_produce_stack(m, hand - held)? > animation_total(a)? + 4.0)
}

/// Whether a terminal output inserter's hand is filled late (`fillsItsHandAfterItsWindow` of it and its terminal
/// machine), with that machine's key
fn output_hand_filled_late(f: &Factory, key: &str) -> Res<(String, bool)> {
    let a = f.inserter(key)?;
    let Some((machine, _)) = f.b.output_source_of(&f.plan.output_machines, key)? else {
        return Err(format!("Inserter {key} is not connected to any terminal machine"));
    };
    let (mi, m) = f.machine(&machine).ok_or(format!("{machine}: not a machine of the build"))?;
    let (t, mode) = (f.transfer(a)?, f.output_mode(a, mi, m)?);
    let wm = &f.world.machines[mi];
    let late = fills_its_hand_after_its_window(f, a, t, mode, m, js_min(wm.output_stack_size, wm.ingredients_blocked_at))?;
    Ok((machine, late))
}

/// `feedsALateOutputHandOnItsLatch` of a chest-fed input of a terminal machine, with `fill_late_output_hands`: one planned
/// item, more of it in an output cycle than the machine takes in up to its automated insertion limit and one hand, and an
/// output inserter of that machine whose hand is filled late; never under a target that counts an item destroyed (the
/// core makes no exhaust plan)
fn feeds_a_late_output_hand_on_its_latch(f: &Factory, t: &Transfer, m: &PlanMachine) -> Res<bool> {
    if !f.fill_late || t.items.len() != 1 || f.plan.counts_destroyed() {
        return Ok(false);
    }
    let (name, count) = &t.items[0];
    let Some(k) = m.ingredients.iter().position(|(i, _)| i == name) else {
        if let Some(fuel) = only_fuel(m).filter(|fuel| fuel.item == *name) {
            return Err(format!("{}: the late output hand's check of {}, the fuel of {}, a burner (its fuel slot's limit, not ported)", t.entity, fuel.item, m.key));
        }
        return Ok(false);
    };
    if count.to_decimal() * t.stack <= m.limits[k] + t.stack {
        return Ok(false);
    }
    for key in &f.plan.all_output_inserters {
        let (machine, late) = output_hand_filled_late(f, key)?;
        if machine == m.key && late {
            return Ok(true);
        }
    }
    Ok(false)
}

/// `createForEntityId` for one inserter
fn control_of(f: &Factory, a: &PlanInserter, tree: &mut Tree, relative_start: i64, late: &mut Vec<String>, free: &[String]) -> Res<usize> {
    if f.plan.all_output_inserters.contains(&a.key) {
        // a terminal output inserter: its control is made from its terminal machine (`output_sources`), and in the normal
        // mode its hand is ready at the container the machine's output path passes, where it passes one
        let Some((key, through)) = f.b.output_source_of(&f.plan.output_machines, &a.key)? else {
            return Err(format!("Inserter {} is not connected to any terminal machine", a.key));
        };
        let (mi, m) = f.machine(&key).ok_or(format!("{key}: not a machine of the build"))?;
        let through = match through {
            None => None,
            Some(c) => Some(f.labels.containers.iter().position(|(id, _)| *id == c).ok_or(format!("{c}: not a container of the World"))?),
        };
        let t = f.transfer(a)?;
        let mode = f.output_mode(a, mi, m)?;
        let wm = &f.world.machines[mi];
        let held = js_min(wm.output_stack_size, wm.ingredients_blocked_at);
        // plannedItemsAndNoMore: the planned hands of a span of cycles, with `slack`
        let hand = a.hand_for(m.main());
        let budget = |slack: f64| -> Res<Node> {
            let span_ticks = f.plan.ticks_of_cycles(t.total.denominator())?.to_decimal();
            Ok(Node::SpanBudget { items: t.total.numerator() * hand, span_ticks, slack, span: None, allowed: 0.0, start: relative_start })
        };
        if !f.fractional && fills_its_hand_after_its_window(f, a, t, mode, m, held)? {
            late.push(a.key.clone());
            if f.fill_late {
                // `fill_late_output_hands`: open the whole window cycle, held to its planned hand with no slack
                return Ok(tree.push(budget(0.0)?));
            }
        }
        if f.fractional {
            if let Some((_, distribution)) = f.plan.swing_distribution.iter().find(|(e, _)| *e == a.key) {
                // computeOutputInserterEnableRanges: a window at each sub-cycle's start for its swings
                let per_swing = animation_total(a)? + 1.0;
                let mut ranges = Vec::new();
                for (k, &swings) in distribution.iter().enumerate() {
                    if swings == 0.0 {
                        continue;
                    }
                    let start = k as f64 * f.cycle;
                    ranges.push((start, start + per_swing * swings + 4.0));
                }
                if ranges.is_empty() {
                    ranges.push((0.0, f.cycle));
                }
                return Ok(tree.push(f.clock(&ranges)?));
            }
        }
        let clock = tree.push(f.clock(&[f.range_from_machine(a, mi, m)?])?);
        // transferCountFromMachine: in the normal mode a hand ready at the source too (sourceIsGreaterThanStackSize)
        let by_clock = if mode == Mode::Normal {
            let (item, hand) = (f.world.machines[mi].output_item, a.hand_for(m.main()));
            let ready = tree.push(match through {
                None => Node::OutputReady { machine: mi, item, per_craft: per_craft(&m.outputs[0], m.productivity)?, hand, kept: Default::default() },
                Some(container) => Node::ChestHolds { container, item, at_least: hand },
            });
            tree.all_or_any(true, vec![clock, ready])
        } else {
            clock
        };
        if f.fractional {
            return Ok(by_clock);
        }
        // plannedItemsAndNoMore, a hand of slack
        let budget = tree.push(budget(hand - 1.0)?);
        return Ok(tree.all_or_any(true, vec![budget, by_clock]));
    }
    // an inserter into a burner that is not fuel-only (that one took its clock in `controls_of`) goes on as into any
    // machine: the burner changes only what its fuel's input answers (`input_mode`, the fuel refusals)
    let sink = f.machine(&a.sink);
    // a loop's inserters between its machines move what there is: always
    if free.contains(&a.key) {
        return Ok(tree.push(Node::Fixed(true)));
    }
    if let (Some((si, sm)), Some((mi, m))) = (f.machine(&a.source), sink) {
        // a machine into a machine: its window into a terminal machine, then `fromMachinetoMachine` (the factory 242-247)
        let t = f.transfer(a)?;
        let terminal = f.plan.output_machines.contains(&m.key);
        let fractional_items = t.items.len() > 1 && t.items.iter().any(|(_, x)| x.denominator() > 1.0);
        let mut children = Vec::new();
        if !f.fractional && terminal && !fractional_items {
            children.push(to_machine_window(f, a, mi, m, tree)?);
        }
        children.push(from_machine_to_machine(f, a, (si, sm), (mi, m), tree)?);
        return Ok(tree.all_or_any(true, children));
    }
    if let (true, Some((mi, m))) = (a.source.starts_with("belt:"), sink) {
        // a belt into a machine: its window into a terminal machine, then the refill (the factory 222-266)
        let t = f.transfer(a)?;
        let terminal = f.plan.output_machines.contains(&m.key);
        let fractional_items = t.items.len() > 1 && t.items.iter().any(|(_, x)| x.denominator() > 1.0);
        let mut children = Vec::new();
        if !f.fractional && terminal && !fractional_items {
            children.push(to_machine_window(f, a, mi, m, tree)?);
        }
        if f.plan.swings_overridden && terminal && fractional_items {
            return Ok(tree.push(Node::Fixed(true)));
        }
        children.push(from_belt_to_machine(f, a, t, mi, m, tree)?);
        return Ok(tree.all_or_any(true, children));
    }
    let sink_chest = f.labels.containers.iter().position(|(c, _)| *c == a.sink);
    if let (Some((smi, sm)), Some(c)) = (f.machine(&a.source), sink_chest) {
        // fromMachineToChest: a latch set where the chest has room for a hand of the machine's main product and the
        // machine holds one, released where the chest is full for it (any storage: `Container::space_for`, `is_full_for`)
        let item = f.world.machines[smi].output_item;
        let stack = a.hand_for(sm.main());
        let base = tree.push(Node::ChestRoomAndHeld { container: c, machine: smi, item, stack });
        let release = tree.push(Node::ChestFullFor { container: c, item });
        return Ok(tree.push(Node::Latched { latched: false, base, release }));
    }
    if let (Some(_), true) = (f.machine(&a.source), a.sink.starts_with("belt:")) {
        // plannedSwingsOntoBelt: its planned swings n/d spread evenly over d cycles, each a window of 3 ticks, on a clock
        // of d cycles
        let Some(t) = f.plan.transfers.iter().find(|t| t.entity == a.key) else {
            return Err(format!("{}: a machine onto a belt the transfer plan does not hold (always enabled in TypeScript)", a.key));
        };
        let (n, d) = (t.total.numerator(), t.total.denominator());
        let cycle_ticks = f.cycle;
        let mut ranges = Vec::new();
        for c in 0..d as i64 {
            let c = c as f64;
            let swings = ((c + 1.0) * n / d).floor() - (c * n / d).floor();
            for s in 0..swings as i64 {
                let start = (c * cycle_ticks + s as f64 * cycle_ticks / swings).floor();
                ranges.push(from_start_and_duration(start, 3.0));
            }
        }
        let w = f.plan.ticks_of_cycles(d)?.to_decimal();
        return Ok(tree.push(f.clock_on(w, &ranges)?));
    }
    let source_chest = f.labels.containers.iter().position(|(c, _)| *c == a.source);
    if let (Some(c), Some(_)) = (source_chest, sink_chest) {
        // fromChestToChest (the factory 406-467): the source chest holds a stack of the inserter's (`metadata.stack_size`)
        // in all, its items summed (`getCurrentQuantity()`). With more than one inserter taking from the chest the rule
        // adds every such inserter's hand to the chest's count (`fromChestToChestMultipleInserters`), which a node does not
        // read: refused by name, as no run reaches it
        let takers = f.b.inserters.iter().filter(|o| o.source == a.source).count();
        if takers != 1 {
            return Err(format!("{}: a planner control from a chest to a chest that {takers} inserters take from (the hands of the others, not ported)", a.key));
        }
        return Ok(tree.push(Node::ChestHoldsInAll { container: c, at_least: a.stack_size }));
    }
    let (Some(c), Some((mi, m))) = (source_chest, sink) else {
        // every other pair (a belt into a chest, a chest or a belt onto a belt) the factory leaves always enabled (its
        // last line, 291)
        return Ok(tree.push(Node::Fixed(true)));
    };
    // chest to machine: the input of a terminal machine also waits on its window after the output inserters
    let mut children = Vec::new();
    let t = f.transfer(a)?;
    let terminal = f.plan.output_machines.contains(&m.key);
    let fractional_items = t.items.len() > 1 && t.items.iter().any(|(_, x)| x.denominator() > 1.0);
    // `transferCountToMachine` in either input mode, as for a machine or a belt source; none where the input feeds a late
    // output hand on its latch alone (`feedsALateOutputHandOnItsLatch`, with `fill_late_output_hands`)
    if !f.fractional && terminal && !fractional_items && !feeds_a_late_output_hand_on_its_latch(f, t, m)? {
        children.push(to_machine_window(f, a, mi, m, tree)?);
    }
    // fromChestToMachine: one latch an item of the chest's filters (`getItemFilters`, as `Labels.containers` lists them)
    // the machine takes and the inserter carries; from any storage (`getCurrentQuantity(item)` and `isEmpty()` read as
    // `Container::current_quantity` and `is_empty` answer them; a buffer chest's filters are its one item)
    let mut latches = Vec::new();
    for &item in &f.labels.containers[c].1 {
        let name = &f.world.items[item];
        let Some(k) = m.ingredients.iter().position(|(i, _)| i == name) else {
            // `getInsertableInput` answers a burner's fuel too: a latch on the fuel slot, not ported
            if only_fuel(m).is_some_and(|fuel| fuel.item == *name) && a.items.contains(name) {
                return Err(fuel_input_refused(a, m, "a chest-fed latch"));
            }
            continue;
        };
        if !a.items.contains(name) {
            continue;
        }
        if f.world.machines[mi].self_ingredients.contains(&item) {
            // `quantityPutInOf` reads the ingredient's own inventory, which for an item the machine also makes is not
            // the one `ChestFeeds` and `ChestStops` read
            return Err(format!("{}: a chest-fed input of an item its machine also makes", a.key));
        }
        let base = tree.push(Node::ChestFeeds { container: c, machine: mi, item, below: m.ingredients[k].1 * 2.0 });
        let release = tree.push(Node::ChestStops { container: c, machine: mi, item, limit: m.limits[k] });
        latches.push(tree.push(Node::Latched { latched: false, base, release }));
    }
    let chest = if latches.is_empty() { tree.push(Node::Fixed(false)) } else { tree.all_or_any(false, latches) };
    children.push(chest);
    Ok(tree.all_or_any(true, children))
}

/// The nodes of every planner's tree a run installed: the inserters', then the drills' (`useControls`' order)
fn trees_mut(world: &mut World) -> impl Iterator<Item = &mut Vec<Node>> {
    let controls = world.inserters.iter_mut().map(|a| &mut a.control).chain(world.drills.iter_mut().map(|d| &mut d.control));
    controls.filter_map(|c| match &mut c.kind {
        ControlKind::Planned(nodes) => Some(nodes),
        _ => None,
    })
}

/// `resetAll` over the planner clocks inside the trees: each counts from this tick
pub fn reset_planner_clocks(world: &mut World) {
    let tick = world.tick;
    for nodes in trees_mut(world) {
        for node in nodes {
            if let Node::Clock { offset, .. } = node {
                *offset = -tick;
            }
        }
    }
}

/// `relative_tick.start` moved: every span budget counts the run's ticks from this tick
pub fn set_relative_start(world: &mut World, start: i64) {
    for nodes in trees_mut(world) {
        for node in nodes {
            if let Node::SpanBudget { start: s, .. } = node {
                *s = start;
            }
        }
    }
}

/// `skipRepeatedTicks`: each span budget's span moved on by the ticks a warm-up's stop left out (whole spans, asserted)
pub fn skip_repeated_ticks(world: &mut World, ticks: i64) -> Res<()> {
    if ticks <= 0 {
        return Ok(());
    }
    for nodes in trees_mut(world) {
        {
            for node in nodes {
                if let Node::SpanBudget { span: Some(span), span_ticks, .. } = node {
                    let spans = ticks as f64 / *span_ticks;
                    if spans.fract() != 0.0 {
                        return Err(format!("A warm-up's stop left out {ticks} ticks, no whole number of spans of {span_ticks}"));
                    }
                    *span += spans;
                }
            }
        }
    }
    Ok(())
}

/// Whether the control holds a planner clock (one never runs through the steps of a run)
pub fn has_planner_clock(control: &Control) -> bool {
    match &control.kind {
        ControlKind::Planned(nodes) => nodes.iter().any(|n| matches!(n, Node::Clock { .. })),
        ControlKind::Clock { .. } => !control.is_game_clock,
        _ => false,
    }
}

/// `controlRepeatOf` over a tree: the whole-tick repeats of its clocks (a p/q clock's p, `wholeTicksOf`) and the spans of
/// its budgets, in walk order
pub fn repeats_of(nodes: &[Node], i: usize, clocks: &mut Vec<i64>, periods: &mut Vec<f64>) {
    match &nodes[i] {
        Node::Clock { window_cycle_ticks, .. } => clocks.push(*window_cycle_ticks),
        Node::SpanBudget { span_ticks, .. } => periods.push(*span_ticks),
        Node::Latched { base, release, .. } => {
            repeats_of(nodes, *base, clocks, periods);
            repeats_of(nodes, *release, clocks, periods);
        }
        Node::All(c) | Node::Any(c) => c.iter().for_each(|&k| repeats_of(nodes, k, clocks, periods)),
        _ => {}
    }
}

/// `controlsKeyOf`'s part of one tree, walked as `controlRepeatOf` walks it: a latch's bit, then its base and release; a
/// budget's spans since (a tag for none yet) and what it allows over what was picked up
pub fn key_words(nodes: &[Node], i: usize, now: i64, picked: f64, word: &dyn Fn(f64) -> u64, out: &mut Vec<u64>) {
    match &nodes[i] {
        Node::Latched { latched, base, release } => {
            out.push(*latched as u64);
            key_words(nodes, *base, now, picked, word, out);
            key_words(nodes, *release, now, picked, word, out);
        }
        Node::All(c) | Node::Any(c) => c.iter().for_each(|&k| key_words(nodes, k, now, picked, word, out)),
        Node::SpanBudget { span_ticks, span, allowed, start, .. } => {
            match span {
                None => out.push(0),
                Some(s) => out.extend([1, word(((now - start) as f64 / span_ticks).floor() - s)]),
            }
            out.push(word(allowed - picked));
        }
        // a refill's key (`${held_item_name};${refilling ? since : "-"}`): the item its count last saw in the hand (0 for
        // none), then 0 where it does not refill, else 1 and the hands of its item dropped since it came on
        Node::BeltRefill { counter, item, refilling, before, .. } => {
            let (held, dropped) = match &nodes[*counter] {
                Node::HandsDropped { held, counts } => (held.map_or(0, |h| h as u64 + 1), counts.iter().find(|(i, _)| i == item).map_or(0.0, |(_, n)| *n)),
                _ => (0, 0.0),
            };
            out.push(held);
            if *refilling {
                out.extend([1, word(dropped - before)]);
            } else {
                out.push(0);
            }
        }
        _ => {}
    }
}
