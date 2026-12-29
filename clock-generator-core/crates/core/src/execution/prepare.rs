//! Build preparation, start state and backpressure fill.

use crate::belts::Stock;
use crate::config::{self, Config, Labels, RadiusTable};
use crate::keys;
use crate::plan;
use crate::world::{
    Base, ContainerKind, Control, Drop, Item, Leads, Pickup, Target, Transfers, World,
};
use crate::contracts::options::RunOptions;
use crate::contracts::request::Members;
use crate::world::inserter::use_control;
use super::by_product_wait;
use super::filled_silo::{self, SiloWatch};
use super::run::RunInput;
use super::outcome::BackpressureFill;

type Res<T> = Result<T, String>;

impl RunOptions {
    /// The World of a build of the run: in its taker order, its lanes at their start phases (`recordedBuildOf` 938-939).
    /// `planner`: a controlled build's AUTO inserters' controls (`config::world_of_in`)
    pub fn world_of(&self, build: &config::Build, data: &config::FactorioGameData, radius: &RadiusTable, controlled: bool, planner: &[(String, Control)]) -> Res<(World, config::Labels)> {
        self.world_on_window_cycle(build, data, radius, controlled, planner, None)
    }

    /// `window_cycle`: the run's, for a configured window without one of its own
    pub(super) fn world_on_window_cycle(&self, build: &config::Build, data: &config::FactorioGameData, radius: &RadiusTable, controlled: bool, planner: &[(String, Control)], window_cycle: Option<config::WindowCycle>) -> Res<(World, config::Labels)> {
        let exact = self.exact_window_cycle.map(|r| crate::fraction::Fraction::of(r.numerator, r.denominator)).transpose()?;
        let (mut world, labels) = config::world_on_period(build, data, radius, controlled, self.taker_order()?, planner, exact, window_cycle)?;
        config::seed_moving_phases(&mut world, &labels, &self.pickup_phases()?)?;
        Ok((world, labels))
    }
}

/// The planned build prepared and planned: the prepare step's ticks and the plan. A function of the config without its
/// controls (`world_of` makes the planned build without them; each world has one plan) and of the run options the
/// planned build reads (`fractional_swings`, `competing_takers_order`), so one a world and those options.
pub struct Prepared {
    /// None for a target that counts an item destroyed: its planned build is not prepared (unclocked-run.ts 787-791)
    pub ticks: Option<u64>,
    /// The ticks of the plan's second prepare on dead-end lanes, where it made one
    pub backpressure_ticks: Option<u64>,
    pub plan: plan::Plan,
    /// The prepared planned build itself, with the counters it was made with (a planning run goes on from it)
    pub planned: Option<(World, config::Labels)>,
    pub(crate) output_lines: crate::build::output_belt::OneCopyLines,
}

/// A planning history without warm-up begins with the game states last observed during preparation.
pub fn tracks_prepare_states(options: &RunOptions, members: &Members) -> bool {
    members.transitions && options.cold_start != Some(true) && options.factorio_states != Some(false)
        && (options.warmup_window_cycles == Some(0.0)
            || options.timeline_recording.as_ref().and_then(|timeline| timeline.member("settle_ticks").as_f64()) == Some(0.0))
}

