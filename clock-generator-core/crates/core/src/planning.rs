//! The planner's controls of a planning run (`withEnableControls`, plan/unclocked-run.ts 1179-1277, and
//! `EnableControlFactory.createForEntityId`, crafting/sequence/interceptors/inserter-enable-control-factory.ts) as data:
//! a tree of `world::Node` an inserter. Ported are the branches the planning runs of
//! the samples reach; every other branch is refused by its name. The modes are simulation-mode.ts's.
#![forbid(unsafe_code)]

use crate::config::{self, Labels};
use crate::fraction::Fraction;
use crate::numbers::js_min;
use crate::plan::{per_craft, Plan, PlanBuild, PlanDrill, PlanInserter, PlanMachine, Transfer};
use crate::world::{ContainerKind, Control, ControlKind, InvKind, Node, Target, World};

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
    let f = Factory { world, labels, b, plan, cycle: plan.total_duration_ticks.to_decimal(), fractional: false };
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

    /// `simulationModeForInput`
    fn input_mode(&self, a: &PlanInserter, m: &PlanMachine) -> Mode {
        let low = m.ingredients.iter().zip(&m.limits).any(|((item, _), &limit)| a.items.contains(item) && limit < a.hand_for(item));
        if low { Mode::LowInsertionLimits } else { Mode::Normal }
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
                kind: ControlKind::Clock { window_cycle_ticks: *window_cycle_ticks, scale: *scale, starts: starts.clone(), ends: ends.clone(), offset: *offset, dark_until: 0 },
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
/// run).
pub fn controls_of(world: &World, labels: &Labels, b: &PlanBuild, plan: &Plan, relative_start: i64, drill_always: &[bool]) -> Res<PlannerControls> {
    if !plan.inserter_clocks.as_ref().map_err(|e| e.clone())?.is_empty() {
        return Err("a planning run with an unplanned inserter's clock".into());
    }
    let fractional = plan.cycle_multiplier.is_some();
    let f = Factory { world, labels, b, plan, cycle: plan.total_duration_ticks.to_decimal(), fractional };
    let mut inserters = Vec::new();
    let mut late = Vec::new();
    for (id, _) in &labels.inserters {
        let a = f.inserter(id)?;
        let mut tree = Tree(Vec::new());
        let root = control_of(&f, a, &mut tree, relative_start, &mut late)?;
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

/// `createForEntityId` for one inserter
fn control_of(f: &Factory, a: &PlanInserter, tree: &mut Tree, relative_start: i64, late: &mut Vec<String>) -> Res<usize> {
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
        if !f.fractional && fills_its_hand_after_its_window(f, a, t, mode, m, held)? {
            late.push(a.key.clone());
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
                None => Node::OutputReady { machine: mi, item, per_craft: per_craft(&m.outputs[0], m.productivity)?, hand },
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
        let hand = a.hand_for(m.main());
        let span_ticks = f.plan.ticks_of_cycles(t.total.denominator())?.to_decimal();
        let budget = tree.push(Node::SpanBudget {
            items: t.total.numerator() * hand,
            span_ticks,
            slack: hand - 1.0,
            span: None,
            allowed: 0.0,
            start: relative_start,
        });
        return Ok(tree.all_or_any(true, vec![budget, by_clock]));
    }
    let sink = f.machine(&a.sink);
    if let Some((_, m)) = sink {
        if m.fuel.is_some() {
            return Err(format!("{}: an inserter into a burner (a fuel-only inserter's clock)", a.key));
        }
    }
    let sink_chest = f.labels.containers.iter().position(|(c, _)| *c == a.sink);
    if let (Some((smi, sm)), Some(c)) = (f.machine(&a.source), sink_chest) {
        // fromMachineToChest: a latch set where the chest has room for a hand of the machine's main product and the
        // machine holds one, released where the chest is full for it
        if !matches!(f.world.containers[c].kind, ContainerKind::Slots { .. }) {
            return Err(format!("{}: a planner control from a machine into a chest that is no slot chest", a.key));
        }
        let item = f.world.machines[smi].output_item;
        let stack = a.hand_for(sm.main());
        let base = tree.push(Node::ChestRoomAndHeld { container: c, machine: smi, item, stack });
        let release = tree.push(Node::ChestFullFor { container: c, item });
        return Ok(tree.push(Node::Latched { latched: false, base, release }));
    }
    let source_chest = f.labels.containers.iter().position(|(c, _)| *c == a.source);
    let (Some(c), Some((mi, m))) = (source_chest, sink) else {
        let kind = |end: &str| end.split(':').next().unwrap_or_default().to_string();
        return Err(format!("{}: a planner control from a {} to a {}", a.key, kind(&a.source), kind(&a.sink)));
    };
    // chest to machine: the input of a terminal machine also waits on its window after the output inserters
    let mut children = Vec::new();
    let t = f.transfer(a)?;
    let terminal = f.plan.output_machines.contains(&m.key);
    let fractional_items = t.items.len() > 1 && t.items.iter().any(|(_, x)| x.denominator() > 1.0);
    if !f.fractional && terminal && !fractional_items {
        match f.input_mode(a, m) {
            Mode::Normal => {
                // computeEnableRangesToMachineNonFractional
                let duration = animation_total(a)? * t.total.to_decimal().ceil();
                let cycle = f.cycle;
                let ranges = f.ranges_after_output_inserters(mi, m, |r| {
                    let (mut start, mut end) = (r.1, r.1 + duration);
                    if end > cycle {
                        start = cycle - duration;
                        end = cycle;
                    }
                    (start, end)
                })?;
                children.push(tree.push(f.clock(&ranges)?));
            }
            _ => return Err(format!("{}: a chest-fed input in the low insertion limit mode", a.key)),
        }
    }
    // fromChestToMachine: one latch an item of the chest's filters (`getItemFilters`, as `Labels.containers` lists them)
    // the machine takes and the inserter carries; from an infinity chest or a slot chest (`getCurrentQuantity(item)` and
    // `isEmpty()` read as `ChestFeeds` and `ChestStops` read them)
    if !matches!(f.world.containers[c].kind, ContainerKind::Constant | ContainerKind::Slots { .. }) {
        return Err(format!("{}: a chest-fed input from a buffer chest", a.key));
    }
    let mut latches = Vec::new();
    for &item in &f.labels.containers[c].1 {
        let name = &f.world.items[item];
        let Some(k) = m.ingredients.iter().position(|(i, _)| i == name) else { continue };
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
        _ => {}
    }
}
