//! The planner's controls of a planning run (`withEnableControls`, plan/unclocked-run.ts 1179-1277, and
//! `EnableControlFactory.createForEntityId`, crafting/sequence/interceptors/inserter-enable-control-factory.ts) as data:
//! a tree of `world::Node` an inserter. Ported are the branches the planning runs of
//! the samples reach; every other branch is refused by its name. The modes are simulation-mode.ts's.
#![forbid(unsafe_code)]

use crate::config::{self, Labels};
use crate::fraction::Fraction;
use crate::plan::{output_shares::main_product_rate, per_craft, Plan, PlanBuild, PlanDrill, PlanInserter, PlanMachine, PlanOutput, Transfer};
use crate::world::{ContainerKind, Control, ControlKind, Item, MachineInput, Node, Target, World};
use crate::ItemRef;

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

/// The options of a planning run that change its controls (`RunOptions`)
#[derive(Debug, Clone, Copy, Default)]
pub struct PlanningOptions {
    pub fill_late_output_hands: bool,
    pub belt_inputs_on_latch: bool,
    pub exact_output_hands: bool,
    pub one_output_cycle: bool,
}

/// `computeSimulationMode` of an inserter that takes from a machine is NORMAL (`trimEndsToAvoidBackSwingWakeLists`)
pub(crate) fn output_mode_is_normal(world: &World, labels: &Labels, b: &PlanBuild, plan: &Plan, a: &PlanInserter, one_output_cycle: bool) -> Res<bool> {
    let asked = PlanningOptions { one_output_cycle, ..Default::default() };
    let f = Factory { own_cycles: own_output_cycles(world, labels, b, plan, asked)?, world, labels, b, plan, cycle: plan.total_duration_ticks.to_decimal(), fractional: false, asked };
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

/// What a control reads of one item a machine takes: where the machine keeps it, what a craft uses of it and its limit
struct SinkInput {
    input: MachineInput,
    item: Item,
    per_craft: f64,
    limit: f64,
}

/// The time in which a machine makes the plan's number of output swings
#[derive(Clone, Copy)]
struct OutputCycle {
    ticks: f64,
    /// Its length in cycles of the plan
    plan_cycles: Fraction,
    /// How many of them the period holds, where the cycle is the machine's own and not the plan's
    own_count: Option<f64>,
}

impl OutputCycle {
    /// The hands of a transfer in this cycle, from its hands in a cycle of the plan
    fn hands(&self, in_plan_cycle: &Fraction) -> Res<Fraction> {
        in_plan_cycle.mul(&self.plan_cycles)
    }
}

/// The output machines with an output cycle of their own. Machines of one recipe and unequal speeds share the output in
/// whole hands, so one whose share is not the plan's swings a cycle makes that many in another time: the period over the
/// smallest number of such cycles that holds all its hands. That time is not rounded to whole ticks. A machine that can
/// hold its share of a plan's cycle works on while it lies there, so it keeps the plan's cycle. So does every machine
/// where another one is not needed: `output_ranges` spreads the hands of those. With `one_output_cycle` no machine has one.
fn own_output_cycles(world: &World, labels: &Labels, b: &PlanBuild, plan: &Plan, asked: PlanningOptions) -> Res<Vec<(String, OutputCycle)>> {
    let mut own = Vec::new();
    if asked.one_output_cycle || !plan.has_output_shares || plan.cycle_multiplier.is_some() || !plan.unused.is_empty() {
        return Ok(own);
    }
    let period = parse(plan.recipe_lcm)?;
    for machine in &plan.output_machines {
        let Some(wm) = labels.machines.iter().position(|l| l == machine).map(|mi| &world.machines[mi]) else { continue };
        let (mut hands, mut items) = (Fraction::whole(0), 0.0);
        for key in &plan.all_output_inserters {
            let from_machine = b.output_source_of(&plan.output_machines, key)?.is_some_and(|(source, _)| source == *machine);
            if let Some(t) = plan.transfers.iter().find(|t| from_machine && t.entity == *key) {
                hands = hands.add(&plan.output_hands(t))?;
                items += plan.output_hands(t).to_decimal() * t.items_per_count;
            }
        }
        let count = hands.mul(&period)?.div(&plan.swings)?.to_decimal().ceil();
        let holds_its_share = items <= libm::fminimum(wm.output_stack_size, wm.ingredients_blocked_at);
        if count >= 1.0 && count != plan.recipe_lcm && !holds_its_share {
            let cycle = OutputCycle { ticks: plan.window_cycle_ticks()? / count, plan_cycles: period.div(&parse(count)?)?, own_count: Some(count) };
            own.push((machine.clone(), cycle));
        }
    }
    Ok(own)
}

struct Factory<'a> {
    world: &'a World,
    labels: &'a Labels,
    b: &'a PlanBuild,
    plan: &'a Plan,
    /// `total_duration.ticks`
    cycle: f64,
    /// `own_output_cycles`, read through `output_cycle`
    own_cycles: Vec<(String, OutputCycle)>,
    fractional: bool,
    asked: PlanningOptions,
}