/// The planned build prepared (`prepareBuild`) and planned, `tell` told where the prepare step starts and ends
pub(super) fn prepared_with(build: &config::Build, input: &RunInput, tell: &mut dyn FnMut(&str, &World)) -> Res<Prepared> {
    let (setpoint, mut overrides) = plan::targets_of(&input.config.setpoint, input.config.overrides.as_ref())?;
    overrides.equal_output_shares = input.options.equal_output_shares == Some(true);
    if setpoint.destroyed {
        // planned by arithmetic, with no crafts counted: the planned build is made with its counters (recordedBuildOf) and
        // not prepared (unclocked-run.ts 832-836); a planning run goes on from it as it was made
        let (mut planned, labels) = input.options.world_of(build, input.data, input.radius, false, &[])?;
        planned.leads = if input.options.pickup_leads()? { Some(Leads::of(&planned)) } else { None };
        planned.transfers = Some(Transfers::of(&planned));
        let plan = plan::destroyed_plan_of(&build.plan_build(), &setpoint, &overrides)?;
        return Ok(Prepared { ticks: None, backpressure_ticks: None, plan, planned: Some((planned, labels)), output_lines: Default::default() });
    }
    let (mut planned, labels) = input.options.world_of(build, input.data, input.radius, false, &[])?;
    // the counters of the recorded build (recordedBuildOf), on before the prepare: a planning run goes on from this build
    planned.leads = if input.options.pickup_leads()? { Some(Leads::of(&planned)) } else { None };
    planned.transfers = Some(Transfers::of(&planned));
    if tracks_prepare_states(input.options, &input.members) {
        planned.states = Some(crate::states::States::of(planned.inserters.len(), planned.machines.len(), planned.drills.len(), true));
    }
    prepare_controls(&mut planned)?;
    tell("prepare_start", &planned);
    let ticks = prepare_ticks(&mut planned, &labels, |_| {})?;
    tell("prepare_end", &planned);
    let crafts: Vec<i64> = planned.machines.iter().map(|m| m.crafts_done()).collect();
    let fractional_swings = input.options.fractional_swings == Some(true);
    let mut backpressure_ticks = None;
    let mut backpressure = || {
        let (ticks, crafts) = backpressure_prepare(input.config, input.data, input.radius, &mut *tell)?;
        backpressure_ticks = Some(ticks);
        Ok(crafts)
    };
    let plan_build = build.plan_build();
    if !fractional_swings && (overrides.terminal_swing_count.is_none() || input.options.internal_terminal_swing_count == Some(true)) {
        if let Some(wait) = input.options.output_swing_wait {
            overrides.output_swing_limit = crate::build::output_belt::swing_limit::output_swing_limit(input.config, &plan_build, &setpoint)
                .map(|limit| (limit, wait));
            overrides.internal_terminal_swing_count = overrides.output_swing_limit.is_some()
                && input.options.internal_terminal_swing_count == Some(true);
        }
    }
    let plan = plan::plan_of(&plan_build, &setpoint, &overrides, &crafts, fractional_swings, &mut backpressure)?;
    Ok(Prepared { ticks: Some(ticks), backpressure_ticks, plan, planned: Some((planned, labels)), output_lines: Default::default() })
}

/// `craftsWithBackpressure` (unclocked-run.ts 3024-3032): the config with every lane a dead end
/// (`withEveryLaneEnd`), its build from the config alone (`SimulationContext.fromConfig`, no run option) prepared; the
/// crafts of each machine
pub fn crafts_with_backpressure(config: &Config, data: &config::FactorioGameData, radius: &RadiusTable) -> Res<Vec<i64>> {
    Ok(backpressure_prepare(config, data, radius, &mut |_, _| {})?.1)
}

/// The second prepare of `craftsWithBackpressure`: its ticks and the crafts, `tell` told where it starts and ends
fn backpressure_prepare(config: &Config, data: &config::FactorioGameData, radius: &RadiusTable, tell: &mut dyn FnMut(&str, &World)) -> Res<(u64, Vec<i64>)> {
    let build = config::build_of_with_every_lane_dead_end(config, data)?;
    let (mut world, labels) = config::world_of_in(&build, data, radius, false, config::TakerOrder::of(None)?, &[])?;
    prepare_controls(&mut world)?;
    tell("prepare_start", &world);
    let ticks = prepare_ticks(&mut world, &labels, |_| {})?;
    tell("prepare_end", &world);
    Ok((ticks, world.machines.iter().map(|m| m.crafts_done()).collect()))
}

/// The prepare step alone on the build of the config (`SimulationContext.fromConfig`, no run option, then
/// `PrepareStep.execute`): what `validateConfig` (validate-config.ts) and, with every lane a dead end
/// (`withEveryLaneEnd(config, "dead_end")`), `craftsWithBackpressure` (unclocked-run.ts) read of it: the ticks it ran and
/// each machine's crafts, by machine id in the World's order (the registry's)
pub fn prepare_only(config: &Config, data: &config::FactorioGameData, radius: &RadiusTable, every_lane_dead_end: bool) -> Res<(u64, Vec<(String, i64)>)> {
    let build = if every_lane_dead_end { config::build_of_with_every_lane_dead_end(config, data)? } else { config::build_of(config, data)? };
    let (ticks, world, labels) = prepared_alone(&build, data, radius)?;
    Ok((ticks, crafts_by_id(&world, &labels)))
}

pub(super) fn prepared_alone(build: &config::Build, data: &config::FactorioGameData, radius: &RadiusTable) -> Res<(u64, World, Labels)> {
    let (mut world, labels) = config::world_of_in(build, data, radius, false, config::TakerOrder::of(None)?, &[])?;
    let ticks = prepare(&mut world, &labels)?;
    Ok((ticks, world, labels))
}

pub(super) fn crafts_by_id(world: &World, labels: &Labels) -> Vec<(String, i64)> {
    labels.machines.iter().cloned().zip(world.machines.iter().map(|m| m.crafts_done())).collect()
}

/// The planned build's preparation of a run's config, to be kept for every run of the same world
pub fn prepared(input: &RunInput) -> Res<Prepared> {
    prepared_with(&config::build_for_run(input.config, input.data)?, input, &mut |_, _| {})
}

/// `BACKPRESSURE_FILL_MAX_TICKS` (backpressure-fill-step.ts 30)
const FILL_MAX_TICKS: u64 = 100_000;

fn gcd(a: i64, b: i64) -> i64 {
    if b == 0 { a } else { gcd(b, a % b) }
}

/// `heldOffByTheClock` (unclocked-run.ts 1060-1073), by the World's inserter: the inserters of a loop of machines
/// (`loopInserters`), and an inserter of the config on a CLOCKED override but one on a clock of its own (`own_clock`, of
/// `unplannedInserterClocks` with no crafting shares: `own`, its ids).
/// In a run of the copies (`all`: the config with its later copies) the loop inserters are those of every copy, and an
/// inserter is held off where the set holds its twin (`twinOf`, BackpressureFillStep 113-116). Returns the flags by the
/// World's inserter and the set's size (the report's `held_off`).
pub(super) fn held_off(config: &Config, all: &Config, labels: &config::Labels, own: &[String]) -> (Vec<bool>, usize) {
    let id_of = |k: usize, c: &config::InserterConfig| format!("inserter:{}", c.id.unwrap_or(k as u64 + 1));
    let mut held: Vec<String> = config
        .inserters
        .iter()
        .enumerate()
        .filter(|(_, c)| c.overrides.as_ref().and_then(|o| o.enable_control.as_ref()).is_some_and(|e| e.mode == "CLOCKED"))
        .map(|(k, c)| id_of(k, c))
        .filter(|id| !own.contains(id))
        .collect();
    // loopInserters (over the registry: every copy's): between two machines, its sink reaching its source by inserters
    // from machine to machine
    let between: Vec<(usize, u64, u64)> = all
        .inserters
        .iter()
        .enumerate()
        .filter(|(_, c)| c.source.kind == "machine" && c.sink.kind == "machine")
        .map(|(k, c)| (k, c.source.id, c.sink.id))
        .collect();
    let reaches = |from: u64, to: u64| -> bool {
        let (mut seen, mut queue) = (Vec::new(), vec![from]);
        while let Some(current) = queue.pop() {
            if current == to {
                return true;
            }
            if seen.contains(&current) {
                continue;
            }
            seen.push(current);
            queue.extend(between.iter().filter(|(_, s, _)| *s == current).map(|(_, _, t)| *t));
        }
        false
    };
    for &(k, source, sink) in &between {
        let id = id_of(k, &all.inserters[k]);
        if reaches(sink, source) && !held.contains(&id) {
            held.push(id);
        }
    }
    // the drills of the config on a CLOCKED override (unclocked-run.ts 1053-1055)
    for d in config.drills.iter().flat_map(|d| &d.configs) {
        let id = format!("drill:{}", d.id);
        if d.overrides.as_ref().and_then(|o| o.enable_control.as_ref()).is_some_and(|e| e.mode == "CLOCKED") && !held.contains(&id) {
            held.push(id);
        }
    }
    // by the World's inserter, then by its drill
    let flags = labels.inserters.iter().map(|(id, _)| id).chain(&labels.drills).map(|id| held.contains(&crate::copies::twin_of(id))).collect();
    (flags, held.len())
}

/// `lanePhaseTicks` (backpressure-fill-step.ts 75-85): the lcm of the phase ticks of every moving stock a hand reaches
pub(crate) fn lane_phase_ticks(world: &World) -> i64 {
    let mut ticks = 1;
    for ins in &world.inserters {
        let Pickup::Belt { stocks, .. } = &ins.pickup else { continue };
        for &s in stocks {
            if let Stock::Moving { speed, .. } = world.belts.stocks[s] {
                let phase = 64 / gcd(64, speed as i64);
                ticks = ticks / gcd(ticks, phase) * phase;
            }
        }
    }
    ticks
}