impl<'a> Factory<'a> {
    fn inserter(&self, key: &str) -> Res<&'a PlanInserter> {
        self.b.inserters.iter().find(|a| a.key == key).ok_or(format!("{key}: not in the plan's build"))
    }

    fn machine(&self, key: &str) -> Option<(usize, &'a PlanMachine)> {
        let m = self.b.machines.iter().find(|m| m.key == key)?;
        Some((self.labels.machines.iter().position(|l| l == key)?, m))
    }

    /// The output cycle of a machine: its own, else the plan's
    fn output_cycle(&self, m: &PlanMachine) -> OutputCycle {
        let own = self.own_cycles.iter().find(|(key, _)| *key == m.key);
        own.map_or(OutputCycle { ticks: self.cycle, plan_cycles: Fraction::whole(1), own_count: None }, |(_, cycle)| *cycle)
    }

    /// Where machine `mi` keeps an ingredient of its recipe (`quantityPutInOf`)
    fn ingredient_input(&self, mi: usize, item: Item) -> MachineInput {
        if self.world.machines[mi].self_ingredients.contains(&item) { MachineInput::SelfIngredient } else { MachineInput::Ingredient }
    }

    /// `getInsertableInput`: the ingredient of that name, or a burner's fuel where it is no ingredient; None for neither
    fn sink_input(&self, mi: usize, m: &PlanMachine, name: &ItemRef) -> Option<SinkInput> {
        let item = self.world.items.iter().position(|i| i == name)?;
        if let Some(k) = m.ingredients.iter().position(|(i, _)| i == name) {
            return Some(SinkInput { input: self.ingredient_input(mi, item), item, per_craft: m.ingredients[k].1, limit: m.limits[k] });
        }
        let fuel = only_fuel(m).filter(|fuel| fuel.item == *name)?;
        Some(SinkInput { input: MachineInput::Fuel, item, per_craft: fuel.per_craft, limit: fuel.slot_limit })
    }

    /// The amount of an item in machine `m` below which its refill starts: two crafts of it. With `exact_output_hands` an
    /// ingredient of a terminal machine starts below its insertion limit, before the machine's results stop its intake
    fn refill_below(&self, m: &PlanMachine, sink: &SinkInput) -> f64 {
        let two_crafts = sink.per_craft * 2.0;
        let early = self.asked.exact_output_hands && sink.input != MachineInput::Fuel && self.plan.output_machines.contains(&m.key);
        if early { two_crafts.max(sink.limit) } else { two_crafts }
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
        let expected = self.output_cycle(m).hands(&self.transfer(a)?.total)?.mul(&parse(hand)?)?.to_decimal();
        let held = libm::fminimum(wm.output_stack_size, wm.ingredients_blocked_at);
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
        let cycle = self.output_cycle(m).ticks;
        let made_per_cycle = (amount / ticks_per_craft) * cycle;
        if made_per_cycle >= stack && ticks_to_stack <= cycle * 1.2 {
            return Ok(false);
        }
        if made_per_cycle < stack {
            return Ok(false);
        }
        if total_transfer_count <= 1.0 {
            return Ok(ticks_to_stack > cycle);
        }
        Ok(made_per_cycle < stack * total_transfer_count)
    }

    /// `computeEnableRangeFromMachine`
    fn range_from_machine(&self, a: &PlanInserter, mi: usize, m: &PlanMachine) -> Res<Range> {
        let cycle = self.output_cycle(m);
        let n = cycle.hands(&self.transfer(a)?.total)?.to_decimal().ceil();
        let total = animation_total(a)?;
        Ok(match self.output_mode(a, mi, m)? {
            Mode::LowInsertionLimits => from_start_and_duration(0.0, total * n + 4.0),
            Mode::PreventDesyncs => {
                if self.is_slow_machine(m, a, n)? {
                    let ticks_to_stack = self.ticks_to_produce_stack(m, a.hand_for(m.main()))?;
                    let pickup_start = 0f64.max(ticks_to_stack + 1.0) % cycle.ticks;
                    let per_swing = total.max(ticks_to_stack);
                    from_start_and_duration(pickup_start, libm::fminimum(per_swing * n + 4.0, cycle.ticks))
                } else {
                    from_start_and_duration(0.0, total * n + 4.0)
                }
            }
            Mode::Normal => from_start_and_duration(0.0, total * n - a.swing_ticks - a.drop_ticks.clone()?),
        })
    }

    /// The windows of an output inserter in one output cycle of its machine: the one of `computeEnableRangeFromMachine`; or,
    /// where a machine on the plan's cycle does the work of one the plan leaves without any, one a hand spread over that
    /// cycle, as it cannot hold its hands at once
    fn output_ranges(&self, a: &PlanInserter, mi: usize, m: &PlanMachine) -> Res<Vec<Range>> {
        let hands = self.transfer(a)?.total.to_decimal().ceil();
        // with no time to spare a hand is ready only as its window closes
        let spare = self.ticks_to_produce_stack(m, a.hand_for(m.main()))? * hands < self.cycle;
        let is_own = self.output_cycle(m).own_count.is_some();
        if is_own || self.plan.unused.is_empty() || hands < 2.0 || !spare || self.output_mode(a, mi, m)? != Mode::PreventDesyncs {
            return Ok(vec![self.range_from_machine(a, mi, m)?]);
        }
        let ticks = animation_total(a)? + 4.0;
        Ok((0..hands as usize).map(|k| from_start_and_duration((k as f64 * self.cycle / hands).floor(), ticks)).collect())
    }

    /// A planner clock uses its own base or extended duration, including the exact pair of a rate-derived plan.
    fn clock(&self, ranges: &[Range]) -> Res<Node> {
        let duration = match (self.fractional, self.plan.cycle_multiplier) {
            (true, Some(k)) => self.plan.ticks_of_cycles(k)?,
            _ => self.plan.total_duration_ticks,
        };
        self.clock_on(duration, ranges)
    }

    /// The clock of windows in one output cycle of machine `m`: they repeat in an own cycle until the period ends
    fn output_cycle_clock(&self, m: &PlanMachine, ranges: &[Range]) -> Res<Node> {
        let Some(count) = self.output_cycle(m).own_count else { return self.clock(ranges) };
        let period = self.plan.ticks_of_cycles(self.plan.recipe_lcm)?;
        let starts = (0..count as usize).map(|k| k as f64 * period.to_decimal() / count);
        let repeated: Vec<Range> = starts.flat_map(|from| ranges.iter().map(move |r| (from + r.0, from + r.1))).collect();
        self.clock_on(period, &repeated)
    }

    fn clock_on(&self, duration: Fraction, ranges: &[Range]) -> Res<Node> {
        let clock = config::clock_kind(duration.to_decimal(), ranges, self.plan.exact.map(|_| duration), 0)
            .map_err(|e| format!("a planner clock: {e}"))?;
        Ok(match clock {
            ControlKind::FloatClock(c) => Node::FloatClock(c),
            ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset, .. } => Node::Clock { window_cycle_ticks, scale, starts, ends, offset },
            _ => unreachable!("clock_kind constructs a clock"),
        })
    }

    /// `rangesAfterOutputInserters`: the merged windows of the machine's output inserters, each mapped, merged and sorted
    fn ranges_after_output_inserters(&self, mi: usize, m: &PlanMachine, after: impl Fn(Range) -> Range) -> Res<Vec<Range>> {
        let mut ranges = Vec::new();
        for (id, _) in &self.labels.inserters {
            let o = self.inserter(id)?;
            // an inserter with only the fuel of another machine has a clock of its own too, and no transfer
            let own_clock = || crate::plan::by_product_only(self.b, o)
                || crate::plan::fuel_only(self.b, o) && !self.plan.transfers.iter().any(|t| t.entity == o.key);
            if o.source != m.key || own_clock() {
                continue;
            }
            ranges.extend(self.output_ranges(o, mi, m)?);
        }
        let mapped: Vec<Range> = reduce_ranges(&ranges).into_iter().map(after).collect();
        Ok(reduce_ranges(&mapped))
    }

    /// `computeEnableRangesToMachineNonFractional`: after each output window of the machine, the input's swings, moved
    /// back to end at the output cycle's end where they would pass it
    fn ranges_to_machine(&self, a: &PlanInserter, mi: usize, m: &PlanMachine) -> Res<Vec<Range>> {
        let cycle = self.output_cycle(m).ticks;
        let duration = animation_total(a)? * self.output_cycle(m).hands(&self.transfer(a)?.total)?.to_decimal().ceil();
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

/// `ConsumptionRate.fromCraftingSpeed(...).rate_per_tick`: Fraction(amount) x speed / energy / 60, a double
fn consumption_per_tick(m: &PlanMachine, amount: f64) -> Res<f64> {
    Ok(parse(amount)?.mul(&parse(m.crafting_speed)?)?.div(&parse(m.energy_required)?)?.div(&parse(60.0)?)?.to_decimal())
}

/// `machine.insertion_duration.tick_duration.toDecimal()` (insertion-duration.ts): the amount of the main product from
/// which the simulated machine takes no more ingredients, over the machine's rate of it. A fluid has no such amount: the
/// overload multiplier stands for it
fn insertion_duration(f: &Factory, mi: usize, m: &PlanMachine) -> Res<f64> {
    let blocked_at = f.world.machines[mi].output_views.iter().find(|view| f.world.items[view.item] == *m.main()).map(|view| view.blocked_at);
    let amount = blocked_at.unwrap_or_else(|| crate::build::overload_multiplier(m.crafting_speed, m.energy_required));
    Ok(parse(amount)?.div(&main_product_rate(m)?.div(&parse(60.0)?)?)?.to_decimal())
}

/// `shouldUseClockedControlForInputs`: every item's count the same double, and its swings take longer than the machine's
/// insertion duration
fn should_use_clocked_control_for_inputs(f: &Factory, a: &PlanInserter, t: &Transfer, mi: usize, m: &PlanMachine) -> Res<bool> {
    let insertion = insertion_duration(f, mi, m)?;
    let total = animation_total(a)? * t.total.to_decimal().ceil();
    let counts: Vec<f64> = t.items.iter().map(|(_, x)| x.to_decimal()).collect();
    if counts.is_empty() || counts.iter().any(|&c| c != counts[0]) {
        return Ok(false);
    }
    Ok(total > insertion)
}

/// `transferCountToMachine` (the factory 664-693) on a whole-swing window cycle: the input's window into a terminal
/// machine, by its input mode. The normal mode: after the output windows; the low one: the same where
/// `shouldUseClockedControlForInputs`, else `enabledAfterOutputInserter` (each output window's end less 2 to the output
/// cycle's end; none: always)
fn to_machine_window(f: &Factory, a: &PlanInserter, mi: usize, m: &PlanMachine, tree: &mut Tree) -> Res<usize> {
    let t = f.transfer(a)?;
    let clocked = match f.input_mode(a, m) {
        Mode::Normal => true,
        _ => should_use_clocked_control_for_inputs(f, a, t, mi, m)?,
    };
    if clocked {
        let ranges = f.ranges_to_machine(a, mi, m)?;
        return Ok(tree.push(f.output_cycle_clock(m, &ranges)?));
    }
    let cycle = f.output_cycle(m).ticks;
    let ranges = f.ranges_after_output_inserters(mi, m, |r| (r.1 - 2.0, cycle))?;
    if ranges.is_empty() {
        return Ok(tree.push(Node::Fixed(true)));
    }
    Ok(tree.push(f.output_cycle_clock(m, &ranges)?))
}

/// `fromBeltToMachine` (the factory 295-373): always in the low mode; else, for each item of the belt's lanes (in lane
/// order, each once) the inserter carries, a refill, any of them (the short-circuit of `some`); the refills of one
/// inserter share its count of dropped hands (`HandsDropped`)
fn from_belt_to_machine(f: &Factory, a: &PlanInserter, t: &Transfer, mi: usize, m: &PlanMachine, tree: &mut Tree) -> Res<usize> {
    if f.input_mode(a, m) == Mode::LowInsertionLimits {
        return Ok(tree.push(Node::Fixed(true)));
    }
    let (_, lanes) = f.b.belt_lanes.iter().find(|(belt, _)| *belt == a.source).ok_or(format!("{}: its belt {} is not in the build", a.key, a.source))?;
    let mut items = Vec::new();
    for (item, _) in lanes {
        let Some(item) = item else { continue };
        if !items.contains(&item) && a.items.contains(item) {
            items.push(item);
        }
    }
    // pickup_to_drop: pickup + rotation + drop
    let to_drop = a.pickup_ticks + a.swing_ticks + a.drop_ticks.clone()?;
    let counter = tree.push(Node::HandsDropped { held: None, counts: Vec::new() });
    let mut refills = Vec::new();
    for name in items {
        let Some(sink) = f.sink_input(mi, m, name) else {
            return Err(format!("{}: belt-fed {} is no ingredient of {} (getInsertableInputOrThrow)", a.key, crate::export::item_label_in_error(&serde_json::Value::Null, name), m.key));
        };
        let below = f.refill_below(m, &sink);
        let SinkInput { input, item, per_craft, limit } = sink;
        // the fuel slot starts to fill at its own threshold, as from a chest: what burns until the drop is not taken off
        let minus = if input == MachineInput::Fuel { 0.0 } else { (consumption_per_tick(m, per_craft)? * to_drop).ceil() };
        let planned = t.items.iter().find(|(i, _)| i == name).map_or(f64::INFINITY, |(_, x)| x.numerator());
        refills.push(tree.push(Node::BeltRefill {
            counter,
            machine: mi,
            input,
            item,
            limit,
            minus,
            below,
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
            let window = ((swings - 1.0) * per_swing).max(2.0);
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
/// sub-cycle windows; in the sink's low mode always where the sink blocks below a hand. Into a machine that takes no main
/// product as an ingredient, an inserter waits so on any product it carries: by-products, and the main product as fuel
fn from_machine_to_machine(f: &Factory, a: &PlanInserter, (si, sm): (usize, &PlanMachine), (mi, m): (usize, &PlanMachine), tree: &mut Tree) -> Res<usize> {
    let main = &sm.outputs[0];
    let mut waits_on: Vec<&PlanOutput> = Vec::new();
    if !m.takes(&main.item) {
        waits_on.extend(sm.outputs.iter().filter(|o| a.items.contains(&o.item) && f.sink_input(mi, m, &o.item).is_some()));
    }
    if waits_on.is_empty() {
        waits_on.push(main);
    }
    let mut children = Vec::new();
    if f.fractional {
        children.push(tree.push(f.clock(&input_inserter_ranges(f, a)?)?));
    }
    let mut any = Vec::new();
    for &product in &waits_on {
        let conditions = product_conditions(f, a, (si, sm), (mi, m), product, tree)?;
        if waits_on.len() == 1 {
            children.extend(conditions);
        } else {
            any.push(tree.all_or_any(true, conditions));
        }
    }
    if !any.is_empty() {
        children.push(tree.all_or_any(false, any));
    }
    Ok(tree.all_or_any(true, children))
}

/// What `from_machine_to_machine` asks of one product of the source, all of it: a hand ready there, and the sink's latch
fn product_conditions(f: &Factory, a: &PlanInserter, (si, sm): (usize, &PlanMachine), (mi, m): (usize, &PlanMachine), product: &PlanOutput, tree: &mut Tree) -> Res<Vec<usize>> {
    let name = &product.item;
    let hand = a.hand_for(name);
    let sink = f.sink_input(mi, m, name);
    let Some(SinkInput { input, item, per_craft: min, limit }) = sink else {
        return Err(format!("{}: a machine-to-machine input of {}, no ingredient of {} (getInsertableInputOrThrow)", a.key, crate::export::item_label_in_error(&serde_json::Value::Null, name), m.key));
    };
    let low = !f.fractional && f.input_mode(a, m) == Mode::LowInsertionLimits;
    if low && f.world.machines[mi].ingredients_blocked_at < hand {
        return Ok(vec![tree.push(Node::Fixed(true))]);
    }
    let mut conditions = Vec::new();
    if f.fractional || !low && product.blocked_at >= hand {
        conditions.push(tree.push(Node::OutputReady { machine: si, item, per_craft: per_craft(product, sm.productivity)?, hand, kept: Default::default() }));
    }
    let base = tree.push(Node::PutInAtMost { machine: mi, input, item, at_most: min * 2.0 });
    let release = tree.push(Node::PutInAtLeast { machine: mi, input, item, at_least: limit });
    conditions.push(tree.push(Node::Latched { latched: false, base, release }));
    Ok(conditions)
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
        if let Node::FloatClock(clock) = &nodes[root] {
            return Control { is_game_clock: false, looks_ahead: true, decider_build_order: None, kind: ControlKind::FloatClock(clock.clone()) };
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

/// Install each current override by entity ID. Build planner controls only for the remaining entities,
/// including their span budgets and late output classification.
#[allow(clippy::too_many_arguments)]
pub fn controls_of(
    world: &World,
    labels: &Labels,
    b: &PlanBuild,
    plan: &Plan,
    unplanned: &[crate::plan::InserterClock],
    relative_start: i64,
    asked: PlanningOptions,
    configured: &std::collections::HashMap<String, Control>,
) -> Res<PlannerControls> {
    let fractional = plan.cycle_multiplier.is_some();
    let f = Factory { own_cycles: own_output_cycles(world, labels, b, plan, asked)?, world, labels, b, plan, cycle: plan.total_duration_ticks.to_decimal(), fractional, asked };
    // `alwaysEnabledInserters`: the inserters between the machines of a loop of machines
    let free = always_enabled(b);
    let mut inserters = Vec::new();
    let mut late = Vec::new();
    for (id, _) in &labels.inserters {
        if let Some(control) = configured.get(id) {
            inserters.push(control.clone());
            continue;
        }
        // an inserter the clock keeps off, before the output inserters: it serves only machines with no work
        if let Some(c) = unplanned.iter().find(|c| c.inserter == *id && c.kind == "off") {
            inserters.push(unplanned_clock(c)?);
            continue;
        }
        let a = f.inserter(id)?;
        // Terminal fluid feeders and inserters at a destroyed target move their planned hands and no more.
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
        if let Some(control) = configured.get(&pd.key) {
            drills.push(control.clone());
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
    if !f.plan.counts_destroyed() && f.plan.fluid_per_cycle.is_none() {
        return Ok(None);
    }
    let Some(t) = f.plan.transfers.iter().find(|t| t.entity == a.key) else { return Ok(None) };
    let into_target = f.plan.output_machines.contains(&a.sink);
    let from_fluid_producer = f.plan.fluid_per_cycle.is_some() && f.plan.output_machines.contains(&a.source);
    let from_results = f.plan.output_machines.iter().any(|key| f.b.machines.iter().any(|m| m.key == *key && m.target.as_ref() == Some(&a.source)));
    if !into_target && !from_fluid_producer && !from_results {
        return Ok(None);
    }
    let span_ticks = f.plan.ticks_of_cycles(t.total.denominator())?.to_decimal();
    Ok(Some(Node::SpanBudget { items: t.total.numerator() * t.items_per_count, span_ticks, exact_span: None, slack: 0.0, span: None, allowed: 0.0, start: relative_start }))
}

/// A game clock with its own indexed windows. Its duration has no trial exact pair.
pub(crate) fn unplanned_clock(c: &crate::plan::InserterClock) -> Res<Control> {
    let kind = config::clock_kind(c.modulus, &c.windows, None, 0).map_err(|e| format!("{}: {e}", c.inserter))?;
    Ok(Control { is_game_clock: true, looks_ahead: true, decider_build_order: None, kind })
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
        return Err(format!("{}: a planner control of a drill whose item {} is no ingredient of {key}", pd.key, crate::export::item_label_in_error(&serde_json::Value::Null, &pd.item)));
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
    let input = f.ingredient_input(machine, item);
    let clock = tree.push(f.clock(&[(1.0, 1.0)])?);
    let low = tree.push(Node::PutInBelow { machine, input, item, minus: (rate * time_to_transfer_minimum).ceil(), below: min * 4.0 });
    let base = tree.all_or_any(false, vec![clock, low]);
    let release = tree.push(Node::PutInAtLeast { machine, input, item, at_least: stop });
    Ok(tree.push(Node::Latched { latched: false, base, release }))
}

/// `fillsItsHandAfterItsWindow`: an output inserter moving one whole hand an output cycle, in the desync-preventing mode,
/// from a machine that is not slow, whose hand is over what the machine holds at its output block and whose rest takes
/// longer to make than the animation and the 4 ticks of its window
fn fills_its_hand_after_its_window(f: &Factory, a: &PlanInserter, t: &Transfer, mode: Mode, m: &PlanMachine, held: f64) -> Res<bool> {
    if f.output_cycle(m).hands(&t.total)? != Fraction::whole(1) {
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
    let late = fills_its_hand_after_its_window(f, a, t, mode, m, libm::fminimum(wm.output_stack_size, wm.ingredients_blocked_at))?;
    Ok((machine, late))
}

/// `feedsALateOutputHandOnItsLatch` of a belt- or chest-fed input of a terminal machine, with `fill_late_output_hands`: one planned
/// item, more of it in an output cycle than the machine takes in up to its automated insertion limit and one hand, and an
/// output inserter of that machine whose hand is filled late; never under a target that counts an item destroyed (the
/// core makes no exhaust plan)
fn feeds_a_late_output_hand_on_its_latch(f: &Factory, t: &Transfer, m: &PlanMachine) -> Res<bool> {
    if !f.asked.fill_late_output_hands || t.items.len() != 1 || f.plan.counts_destroyed() {
        return Ok(false);
    }
    let (name, count) = &t.items[0];
    let Some(k) = m.ingredients.iter().position(|(i, _)| i == name) else {
        if let Some(fuel) = only_fuel(m).filter(|fuel| fuel.item == *name) {
            return Err(format!("{}: the late output hand's check of {}, the fuel of {}, a burner (its fuel slot's limit, not ported)", t.entity, crate::export::item_label_in_error(&serde_json::Value::Null, &fuel.item), m.key));
        }
        return Ok(false);
    };
    if f.output_cycle(m).hands(count)?.to_decimal() * t.items_per_count <= m.limits[k] + t.items_per_count {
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
        let held = libm::fminimum(wm.output_stack_size, wm.ingredients_blocked_at);
        // plannedItemsAndNoMore: the planned hands of a span of ticks, with `slack`
        let hand = a.hand_for(m.main());
        let budget = |hands: f64, span_ticks: f64, slack: f64| Node::SpanBudget { items: hands * hand, span_ticks, exact_span: None, slack, span: None, allowed: 0.0, start: relative_start };
        if !f.fractional && fills_its_hand_after_its_window(f, a, t, mode, m, held)? {
            late.push(a.key.clone());
            if f.asked.fill_late_output_hands {
                // `fill_late_output_hands`: open the whole output cycle, held to its planned hand with no slack
                return Ok(tree.push(budget(1.0, f.output_cycle(m).ticks, 0.0)));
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
        let clock = tree.push(f.output_cycle_clock(m, &f.output_ranges(a, mi, m)?)?);
        // transferCountFromMachine: in the normal mode a hand ready at the source too (sourceIsGreaterThanStackSize)
        let by_clock = if mode == Mode::Normal {
            let (item, hand) = (f.world.machines[mi].output_item.ok_or("no item product")?, a.hand_for(m.main()));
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
        // plannedItemsAndNoMore, a hand of slack; none with `exact_output_hands`
        let slack = if f.asked.exact_output_hands { 0.0 } else { hand - 1.0 };
        let budget = tree.push(budget(t.total.numerator(), f.plan.ticks_of_cycles(t.total.denominator())?.to_decimal(), slack));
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
        // a machine that stops with less than a hand of a by-product fills the rest of the hand as it makes it, longer than
        // the window into a terminal machine
        let waits_for_a_hand = !a.items.contains(sm.main()) && sm.outputs.iter().any(|o| a.items.contains(&o.item) && o.blocked_at < a.hand_for(&o.item));
        let mut children = Vec::new();
        if !f.fractional && terminal && !fractional_items && !waits_for_a_hand {
            children.push(to_machine_window(f, a, mi, m, tree)?);
        }
        children.push(from_machine_to_machine(f, a, (si, sm), (mi, m), tree)?);
        return Ok(tree.all_or_any(true, children));
    }
    if let (true, Some((mi, m))) = (a.source.starts_with("belt:"), sink) {
        let transfer = f.transfer(a);
        if a.items.is_empty() && transfer.is_err() {
            // An idle pickup has no transfer to schedule. Leave it enabled like a pickup into a chest.
            return Ok(tree.push(Node::Fixed(true)));
        }
        // a belt into a machine: its window into a terminal machine, then the refill (the factory 222-266); the refill alone
        // where the input feeds a late output hand (`feedsALateOutputHandOnItsLatch`, with `belt_inputs_on_latch`)
        let t = transfer?;
        let terminal = f.plan.output_machines.contains(&m.key);
        let fractional_items = t.items.len() > 1 && t.items.iter().any(|(_, x)| x.denominator() > 1.0);
        let mut children = Vec::new();
        let on_latch = f.asked.belt_inputs_on_latch && feeds_a_late_output_hand_on_its_latch(f, t, m)?;
        if !f.fractional && terminal && !fractional_items && !on_latch {
            children.push(to_machine_window(f, a, mi, m, tree)?);
        }
        if f.plan.swings_overridden && terminal && fractional_items {
            return Ok(tree.push(Node::Fixed(true)));
        }
        children.push(from_belt_to_machine(f, a, t, mi, m, tree)?);
        return Ok(tree.all_or_any(true, children));
    }
    let sink_chest = f.labels.containers.iter().position(|(c, _)| *c == a.sink);
    if a.source.starts_with("belt:") && !a.items.is_empty()
        && sink_chest.is_some_and(|c| matches!(f.world.containers[c].kind, ContainerKind::Weight(_)))
    {
        // World construction gates this route to the recorded cargo pickup. The hand accepted
        // cargo eight ticks after enable and first picked up again at twelve.
        // Keep this pulse in sync with cargoWindows in unclocked-run.ts.
        let period = f.plan.ticks_of_cycles(f.plan.recipe_lcm)?;
        return Ok(tree.push(f.clock_on(period, &[(0.0, 7.0_f64.min(period.to_decimal() - 1.0))])?));
    }
    if let (Some((smi, sm)), Some(c)) = (f.machine(&a.source), sink_chest) {
        // fromMachineToChest: a latch set where the chest has room for a hand of the machine's main product and the
        // machine holds one, released where the chest is full for it (any storage: `Container::space_for`, `is_full_for`).
        // An inserter without the main product goes by its by-product, of which the machine may hold less than a hand
        let main = f.world.machines[smi].output_item.ok_or("no item product")?;
        let by_product = if a.items.is_empty() || a.items.contains(sm.main()) { None } else { sm.outputs.iter().find(|o| a.items.contains(&o.item)) };
        let (item, stack) = match by_product.and_then(|o| Some((f.world.items.iter().position(|i| *i == o.item)?, o))) {
            Some((item, o)) => (item, a.hand_for(&o.item).min(o.blocked_at)),
            None => (main, a.hand_for(sm.main())),
        };
        let base = tree.push(Node::ChestRoomAndHeld { container: c, machine: smi, item, stack });
        let release = tree.push(Node::ChestFullFor { container: c, item, trunk: false });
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
        let w = f.plan.ticks_of_cycles(d)?;
        return Ok(tree.push(f.clock_on(w, &ranges)?));
    }
    let source_chest = f.labels.containers.iter().position(|(c, _)| *c == a.source);
    if let (Some(c), Some(_)) = (source_chest, sink_chest) {
        // fromChestToChest: the source chest holds a hand of the inserter in all, its items summed. The sum can be all of one
        // item, and a small chest may never hold more than the smallest hand, so that one is enough. An infinity chest never
        // runs out, so its other takers change nothing
        let takers = f.b.inserters.iter().filter(|o| o.source == a.source);
        let every_hand: f64 = takers.clone().map(|o| o.stack_size).sum();
        if takers.count() == 1 || matches!(f.world.containers[c].kind, ContainerKind::Constant) {
            let smallest_hand = a.items.iter().map(|item| a.hand_for(item)).fold(a.stack_size, libm::fminimum);
            return Ok(tree.push(Node::ChestHoldsInAll { container: c, at_least: smallest_hand }));
        }
        // a chest that can run out keeps a full hand for each other taker, unless it has no room left for an item of this
        // inserter: a small chest, or one that other items fill, may never hold that many. A hand holds at most one stack
        // of the item, so a full slot of barrels is enough for a hand of 16
        let mut ways = vec![tree.push(Node::ChestHoldsInAll { container: c, at_least: every_hand })];
        for &item in f.labels.containers[c].1.iter().filter(|&&item| a.items.contains(&f.world.items[item])) {
            let full = tree.push(Node::ChestFullFor { container: c, item, trunk: true });
            let hand = tree.push(Node::ChestHoldsInAll { container: c, at_least: a.hand_for(&f.world.items[item]) });
            ways.push(tree.all_or_any(true, vec![full, hand]));
        }
        return Ok(tree.all_or_any(false, ways));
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
        if !a.items.contains(name) {
            continue;
        }
        let Some(sink) = f.sink_input(mi, m, name) else { continue };
        let (input, limit, below) = (sink.input, sink.limit, f.refill_below(m, &sink));
        let base = tree.push(Node::ChestFeeds { container: c, machine: mi, input, item, below });
        let release = tree.push(Node::ChestStops { container: c, machine: mi, input, item, limit });
        latches.push(tree.push(Node::Latched { latched: false, base, release }));
    }
    let chest = if latches.is_empty() { tree.push(Node::Fixed(false)) } else { tree.all_or_any(false, latches) };
    children.push(chest);
    Ok(tree.all_or_any(true, children))
}


pub(crate) fn kind(id: &str) -> &str {
    id.split(':').next().unwrap_or_default()
}

/// `alwaysEnabledInserters`: an inserter from a machine of a loop of machines (`loopInserters`) into a machine
pub fn always_enabled(b: &PlanBuild) -> Vec<String> {
    let between: Vec<(&str, &str)> = b.inserters.iter().filter(|a| kind(&a.source) == "machine" && kind(&a.sink) == "machine").map(|a| (a.source.as_str(), a.sink.as_str())).collect();
    let reaches = |from: &str, to: &str| -> bool {
        let (mut seen, mut queue) = (Vec::new(), vec![from]);
        while let Some(current) = queue.pop() {
            if current == to {
                return true;
            }
            if seen.contains(&current) {
                continue;
            }
            seen.push(current);
            queue.extend(between.iter().filter(|(s, _)| *s == current).map(|(_, t)| *t));
        }
        false
    };
    let loop_machines: Vec<&str> = between.iter().filter(|(s, t)| reaches(t, s)).flat_map(|(s, t)| [*s, *t]).collect();
    b.inserters.iter().filter(|a| loop_machines.contains(&a.source.as_str()) && kind(&a.sink) == "machine").map(|a| a.key.clone()).collect()
}

#[cfg(test)]
#[path = "float_clock_tests.rs"]
mod float_clock_tests;

#[cfg(test)]
#[path = "input_window_tests.rs"]
mod input_window_tests;

#[cfg(test)]
#[path = "carried_input_tests.rs"]
mod carried_input_tests;

#[cfg(test)]
#[path = "insertion_duration_tests.rs"]
mod insertion_duration_tests;