/// `BackpressureFillStep.fill` (backpressure-fill-step.ts 110-155): every inserter never (held off) or always, as a swap
/// before the first World; Brent's cycle search on the fill key; then on to the lane phase (and `aligned_to`). Returns
/// (ticks, period, phase ticks).
pub(crate) fn fill(world: &mut World, labels: &Labels, held: &[bool], aligned_to: i64) -> Res<BackpressureFill> {
    let n = world.inserters.len();
    for (ins, &h) in world.inserters.iter_mut().zip(held) {
        use_control(ins, if h { Control::never() } else { Control::always() }, true);
    }
    for (drill, &h) in world.drills.iter_mut().zip(&held[n..]) {
        drill.use_control(if h { Control::never() } else { Control::always() });
    }
    world.controls_changed();
    let (mut tortoise, mut hare) = Default::default();
    keys::key_into(world, true, &mut tortoise)?;
    let (mut power, mut lambda, mut ticks) = (1u64, 0u64, 0u64);
    let mut final_checkpoint = None;
    let period = loop {
        if ticks >= FILL_MAX_TICKS {
            let last = keys::fill_components(world)?;
            let previous = final_checkpoint.ok_or("fill cap without its Brent checkpoint")?;
            let ids = labels.belts.iter().map(String::as_str)
                .chain(labels.containers.iter().map(|(id, _)| id.as_str()))
                .chain(labels.machines.iter().map(String::as_str))
                .chain(labels.inserters.iter().map(|(id, _)| id.as_str()))
                .chain(labels.drills.iter().map(String::as_str)).chain(["scheduling"]);
            let changing = ids.zip(last.iter().zip(&previous))
                .filter_map(|(id, (now, then))| (now != then).then(|| id.to_owned())).collect();
            return Ok(BackpressureFill::Cap { ticks, changing });
        }
        crate::step(world)?;
        ticks += 1;
        lambda += 1;
        let same = {
            keys::key_into(world, true, &mut hare)?;
            hare == tortoise
        };
        if same {
            break lambda;
        }
        if lambda == power {
            std::mem::swap(&mut tortoise, &mut hare);
            power *= 2;
            lambda = 0;
            if ticks + power >= FILL_MAX_TICKS {
                final_checkpoint = Some(keys::fill_components(world)?);
            }
        }
    };
    let lanes = lane_phase_ticks(world);
    let every = lanes / gcd(lanes, aligned_to) * aligned_to;
    let mut phase_ticks = 0;
    while world.tick % every != 0 {
        crate::step(world)?;
        ticks += 1;
        phase_ticks += 1;
    }
    Ok(BackpressureFill::Repeat { ticks, period, phase_ticks })
}

/// A whole clock run (`simulateBuild`, unclocked-run.ts 780-890) from a cold start, with the fill where the run asks
/// for it: the planned build is prepared and planned, the cold build fills, warms up until its state repeats, runs its
/// span, and the output is checked. What is not ported is refused by name.
/// The refusals the config and the options decide before any tick, of the run or of a member asked for (the caller then
/// makes the run elsewhere, so the core does not simulate a run whose answer it would refuse): a copies run's options;
/// a stock detail that is not ported; the final history of a destroyed target with an inserter left always enabled.
/// `build` is the run's config's, where the caller has it.
/// Called by `clock_run` before its prepare, and by a caller that prepares first (`codec::Session::run`)
/// before that.
/// The start a run names (`setUpTheStart` after the output machines are emptied, unclocked-run.ts 1160-1198), on the planned
/// build: each named machine's items (where it keeps each ingredient), its bars where given and nothing pending, then every
/// hand emptied; each named container's items taken or put in to the count; each named hand filled. A machine or inserter
/// the build does not have is passed over, as TypeScript does; a container it does not have, or an item it has no index for,
/// is refused.
pub(super) fn set_up_the_named_start(world: &mut World, labels: &config::Labels, o: &RunOptions) -> Res<()> {
    fn number(quantity: f64, at: &str) -> Res<f64> {
        if quantity < 0.0 {
            return Err(format!("{at}: {quantity}, a negative amount (TypeScript throws)"));
        }
        Ok(quantity)
    }
    let item_of = |world: &World, item: &crate::ItemRef, at: &str| world.items.iter().position(|i| i == item)
        .ok_or_else(|| format!("{at}: the World has no index for {}", crate::export::item_label_in_error(&serde_json::Value::Null, item)));
    if let Some(stock) = &o.start_stock {
        for (id, start) in stock {
            let Some(m) = labels.machines.iter().position(|l| l == id) else { continue };
            let at = format!("start_stock.{id}");
            for entry in &start.items {
                let item = item_of(world, &entry.item, &at)?;
                let quantity = number(entry.quantity, &at)?;
                let machine = &mut world.machines[m];
                match machine.ingredient_inventory(item) {
                    crate::world::InvKind::SelfIngredients => machine.self_inventory.set(item, quantity),
                    crate::world::InvKind::Inventory => machine.inventory.set(item, quantity),
                }
            }
            let machine = &mut world.machines[m];
            machine.drop_held_craft();
            if let Some(progress) = start.crafting_progress {
                // `craftingProgress.progress`'s setter: the recipe seconds times the fraction
                machine.seconds = progress * machine.recipe_seconds;
            }
            if let Some(progress) = start.bonus_progress {
                machine.bonus_progress = progress;
            }
        }
        for inserter in world.inserters.iter_mut() {
            if let Some((item, quantity)) = inserter.held.take() {
                inserter.inventory.remove(item, quantity);
            }
        }
    }
    if let Some(containers) = &o.start_containers {
        for (id, items) in containers {
            let at = format!("start_containers.{id}");
            let c = labels.containers.iter().position(|(c, _)| c == id).ok_or(format!("{id} is not a container of the build (TypeScript asserts)"))?;
            for entry in items {
                let item = item_of(world, &entry.item, &at)?;
                let quantity = number(entry.quantity, &at)?;
                let container = &mut world.containers[c];
                let held = container.current_quantity(item);
                if held > quantity {
                    container.take(item, held - quantity)?;
                } else if held < quantity {
                    // the count is the trunk's: the own slots of a car or a tank start empty
                    container.insert_in_trunk(item, quantity - held)?;
                }
                world.container_changed(c);
            }
        }
    }
    if let Some(hands) = &o.start_hands {
        for (id, hand) in hands {
            let Some(k) = labels.inserters.iter().position(|(l, _)| l == id) else { continue };
            let at = format!("start_hands.{id}");
            // a hand of no items (or fewer) is passed over, as TypeScript does
            let quantity = hand.quantity;
            if quantity <= 0.0 {
                continue;
            }
            let item = item_of(world, &hand.item, &at)?;
            let inserter = &mut world.inserters[k];
            inserter.held = Some((item, quantity));
            inserter.inventory.add(item, quantity);
        }
    }
    Ok(())
}

/// `PrepareStep.build`'s control of one inserter (prepare-step.ts 107-160, inserter-interceptor.ts)
fn prepare_control_of(world: &World, k: usize) -> Res<Control> {
    let ins = &world.inserters[k];
    let is_source = |c: usize| world.inserters.iter().any(|o| matches!(o.pickup, Pickup::Container { container, .. } if container == c));
    let intercepted = match ins.drop {
        Drop::Machine { .. } => true,
        Drop::Container { container } => is_source(container),
        Drop::Belt { .. } => false,
    };
    if intercepted {
        // WaitUntilSourceIsOutputBlockedInterceptor
        return Ok(match (&ins.pickup, &ins.drop) {
            (Pickup::Machine { machine, .. }, Drop::Machine { .. } | Drop::Container { .. }) => Control::latch(Base::OutputFull(*machine)),
            (Pickup::Container { container, .. }, Drop::Machine { machine, .. }) => match &world.containers[*container].kind {
                ContainerKind::Constant => Control::always(),
                ContainerKind::Single { .. } => Control::latch(Base::Full(*container)),
                // a mixed chest nothing fills gives what it starts with
                ContainerKind::Slots { put_in, .. } if put_in.is_empty() => Control::always(),
                // full of each item taken: the hand's carried items (`filtered_items`), else the chest's items the sink
                // machine takes
                ContainerKind::Slots { gives, .. } => {
                    let items = if !ins.items.is_empty() {
                        ins.items.clone()
                    } else {
                        let inputs = &world.machines[*machine].inputs;
                        gives.iter().copied().filter(|item| inputs.iter().any(|v| v.item == *item)).collect()
                    };
                    Control::latch(Base::FullOf { container: *container, items })
                }
                // a rocket silo is a chest of mixed items (`ContainerStorage.isMixed`), as the slot chest above
                ContainerKind::Weight(w) if w.put_in.is_empty() => Control::always(),
                ContainerKind::Weight(w) => {
                    let items = if !ins.items.is_empty() {
                        ins.items.clone()
                    } else {
                        let inputs = &world.machines[*machine].inputs;
                        w.gives.iter().copied().filter(|item| inputs.iter().any(|v| v.item == *item)).collect()
                    };
                    Control::latch(Base::FullOf { container: *container, items })
                }
            },
            _ => Control::always(),
        });
    }
    // a direct placer's results its target does not take leave while the target fills
    if let Pickup::Machine { machine, .. } = ins.pickup {
        if let Some(Target::Machine { machine: target, .. }) = &world.machines[machine].target {
            let inputs = &world.machines[*target].inputs;
            if !ins.items.is_empty() && ins.items.iter().all(|item| !inputs.iter().any(|v| v.item == *item)) {
                return Ok(Control::always());
            }
        }
    }
    Ok(Control::never())
}

/// The ticks `PrepareStep.execute` runs past this
const PREPARE_TICK_LIMIT: i64 = 1_000_000;

/// `PrepareStep` (prepare-step.ts): every inserter on the preparation's control (drills keep theirs), then ticks until
/// every machine is output full (`Machine::output_is_full`) and every buffer chest that a hand fills and a hand empties
/// is full. Returns the ticks run. Made on a World before its first tick (`SimulationContext.fromConfig`).
pub fn prepare(world: &mut World, labels: &Labels) -> Res<u64> {
    prepare_controls(world)?;
    prepare_ticks(world, labels, |_| {})
}

/// `PrepareStep.build`: the control swap of the preparation (`useControls`, before the first World)
pub fn prepare_controls(world: &mut World) -> Res<()> {
    let controls = (0..world.inserters.len()).map(|k| prepare_control_of(world, k)).collect::<Res<Vec<_>>>()?;
    for (ins, control) in world.inserters.iter_mut().zip(controls) {
        use_control(ins, control, true);
    }
    world.controls_changed();
    Ok(())
}

/// The looping ingredients of each machine (machine.looping_ingredients): (machine, item, its automated insertion limit,
/// its stack). Read on a world before its first tick, where `forMachine` has seeded exactly these in the self inventory
pub fn looping_of(world: &World) -> Vec<(usize, Item, f64, f64)> {
    let mut looping = Vec::new();
    for (mi, m) in world.machines.iter().enumerate() {
        for &(item, _) in &m.self_inventory.records {
            let limit = m.inputs.iter().find(|v| v.item == item).map_or(0.0, |v| v.limit);
            let stack = m.results.iter().find(|(i, _)| *i == item).map_or(0.0, |(_, s)| *s);
            looping.push((mi, item, limit, stack));
        }
    }
    looping
}

/// `kickStartLoopingRecipes` (cold-start.ts 24-31): every looping ingredient set to `kickStartTaken`, the asked items
/// at most the larger of its stack and its limit, + 64 (`directMachineStop`)
pub(super) fn kick_start(world: &mut World, looping: &[(usize, Item, f64, f64)], asked: f64) {
    for &(mi, item, limit, stack) in looping {
        world.machines[mi].self_inventory.set(item, libm::fminimum(asked, libm::fmaximum(stack, limit) + 64.0));
    }
}

/// `DEFAULT_KICK_START_ITEMS`, else the config's `overrides.kick_start_items`
pub(super) fn kick_start_items(config: &Config) -> Res<f64> {
    match config.overrides.as_ref().and_then(|o| o.get("kick_start_items")) {
        None => Ok(200.0),
        Some(v) => v.as_f64().ok_or(format!("overrides.kick_start_items {v}")),
    }
}

/// A negative kick start where a recipe loops: TypeScript's inventory throws (Cannot set negative amount); refused by name
pub(super) fn kick_start_allowed(looping: &[(usize, Item, f64, f64)], asked: f64) -> Res<()> {
    if !looping.is_empty() && !(asked >= 0.0) {
        return Err(format!("overrides.kick_start_items {asked}: a negative kick start (Cannot set negative amount)"));
    }
    Ok(())
}

/// `PrepareStep.execute`, `after_tick` told after every tick (a reader: the proof's record). Before each tick a
/// machine low on a looping ingredient is topped up to its limit (`kickStartLoopingRecipes` of prepare-step.ts). Refused as
/// soon as it is proven that what fills a rocket silo keeps a machine from its item for ever (`SiloWatch`). Where a machine
/// waits for ever for a by-product, its maker is emptied of its main product until nobody waits (`ByProductWait`)
pub fn prepare_ticks(world: &mut World, labels: &Labels, mut after_tick: impl FnMut(&World)) -> Res<u64> {
    let looping = looping_of(world);
    // ContainerStorage.isFinite, with an inserter taking from it and one dropping into it
    let buffers: Vec<usize> = (0..world.containers.len())
        .filter(|&c| !matches!(world.containers[c].kind, ContainerKind::Constant))
        .filter(|&c| world.inserters.iter().any(|o| matches!(o.pickup, Pickup::Container { container, .. } if container == c)))
        .filter(|&c| world.inserters.iter().any(|o| matches!(o.drop, Drop::Container { container } if container == c)))
        .collect();
    let start = world.tick;
    let mut watch = SiloWatch::default();
    let mut by_products = by_product_wait::ByProductWait::of(world, &buffers);
    let mut limit = PREPARE_TICK_LIMIT;
    loop {
        for &(mi, item, limit, _) in &looping {
            if world.machines[mi].self_inventory.get(item) < limit {
                world.machines[mi].self_inventory.set(item, limit);
            }
        }
        crate::step(world)?;
        after_tick(world);
        if world.machines.iter().any(|m| m.output_item.is_some() && !m.output_is_full()) {
            if let Some(found) = watch.stuck(world)? {
                return Err(filled_silo::refusal(world, labels, found));
            }
        } else if buffers.iter().any(|&c| !world.containers[c].is_full()) {
            watch = SiloWatch::default();
        } else {
            return Ok((world.tick - start) as u64);
        }
        let at_limit = world.tick > limit;
        if let Some(by_products) = &mut by_products {
            if by_products.go_on(world, labels, at_limit)? {
                limit = world.tick + PREPARE_TICK_LIMIT;
                continue;
            }
        }
        if at_limit {
            return Err(by_products.and_then(|it| it.refusal)
                .unwrap_or_else(|| "Simulation exceeded 1,000,000 ticks without reaching ready state".into()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_negative_kick_start_is_refused_only_where_a_recipe_loops() {
        assert!(kick_start_allowed(&[], -1.0).is_ok());
        assert!(kick_start_allowed(&[(0, 0, 10.0, 50.0)], 200.0).is_ok());
        assert!(kick_start_allowed(&[(0, 0, 10.0, 50.0)], -1.0).is_err_and(|e| e.contains("Cannot set negative amount")));
        assert!(kick_start_allowed(&[(0, 0, 10.0, 50.0)], f64::NAN).is_err());
    }

    /// Bioflux from a chest, and the eggs through a chest that another inserter empties, so the first egg hand waits on
    /// the spawner's latch and the second is off until the chest is full
    #[test]
    fn a_world_with_a_spawner_reaches_the_end_of_the_preparation() {
        let config = config::config_of_value(serde_json::json!({
            "setpoint": {"item": {"name": "biter-egg", "quality": "normal"}, "items_per_second": 0.5, "copies": 1},
            "machines": [{"id": 1, "recipe": {"name": "biter-egg", "quality": "normal"}, "prototype": "captive-biter-spawner", "crafting_speed": 1, "productivity": 0}],
            "belts": [],
            "chests": [
                {"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": {"name": "bioflux", "quality": "normal"}, "request_count": 50}]},
                {"id": 2, "type": "buffer-chest", "storage_size": 1, "item_filter": {"name": "biter-egg", "quality": "normal"}},
                {"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}
            ],
            "inserters": [
                {"id": 1, "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 1},
                {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 2}, "stack_size": 5},
                {"id": 3, "source": {"type": "chest", "id": 2}, "sink": {"type": "chest", "id": 3}, "stack_size": 5}
            ]
        })).unwrap();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let (_, crafts) = prepare_only(&config, &data, &RadiusTable::builtin(), false).unwrap();
        // two stacks of 100 eggs, one in the chest and one in the spawner, at 5 a craft
        assert!(crafts[0].1 >= 40, "{crafts:?}");
    }

    /// Gear wheels from a car whose trunk is one slot, filled from a chest of plates and coal. The preparation ends when the
    /// trunk is full, whether the hand can bring the coal of the fuel slot (a free slot) or not (a slot for plates)
    #[test]
    fn a_fuel_slot_that_stays_empty_does_not_hold_up_the_preparation() {
        let named = |name: &str| serde_json::json!({"name": name, "quality": "normal"});
        let end = |kind: &str, id: u32| serde_json::json!({"type": kind, "id": id});
        let ticks = |second: &str, plates_only: bool| {
            let slot_filters: Vec<_> = (1..=80).filter(|&slot| slot > 1 || plates_only)
                .map(|slot| if slot == 1 { serde_json::json!({"slot": 1, "item": named("iron-plate")}) } else { serde_json::json!({"slot": slot, "blocked": true}) }).collect();
            let config = config::config_of_value(serde_json::json!({
                "setpoint": {"item": named("iron-gear-wheel"), "items_per_second": 1, "copies": 1},
                "machines": [{"id": 1, "recipe": named("iron-gear-wheel"), "crafting_speed": 1, "productivity": 0}],
                "belts": [],
                "chests": [
                    {"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": named("iron-plate"), "request_count": 100}, {"item_name": named(second), "request_count": 100}]},
                    {"id": 2, "type": "car", "slot_filters": slot_filters},
                    {"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}
                ],
                "inserters": [
                    {"id": 1, "source": end("chest", 1), "sink": end("chest", 2), "stack_size": 4},
                    {"id": 2, "source": end("chest", 2), "sink": end("machine", 1), "stack_size": 4},
                    {"id": 3, "source": end("machine", 1), "sink": end("chest", 3), "stack_size": 4}
                ]
            })).unwrap();
            let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
            prepare_only(&config, &data, &RadiusTable::builtin(), false).map(|(ticks, _)| ticks as u64)
        };
        assert_eq!(ticks("coal", true).unwrap(), ticks("copper-plate", true).unwrap());
        assert!(ticks("coal", false).is_ok());
    }

    /// Machine 1 is full of jelly after 16 crafts, which make a third of a seed. A furnace burns seeds, from an infinity chest or
    /// from machine 1 alone
    #[test]
    fn a_machine_full_of_its_main_product_is_emptied_only_for_one_that_waits_for_its_by_product() {
        let named = |name: &str| serde_json::json!({"name": name, "quality": "normal"});
        let end = |kind: &str, id: u32| serde_json::json!({"type": kind, "id": id});
        let prepared = |seeds_from: serde_json::Value| {
            let gives: Vec<_> = ["jellynut", "nutrients", "iron-ore", "jellynut-seed"].map(|it| serde_json::json!({"item_name": named(it), "request_count": 200})).into();
            let config = config::config_of_value(serde_json::json!({
                "setpoint": {"item": named("iron-plate"), "items_per_second": 0.05, "copies": 1}, "belts": [],
                "machines": [
                    {"id": 1, "recipe": named("jellynut-processing"), "prototype": "biochamber", "fuel": named("nutrients"), "crafting_speed": 2, "productivity": 0},
                    {"id": 2, "recipe": named("iron-plate"), "prototype": "steel-furnace", "fuel": named("jellynut-seed"), "crafting_speed": 2, "productivity": 0}
                ],
                "chests": [{"id": 1, "type": "infinity-chest", "item_filter": gives}, {"id": 2, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
                "inserters": [
                    {"id": 1, "source": end("chest", 1), "sink": end("machine", 1), "stack_size": 16, "filters": [named("jellynut")]},
                    {"id": 2, "source": end("chest", 1), "sink": end("machine", 1), "stack_size": 16, "filters": [named("nutrients")]},
                    {"id": 3, "source": end("machine", 1), "sink": end("chest", 2), "stack_size": 16, "filters": [named("jelly")]},
                    {"id": 4, "source": seeds_from, "sink": end("machine", 2), "stack_size": 16, "filters": [named("jellynut-seed")]},
                    {"id": 5, "source": end("chest", 1), "sink": end("machine", 2), "stack_size": 16, "filters": [named("iron-ore")]},
                    {"id": 6, "source": end("machine", 2), "sink": end("chest", 2), "stack_size": 16, "filters": [named("iron-plate")]}
                ]
            })).unwrap();
            let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
            prepare_only(&config, &data, &RadiusTable::builtin(), false)
        };
        let crafts = |of_first, of_second| vec![("machine:1".to_string(), of_first), ("machine:2".to_string(), of_second)];
        assert_eq!(prepared(end("chest", 1)), Ok((9703, crafts(16, 101))));
        // the crafts whose jelly was taken away do not count
        let (_, made) = prepared(end("machine", 1)).unwrap();
        assert_eq!(made, crafts(16, 101));
    }
}
