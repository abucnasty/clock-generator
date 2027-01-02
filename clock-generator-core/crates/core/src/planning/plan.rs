//! The plan of a clock run for a target that counts an item made (plan/unclocked-run.ts `planOutputCycle`,
//! `transferPlanOf`; sequence/cycle/output-cycle.ts `createMadePlan`; planner/balance.ts `balanceMade`): what every
//! inserter moves a cycle, the cycle's ticks and the lcm of the window cycle. Made from the config's entities
//! (`PlanBuild`) and the crafts of the prepared World, not from traits, facts and graph: the balance reads of the graph
//! only each inserter's edges (one per carried item, in the config's order) and each placer's, and of a machine its
//! results' amounts a craft and its ingredients. Every Fraction operation is the TypeScript's (fraction.rs).
#![forbid(unsafe_code)]

pub use crate::fraction::Fraction;
use crate::fraction::lcm;
use crate::contracts::config::SetpointConfig;
use crate::export::item_label_in_error;
use crate::{ItemRef, RecipeRef};
use serde_json::Value;

#[path = "output_shares.rs"]
pub(crate) mod output_shares;
#[path = "capped_shares.rs"]
mod capped_shares;
use capped_shares::Shares;
#[path = "by_product_short.rs"]
mod by_product_short;
#[path = "unused_machines.rs"]
mod unused_machines;
pub use unused_machines::UnusedMachine;

type Res<T> = Result<T, String>;

pub struct PlanOutput {
    pub item: ItemRef,
    /// `yieldOf`: the amount a roll, its chance, the extra count fraction
    pub amount: f64,
    pub chance: f64,
    pub extra: f64,
    /// `expectedAmount`
    pub expected: f64,
    /// `amountIgnoredByProductivity`
    pub ignored: f64,
    pub stack: Option<f64>,
    /// `OutputBlock.ingredients_blocked_at`: from this much of it in the output the machine takes no ingredients
    pub blocked_at: f64,
}

pub struct PlanMachine {
    pub key: String,
    pub recipe: RecipeRef,
    pub productivity: f64,
    pub crafting_speed: f64,
    pub energy_required: f64,
    /// Item ingredients (name, amount) in the recipe's order
    pub ingredients: Vec<(ItemRef, f64)>,
    /// Each ingredient's automated insertion limit, in the same order (`AutomatedInsertionLimit.fromIngredient`)
    pub limits: Vec<f64>,
    /// The main product first
    pub outputs: Vec<PlanOutput>,
    /// `metadata.places_results`: the prototype places its results itself
    pub places_results: bool,
    /// The machine or the chest it places its results into ("machine:N", "chest:N")
    pub target: Option<String>,
    /// A burner's fuel
    pub fuel: Option<PlanFuel>,
}

/// A burner machine's fuel (traits/energy.ts `BurnedFuel`): its item, the items a craft burns (`per_craft`), the items a
/// tick burns (`per_tick`, a double) and the fuel slot's automated insertion limit (`slot_limit`)
pub struct PlanFuel {
    pub item: ItemRef,
    pub per_craft: f64,
    pub per_tick: f64,
    pub slot_limit: f64,
}

pub struct PlanInserter {
    pub key: String,
    /// "machine:N", "chest:N" or "belt:N"
    pub source: String,
    pub sink: String,
    /// An upstream filler and item that can reach this pickup through splitters.
    pub splitter_feeds: Vec<(String, ItemRef)>,
    pub items: Vec<ItemRef>,
    pub hands: Vec<f64>,
    pub stack_size: f64,
    pub swing_ticks: f64,
    /// Its animation (inserter-animation.ts): pickup and drop ticks; `total` is pickup + drop + 2 rotations
    pub pickup_ticks: f64,
    pub drop_ticks: Res<f64>,
    /// The config sets its control to ALWAYS (`alwaysEnabledByConfig`)
    pub always_by_config: bool,
    /// The config sets its control, to ALWAYS or to windows of its own
    pub set_by_config: bool,
    /// The config gives it enable windows (`clockedByConfig`)
    pub clocked_by_config: bool,
    /// The prototype's `wait_for_full_hand`: it swings no part hand
    pub waits_for_full_hand: bool,
}

/// The entities of a config in the registry's order (inserters in the config's list order)
pub struct PlanBuild {
    pub(crate) fluid_layout: Option<std::sync::Arc<crate::fluid::pacing::Layout>>,
    pub machines: Vec<PlanMachine>,
    pub inserters: Vec<PlanInserter>,
    /// Chests that are finite (`Chest.isFinite`: every chest but an infinity chest)
    pub finite_chests: Vec<String>,
    /// The items that each infinity chest gives
    pub infinity_gives: Vec<(String, Vec<ItemRef>)>,
    /// Each slot chest (car, tank, cargo wagon) with its slots' measure (`containerMeasureOf`)
    pub slot_chests: Vec<SlotMeasure>,
    /// Each belt's lanes: item and stated dead end
    pub belt_lanes: Vec<(String, Vec<(Option<ItemRef>, Option<bool>)>)>,
    /// Each belt's lanes: item and stack size (`lane.stack_size`)
    pub belt_lane_stacks: Vec<(String, Vec<(Option<ItemRef>, f64)>)>,
    /// Each belt's listed lanes: item and `consumption_per_second` (an export lane's; `lane.export_per_second`)
    pub belt_lane_exports: Vec<(String, Vec<(Option<ItemRef>, Option<f64>)>)>,
    /// The mining drills, in the config's order (the graph's drill nodes)
    pub drills: Vec<PlanDrill>,
    /// The setpoint's item, but for one that counts an item destroyed
    pub made_target: Option<ItemRef>,
}

/// A slot chest's measure (exhaust.ts `containerMeasureOf`, "slots"): its free slots (the capacity) and each item's own
/// slots (filtered to it); an item's count takes `max(0, ceil(count / stack) - own)` of the free slots
pub struct SlotMeasure {
    pub key: String,
    pub free: f64,
    pub own: Vec<(ItemRef, f64)>,
}

impl SlotMeasure {
    fn own(&self, item: &ItemRef) -> f64 {
        self.own.iter().find(|(i, _)| i == item).map_or(0.0, |(_, n)| *n)
    }
}

/// A mining drill as the plan reads it: one placement edge of its item into its target.
pub struct PlanDrill {
    pub key: String,
    pub item: ItemRef,
    pub target: String,
    /// `production_rate.amount_per_tick.toDecimal()` (mining-drill.ts `fromCraftingRate` over the crafting rate's amount a
    /// second, a double, with the drill's productivity): what `forDrill` reads, not the Mining step
    pub out_per_tick: f64,
}

/// `DRILL_PLAN_UNIT` (balance.ts): the unit in which the plan counts a drill's items
pub const DRILL_PLAN_UNIT: f64 = 16.0;

impl PlanInserter {
    /// handSizeFor: the hand of a carried item, else the configured one
    pub(crate) fn hand_for(&self, item: &ItemRef) -> f64 {
        self.items.iter().position(|i| i == item).map(|k| self.hands[k]).unwrap_or(self.stack_size)
    }
    fn carries(&self, item: &ItemRef) -> bool {
        self.items.iter().any(|i| i == item)
    }
}

impl PlanMachine {
    pub(crate) fn main(&self) -> &ItemRef {
        &self.outputs[0].item
    }
    pub(crate) fn takes(&self, item: &ItemRef) -> bool {
        self.ingredients.iter().any(|(i, _)| i == item)
    }
}

fn parse(x: f64) -> Res<Fraction> {
    Fraction::parse(x)
}

/// amountPerCraftOf: fraction(expected - ignored) * (1 + fraction(productivity) / 100) + fraction(ignored)
pub(crate) fn per_craft(o: &PlanOutput, productivity: f64) -> Res<Fraction> {
    let bonus = parse(1.0)?.add(&parse(productivity)?.div(&parse(100.0)?)?)?;
    parse(o.expected - o.ignored)?.mul(&bonus)?.add(&parse(o.ignored)?)
}

/// What a transfer is a cycle (EntityTransferCount, BalancedTransfer)
#[derive(Clone, Debug)]
pub struct Transfer {
    pub entity: String,
    pub items: Vec<(ItemRef, Fraction)>,
    pub total: Fraction,
    pub needed: Option<Fraction>,
    /// The items of one count: an inserter's hand of the first item it carries; `DRILL_PLAN_UNIT` for a drill
    pub items_per_count: f64,
}

/// An unplanned inserter's clock (unplanned-inserter-clock.ts InserterClock)
#[derive(Clone, Debug, PartialEq)]
pub struct InserterClock {
    pub inserter: String,
    pub kind: &'static str,
    pub modulus: f64,
    pub own_clock: bool,
    /// Every window (start, end) within the first `modulus` ticks: several only for a by-product no divisor fits
    pub windows: Vec<(f64, f64)>,
}

pub struct Plan {
    pub(crate) fluid_pacing: Option<crate::fluid::pacing::Pacing>,
    pub output_machines: Vec<String>,
    pub output_inserters: Vec<String>,
    pub all_output_inserters: Vec<String>,
    pub transfers: Vec<Transfer>,
    /// Fluid paid by one base craft at every selected machine, with productivity averaged over its payouts.
    pub fluid_per_cycle: Option<Fraction>,
    pub total_duration_ticks: Fraction,
    /// `swingsMadeOf` the prepare's crafts (`fractionalStartOf`); none for a destroyed target (no prepare)
    pub fractional_start: Option<Fraction>,
    pub swings: Fraction,
    pub(crate) has_output_shares: bool,
    pub(crate) output_swing_pruning: Option<(u64, Vec<u64>)>,
    pub swings_overridden: bool,
    /// The sub-cycles of fractional swings (`OutputCyclePlan.cycle_multiplier`): set only where they are asked and above 1
    pub cycle_multiplier: Option<f64>,
    /// `swing_distribution`: each transfer's swings in each sub-cycle, where `cycle_multiplier` is set
    pub swing_distribution: Vec<(String, Vec<f64>)>,
    pub computed_lcm: f64,
    pub recipe_lcm: f64,
    /// `unplannedInserterClocks` of the prepared build with no crafting shares (all 1), in its order; an `Err` is
    /// refused by name apart from the plan. No run reads it: a run makes its own from its config and the plan's
    /// crafting shares (execution/run.rs)
    pub inserter_clocks: Res<Vec<InserterClock>>,
    /// The machines of the build that the target does not need
    pub unused: Vec<UnusedMachine>,
    /// The first output machine as `plannedOutputSwingCount`'s `endOf` finds it: the first output inserter's source, or
    /// its sink for a destroyed target
    first_output_end: String,
    counted_at_sink: bool,
    /// The target where it counts as made and is no fluid: of what an output inserter carries, this item alone is output
    pub made_item: Option<ItemRef>,
    /// The setpoint's rate pair (`production_rate.exact_setpoint`), where it is one: periods are composed exactly
    pub exact: Option<(f64, f64)>,
}

impl Plan {
    /// The inserters that the clock keeps off
    pub fn off(&self) -> Vec<String> {
        let mut off: Vec<String> = self.unused.iter().flat_map(|m| m.off.clone()).collect();
        off.sort();
        off.dedup();
        off
    }

    /// `composedPeriod(total_duration_ticks, cycles, exact_setpoint)` (setpoint-rate.ts 76-78; `ticksOfCycles` and
    /// `durationOfCycles` of output-cycle.ts 67-103): under a rate pair the exact product, refused past safe integers;
    /// else the Fraction's multiply
    pub fn ticks_of_cycles(&self, cycles: f64) -> Res<Fraction> {
        let base = &self.total_duration_ticks;
        match self.exact {
            Some(rate) => exact_period(rate, &[base.numerator(), cycles], &[base.denominator()], "the period"),
            None => base.mul(&parse(cycles)?),
        }
    }

    /// A target that counts an item destroyed (its output inserters counted at their sink)
    pub fn counts_destroyed(&self) -> bool {
        self.counted_at_sink
    }

    /// OutputCyclePlan.ticksOfCycles at the recipe's lcm
    pub fn window_cycle_ticks(&self) -> Res<f64> {
        Ok(self.ticks_of_cycles(self.recipe_lcm)?.to_decimal())
    }

    /// The hands a cycle of the target that an output inserter's transfer holds: for a destroyed target, all of them
    pub fn output_hands(&self, t: &Transfer) -> Fraction {
        match &self.made_item {
            Some(item) if t.items.len() > 1 => t.items.iter().find(|(i, _)| i == item).map_or(Fraction::whole(0), |(_, hands)| *hands),
            _ => t.total,
        }
    }

    /// expectedOutputOf: what the output inserters move of the target a window cycle, unrounded, in the transfers' order
    pub fn expected_output(&self) -> f64 {
        if let Some(fluid) = self.fluid_per_cycle {
            return fluid.to_decimal() * self.recipe_lcm;
        }
        let mut expected = 0.0;
        for t in &self.transfers {
            if self.all_output_inserters.contains(&t.entity) {
                expected += self.output_hands(t).to_decimal() * t.items_per_count * self.recipe_lcm;
            }
        }
        expected
    }

    /// What the inserters `takers` are planned to take back of the target a window cycle, unrounded: what leaves is what the
    /// output inserters move (`expected_output`) less this
    pub fn planned_takings(&self, takers: &[String]) -> f64 {
        self.transfers.iter().filter(|t| takers.contains(&t.entity))
            .fold(0.0, |taken, t| taken + self.output_hands(t).to_decimal() * t.items_per_count * self.recipe_lcm)
    }

    /// checkOutput's `total_expected_output`
    pub fn total_expected_output(&self) -> f64 {
        let expected = self.expected_output();
        if self.fluid_per_cycle.is_some() { expected } else { expected.round() }
    }

    /// plannedOutputSwingCount: the swings a cycle of the first output machine over all its output inserters (for a
    /// destroyed target, the hands brought into the first machine that destroys it)
    pub fn used_terminal_swing_count(&self, b: &PlanBuild) -> f64 {
        if self.fluid_per_cycle.is_some() { return 0.0; }
        let swings = if self.has_output_shares { self.swings.to_decimal() } else { self.first_machine_swings(b) };
        1f64.max(swings.round())
    }

    /// `validateConfig`'s `output_swings_per_cycle` (validate-config.ts): the same sum unrounded, 1 where it is 0 (or NaN)
    pub fn output_swings_per_cycle(&self, b: &PlanBuild) -> f64 {
        if self.fluid_per_cycle.is_some() { return 0.0; }
        let swings = if self.has_output_shares { self.swings.to_decimal() } else { self.first_machine_swings(b) };
        if swings == 0.0 || swings.is_nan() {
            1.0
        } else {
            swings
        }
    }

    /// The swings a cycle of the first output machine over all its output inserters, in the transfers' order
    fn first_machine_swings(&self, b: &PlanBuild) -> f64 {
        let mut swings = 0.0;
        for t in &self.transfers {
            let end = |a: &PlanInserter| if self.counted_at_sink { a.sink == self.first_output_end } else { a.source == self.first_output_end };
            let from_first = b.inserters.iter().any(|a| a.key == t.entity && end(a));
            if self.all_output_inserters.contains(&t.entity) && from_first {
                swings += self.output_hands(t).to_decimal();
            }
        }
        swings
    }
}

/// The target as the config's setpoint gives it (TargetProductionRate.fromConfig of a number rate)
pub struct Setpoint {
    pub item: ItemRef,
    pub items_per_second: f64,
    pub copies: f64,
    /// `counts: "destroyed"`: the item taken in from outside the build and destroyed, planned by arithmetic
    pub destroyed: bool,
    /// The setpoint as a rate pair (`exact_setpoint`, numerator and denominator): the plan composes its periods exactly
    /// (`exactRateUnits`, `exactPeriod`); `items_per_second` is then its decimal
    pub exact: Option<(f64, f64)>,
}

/// `RATE_PRECISION_ERROR` (config/setpoint-rate.ts 37)
const RATE_PRECISION_ERROR: &str = "This rate exceeds the supported precision. Change the rate or Copies.";

/// A safe positive integer (`Number.isSafeInteger(x) && x > 0`)
fn safe_positive(x: f64) -> bool {
    x.fract() == 0.0 && x > 0.0 && x <= 9007199254740991.0
}

/// `isRatePair` (setpoint-rate.ts 8-14) of the setpoint's `items_per_second`: exactly the two members, safe positive
/// integers, reduced
pub(crate) fn rate_pair_of(v: &Value) -> Option<(f64, f64)> {
    let o = v.as_object().filter(|o| o.len() == 2)?;
    let (n, d) = (o.get("numerator")?.as_f64()?, o.get("denominator")?.as_f64()?);
    if !(safe_positive(n) && safe_positive(d)) {
        return None;
    }
    let (mut a, mut b) = (n as u64, d as u64);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    (a == 1).then_some((n, d))
}

/// `exactRateUnits(rate, copies).copy_tick` (setpoint-rate.ts 51-64): the rate a copy, a tick, as a reduced Fraction;
/// every unit TypeScript works out is checked, as it does, and one past safe integers throws its message
pub fn exact_copy_tick((n, d): (f64, f64), copies: f64) -> Res<Fraction> {
    let c = parse(copies)?;
    if !(copies > 0.0) || c.denominator() > 1000.0 {
        return Err(RATE_PRECISION_ERROR.into());
    }
    let (cn, cd) = (c.numerator(), c.denominator());
    let checked = |nums: &[f64], dens: &[f64]| Fraction::checked(nums, dens).ok_or_else(|| RATE_PRECISION_ERROR.to_string());
    checked(&[n], &[d, 60.0])?;
    checked(&[n, cd], &[d, cn])?;
    checked(&[n, cd], &[d, cn, 60.0])
}

/// `exactPeriod` (setpoint-rate.ts 67-74): the reduced product of whole, positive factors, refused past safe integers
pub fn exact_period((n, d): (f64, f64), numerators: &[f64], denominators: &[f64], name: &str) -> Res<Fraction> {
    let message = || format!("The length of {name} at {n}/{d} items/s exceeds exact precision.");
    if !numerators.iter().chain(denominators).all(|&f| safe_positive(f)) {
        return Err(message());
    }
    Fraction::checked(numerators, denominators).ok_or_else(message)
}

/// The overrides the plan reads
pub struct PlanOverrides {
    pub terminal_swing_count: Option<f64>,
    /// The planner's period where one of the generator's searches set it (never a user setting: the schema refuses it)
    pub lcm: Option<f64>,
    pub(crate) equal_output_shares: bool,
    pub(crate) internal_terminal_swing_count: bool,
    pub(crate) output_swing_limit: Option<(crate::build::output_belt::swing_limit::OutputSwingLimit, u64)>,
    /// The config's switch of the lane ends, where it states it
    pub backed_up_belts: Option<bool>,
}

/// retiredPeriodSettingMessage(["ignored_lcm_ingredients"]) (config/format.ts)
pub(crate) const RETIRED_EXCLUSION: &str =
    "This build uses the Exclude from LCM setting, which this version removed. Remove it from the file to load the build.";

/// The setpoint and overrides of a config; what the plan does not make is refused by name
pub fn targets_of(setpoint: &SetpointConfig, overrides: Option<&Value>) -> Res<(Setpoint, PlanOverrides)> {
    let destroyed = match setpoint.counts.as_deref() {
        None | Some("made") => false,
        Some("destroyed") => true,
        Some(other) => return Err(format!("a setpoint that counts {other}")),
    };
    let item = setpoint.item.clone();
    // a number, or a rate pair (`TargetProductionRate.fromConfig`'s two branches); anything else TypeScript's
    // `exactRateUnits` throws at ("The rate must be a reduced positive fraction.")
    let rate = &setpoint.items_per_second;
    let exact = if rate.is_number() { None } else { Some(rate_pair_of(rate).ok_or("The rate must be a reduced positive fraction.")?) };
    let items_per_second = match exact {
        Some((n, d)) => n / d,
        None => rate.as_f64().ok_or("a setpoint without items_per_second")?,
    };
    let copies = setpoint.copies.ok_or("a setpoint without copies")?;
    // "Exclude from LCM" was retired (config/format.ts): a request that still names it is refused, never planned without it
    if overrides.and_then(|o| o.get("ignored_lcm_ingredients")).is_some() {
        return Err(RETIRED_EXCLUSION.into());
    }
    let number = |key: &str| overrides.and_then(|o| o.get(key)).and_then(Value::as_f64);
    Ok((
        Setpoint { item, items_per_second, copies, destroyed, exact },
        PlanOverrides {
            terminal_swing_count: number("terminal_swing_count"),
            lcm: number("lcm"),
            equal_output_shares: false,
            internal_terminal_swing_count: false,
            output_swing_limit: None,
            backed_up_belts: overrides.and_then(|o| o.get("backed_up_belts")).and_then(Value::as_bool),
        },
    ))
}

// ---- the output path (swing-counts.ts) ----

const CONTAINER_OUTPUT_PATH_REFUSAL: &str = "a container output path the plan refuses (CONTAINER_OUTPUT_PATH_REFUSAL)";

impl PlanBuild {
    /// isConstantSupplyOf (demand.ts): whether a container is an infinity chest that gives the item
    fn is_constant_supply_of(&self, container: &str, item: &ItemRef) -> bool {
        self.infinity_gives.iter().any(|(key, gives)| key == container && gives.contains(item))
    }

    fn is_machine(&self, key: &str) -> bool {
        self.machines.iter().any(|m| m.key == key)
    }

    pub(crate) fn machine(&self, key: &str) -> Option<&PlanMachine> {
        self.machines.iter().find(|m| m.key == key)
    }

    pub(crate) fn is_drill(&self, key: &str) -> bool {
        self.drills.iter().any(|d| d.key == key)
    }

    /// outputInsertersOf
    fn output_inserters_of(&self, m: &PlanMachine) -> Vec<&PlanInserter> {
        if m.outputs[0].stack.is_none() { return vec![]; }
        let taking: Vec<&PlanInserter> = self.inserters.iter().filter(|a| a.source == m.key).collect();
        let out: Vec<&PlanInserter> =
            taking.iter().copied().filter(|a| !self.is_machine(&a.sink)).filter(|a| a.items.is_empty() || a.carries(m.main())).collect();
        if out.is_empty() {
            taking
        } else {
            out
        }
    }

    /// outputPathOf: (feeders, takers). The takers take from the containers side by side that the feeders fill; there are none
    /// where the feeders themselves take the product out of the build
    fn output_path_of(&self, m: &PlanMachine) -> Res<(Vec<&PlanInserter>, Vec<&PlanInserter>)> {
        let feeders = self.output_inserters_of(m);
        let item = m.main();
        let finite = |key: &str| self.finite_chests.iter().any(|c| c == key);
        let takers_of = |chest: &str| -> Vec<&PlanInserter> {
            self.inserters.iter().filter(|a| a.source == chest && !self.is_machine(&a.sink)).filter(|a| a.items.is_empty() || a.carries(item)).collect()
        };
        let mut containers: Vec<&str> = Vec::new();
        for f in &feeders {
            if !containers.contains(&f.sink.as_str()) && finite(&f.sink) && !takers_of(&f.sink).is_empty() {
                containers.push(&f.sink);
            }
        }
        if containers.is_empty() {
            return Ok((feeders, vec![]));
        }
        let takers: Vec<&PlanInserter> = self.inserters.iter()
            .filter(|a| containers.contains(&a.source.as_str()) && takers_of(&a.source).iter().any(|taker| taker.key == a.key)).collect();
        let onward = takers.iter().any(|t| finite(&t.sink) && !takers_of(&t.sink).is_empty());
        if feeders.iter().any(|f| !containers.contains(&f.sink.as_str())) || onward {
            return Err(format!("{}: {CONTAINER_OUTPUT_PATH_REFUSAL}", m.key));
        }
        Ok((feeders, takers))
    }

    /// outputPartsOf: the inserters that take the product out of the build at the end of the path, each with its part of
    /// what the machine makes. The feeders share it evenly, and the takers of a container what its feeders put into it
    fn output_parts_of<'a>(feeders: &[&'a PlanInserter], takers: &[&'a PlanInserter]) -> Res<Vec<(&'a PlanInserter, Fraction)>> {
        let count = |n: usize| n as f64;
        if takers.is_empty() {
            return feeders.iter().map(|a| Ok((*a, Fraction::of(1.0, count(feeders.len()))?))).collect();
        }
        takers.iter().map(|a| {
            let filling = feeders.iter().filter(|f| f.sink == a.source).count();
            let emptying = takers.iter().filter(|t| t.source == a.source).count();
            Ok((*a, Fraction::of(count(filling), count(feeders.len() * emptying))?))
        }).collect()
    }

    /// `output_sources` of the enable control factory (`findFinalInserters`, the factory 1438-1458): of a terminal output
    /// inserter, the first output machine (in the build's machine order, the registry's) whose output it takes, and the
    /// container it takes it from where the machine's output path passes one; none where no output machine's is it
    pub fn output_source_of(&self, output_machines: &[String], inserter: &str) -> Res<Option<(String, Option<String>)>> {
        for m in self.machines.iter().filter(|m| output_machines.contains(&m.key)) {
            let (feeders, takers) = self.output_path_of(m)?;
            let through_container = !takers.is_empty();
            let output = if through_container { takers } else { feeders };
            if let Some(a) = output.iter().find(|a| a.key == inserter) {
                return Ok(Some((m.key.clone(), through_container.then(|| a.source.clone()))));
            }
        }
        Ok(None)
    }

    /// buildOutputInsertersOf
    pub(crate) fn build_output_inserters_of(&self, m: &PlanMachine) -> Res<Vec<&PlanInserter>> {
        let (feeders, takers) = self.output_path_of(m)?;
        Ok(if takers.is_empty() { feeders } else { takers })
    }
}

// ---- the balance (planner/balance.ts) ----

#[derive(Clone, Copy, PartialEq)]
enum Via {
    Inserter,
    Placement,
}

/// A node an edge leaves, as the rows read it
#[derive(Clone, PartialEq)]
enum From {
    Machine(String),
    Container(String),
    Lane(String),
}

struct Edge {
    entity: String,
    item: ItemRef,
    via: Via,
    from: From,
    /// The node it drops into, a lane's belt for a lane (`sinkOf`)
    into: String,
    hand: f64,
}

struct View<'a> {
    build: &'a PlanBuild,
    edges: Vec<Edge>,
    /// The machines of the target, whose own work the cycle sets
    targets: Vec<&'a str>,
    /// What the seed has listed in full, each item with its inserters: for a made target its takers and feeders, set while
    /// the export belts are filled, and for a destroyed one the takers of its results
    listed_output: &'a [(ItemRef, Vec<String>)],
    /// Whether the target counts an item destroyed: what `listed_output` brings is set then, and the others share the rest
    destroyed: bool,
}

/// Transfers by entity in the order first listed; what is listed again of an entity is added to it
#[derive(Default)]
struct Listing(Vec<Transfer>);

impl Listing {
    fn add(&mut self, t: Transfer) -> Res<()> {
        let Some(existing) = self.0.iter_mut().find(|e| e.entity == t.entity) else {
            self.0.push(t);
            return Ok(());
        };
        let mut items = existing.items.clone();
        for (item, hands) in &t.items {
            match items.iter().position(|(i, _)| i == item) {
                None => items.push((item.clone(), *hands)),
                Some(at) => items[at].1 = items[at].1.add(hands)?,
            }
        }
        let needed = match (&existing.needed, &t.needed) {
            (None, None) => None,
            (a, b) => Some(a.unwrap_or(existing.total).add(&b.unwrap_or(t.total))?),
        };
        existing.total = existing.total.add(&t.total)?;
        existing.items = items;
        existing.needed = needed;
        Ok(())
    }

    fn get(&self, entity: &str) -> Option<&Transfer> {
        self.0.iter().find(|t| t.entity == entity)
    }
}

/// Items of its main product by machine, in the order first asked
type MachineItems = Vec<(String, Fraction)>;

/// Items a cycle asked of machines
#[derive(Default)]
struct Asked {
    /// What is taken straight from a machine, all of it added up
    machines: MachineItems,
    /// What is taken of each result a machine places into a container, and of each by-product that `taker` gets from machines
    /// alone, in items of its main product: a craft makes every result, so the machine makes what the result that needs the most
    /// crafts asks (`solve_led`)
    placed: Vec<(String, ItemRef, Fraction)>,
    /// Set while the source of a fuel-only inserter is asked: an infinity chest that gives the fuel then asks nothing
    for_fuel: bool,
    /// Set while the export belts are filled: the cycle in which a machine makes no more than it can (`capped_filler_shares`)
    export_cycle: Option<Fraction>,
    /// The machine that all of it is for; none for what leaves the build
    taker: Option<String>,
}

impl Asked {
    fn of(taker: &str) -> Asked {
        Asked { taker: Some(taker.to_string()), ..Asked::default() }
    }

    /// The sums, of the placed results only those `leads` names
    fn led(&self, leads: &[(String, ItemRef)]) -> Res<MachineItems> {
        let mut sums = self.machines.clone();
        for (machine, _, items) in self.placed.iter().filter(|(m, i, _)| leads.iter().any(|(machine, item)| machine == m && item == i)) {
            ask(&mut sums, machine, *items)?;
        }
        Ok(sums)
    }

    /// Every machine asked of anything
    fn asked_machines(&self) -> impl Iterator<Item = &String> {
        self.machines.iter().map(|(m, _)| m).chain(self.placed.iter().map(|(m, _, _)| m))
    }
}

fn ask(asked: &mut MachineItems, machine: &str, items: Fraction) -> Res<()> {
    match asked.iter_mut().find(|(m, _)| m == machine) {
        Some((_, f)) => *f = f.add(&items)?,
        None => asked.push((machine.to_string(), Fraction::parse(0.0)?.add(&items)?)),
    }
    Ok(())
}

impl View<'_> {
    fn of<'a>(build: &'a PlanBuild, targets: &[&'a PlanMachine]) -> View<'a> {
        let node = |key: &str| -> (From, String) {
            if key.starts_with("machine:") {
                (From::Machine(key.into()), key.into())
            } else if key.starts_with("chest:") {
                (From::Container(key.into()), key.into())
            } else {
                (From::Lane(key.into()), key.into())
            }
        };
        let mut edges = Vec::new();
        for a in &build.inserters {
            for (k, item) in a.items.iter().enumerate() {
                edges.push(Edge { entity: a.key.clone(), item: item.clone(), via: Via::Inserter, from: node(&a.source).0, into: node(&a.sink).1, hand: a.hands[k] });
            }
        }
        for m in &build.machines {
            if let Some(target) = &m.target {
                for o in &m.outputs {
                    edges.push(Edge { entity: m.key.clone(), item: o.item.clone(), via: Via::Placement, from: From::Machine(m.key.clone()), into: target.clone(), hand: f64::NAN });
                }
            }
        }
        // a drill's placement edge after the machines' (the facts' node order: machines, chests, drills); it leaves no
        // node the rows read, so its `from` is never asked
        for d in &build.drills {
            edges.push(Edge { entity: d.key.clone(), item: d.item.clone(), via: Via::Placement, from: From::Machine(d.key.clone()), into: d.target.clone(), hand: f64::NAN });
        }
        View { build, edges, targets: targets.iter().map(|m| m.key.as_str()).collect(), listed_output: &[], destroyed: false }
    }

    fn edges_of<'s>(&'s self, entity: &'s str) -> impl Iterator<Item = &'s Edge> {
        self.edges.iter().filter(move |e| e.entity == entity)
    }

    fn into<'s>(&'s self, node: &'s str) -> impl Iterator<Item = &'s Edge> {
        self.edges.iter().filter(move |e| e.into == node)
    }

    /// The distinct entities of the inserter edges into a node, in edge order
    fn fillers(&self, node: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for e in self.into(node).filter(|e| e.via == Via::Inserter) {
            if !out.contains(&e.entity) {
                out.push(e.entity.clone());
            }
        }
        out
    }

    fn hand_of(&self, entity: &str, item: &ItemRef) -> Res<f64> {
        self.edges_of(entity).find(|e| &e.item == item).map(|e| e.hand).ok_or(format!("{entity} carries no {}", item_label_in_error(&Value::Null, item)))
    }

    fn carries(&self, entity: &str, item: &ItemRef) -> bool {
        self.edges_of(entity).any(|e| &e.item == item)
    }

    /// isListedOutput: whether the seed has already listed all the inserter moves of the item
    fn is_listed_output(&self, entity: &str, item: &ItemRef) -> bool {
        self.listed_output.iter().any(|(listed, takers)| listed == item && takers.iter().any(|key| key == entity))
    }

    /// sharesRest: whether the others that supply an item to a place share only what the listed inserters leave: in a
    /// container for a destroyed target, but not in an infinity chest, nor where one that nothing takes the item from again
    /// removes it, since no plan says how much that is
    fn shares_rest(&self, place: &str, item: &ItemRef) -> bool {
        let infinity = |key: &str| self.build.infinity_gives.iter().any(|(chest, _)| chest == key);
        let mut taken_to = self.build.inserters.iter().filter(|a| a.source == place && a.carries(item));
        self.destroyed && place.starts_with("chest:") && !infinity(place)
            && !taken_to.any(|a| infinity(&a.sink) && !self.build.inserters.iter().any(|b| b.source == a.sink && b.carries(item)))
    }

    /// askLessOf: asks once, as a negative amount, what the listed inserters bring into containers of the others that supply
    /// it there. The rows stay linear, and each of the others ends with its share of what is taken out less its share of this
    fn ask_less_of(&self, listing: &mut Listing, asked: &mut Asked) -> Res<()> {
        for t in listing.0.clone() {
            let place = self.edges_of(&t.entity).next().expect("an edge").into.as_str();
            let mut set = Vec::new();
            for (item, hands) in t.items.iter().filter(|(item, _)| self.is_listed_output(&t.entity, item) && self.shares_rest(place, item)) {
                set.push((item.clone(), hands.mul(&parse(-1.0)?)?));
            }
            if !set.is_empty() {
                self.container_fillers_of(place, &t.entity, &set, listing, asked, &[])?;
            }
        }
        Ok(())
    }

    /// assertSomethingToBring: its refusal, in the same words
    fn assert_something_to_bring(&self, transfers: &[Transfer]) -> Res<()> {
        for t in transfers {
            let place = self.edges_of(&t.entity).next().expect("an edge").into.as_str();
            let none = t.items.iter().find(|(item, hands)| hands.numerator() <= 0.0 && self.shares_rest(place, item)
                && self.into(place).any(|e| e.item == *item && self.is_listed_output(&e.entity, item)));
            if let Some((item, _)) = none {
                let (inserter, item) = (t.entity.trim_start_matches("inserter:"), item_label(item));
                return Err(format!("Inserter {inserter} has nothing to bring into {place}: the results that other inserters put there already cover all the {item} that is taken out. Take more {item} out or remove inserter {inserter}."));
            }
        }
        Ok(())
    }

    /// perCraftOf: of the main product, or of an item
    fn per_craft_of(&self, machine: &str, item: Option<&ItemRef>) -> Res<Fraction> {
        let m = self.build.machine(machine).ok_or(format!("no machine {machine}"))?;
        let o = match item {
            None => &m.outputs[0],
            Some(i) => m.outputs.iter().find(|o| &o.item == i).ok_or_else(|| format!("{machine} makes no {}", item_label_in_error(&Value::Null, i)))?,
        };
        per_craft(o, m.productivity)
    }

    /// fuelOnlyInsertersOf: the inserters into the machine that carry only its fuel, which is no ingredient
    fn fuel_only_inserters_of(&self, m: &PlanMachine, fuel: &PlanFuel) -> Vec<String> {
        if m.takes(&fuel.item) { return vec![]; }
        self.fillers(&m.key).into_iter().filter(|entity| self.edges_of(entity).all(|e| e.item == fuel.item)).collect()
    }

    /// fuelRatioOf: what a craft burns, rounded up to thousandths of an item, over what it makes
    fn fuel_ratio_of(&self, m: &PlanMachine, fuel: &PlanFuel) -> Res<Fraction> {
        const FUEL_PARTS_PER_ITEM: f64 = 1000.0;
        Fraction::of((fuel.per_craft * FUEL_PARTS_PER_ITEM).ceil(), FUEL_PARTS_PER_ITEM)?.div(&self.per_craft_of(&m.key, None)?)
    }

    /// fuelSuppliersOf: what the fuel-only inserters of a machine take, an even share each, asked of their sources. These
    /// inserters have clocks of their own (`unplanned_inserter_clocks`), so they are not listed themselves.
    fn fuel_suppliers_of(&self, machine: &str, output_items: &Fraction, listing: &mut Listing, asked: &mut Asked) -> Res<()> {
        let m = self.build.machine(machine).expect("a machine");
        let Some(fuel) = &m.fuel else { return Ok(()) };
        let inserters = self.fuel_only_inserters_of(m, fuel);
        asked.for_fuel = true;
        for entity in &inserters {
            let hands = self.fuel_ratio_of(m, fuel)?.mul(output_items)?.div(&parse(inserters.len() as f64)?)?.div(&parse(self.hand_of(entity, &fuel.item)?)?)?;
            self.fillers_of(entity, &hands, &[(fuel.item.clone(), hands)], listing, asked, &[])?;
        }
        asked.for_fuel = false;
        Ok(())
    }

    /// loadersOf: with `include_fuel`, a burner's fuel a craft (rounded up to thousandths of an item) is one more item
    /// a craft takes, unless an inserter brings the fuel alone (`fuel_suppliers_of`)
    fn loaders_of(&self, machine: &str, output_items: &Fraction, listing: &mut Listing, asked: &mut Asked, include_fuel: bool, except: Option<&ItemRef>) -> Res<()> {
        let m = self.build.machine(machine).expect("a machine");
        let made_per_craft = self.per_craft_of(machine, None)?;
        let mut ratios: Vec<(ItemRef, Fraction)> = Vec::new();
        for (item, amount) in m.ingredients.iter().filter(|(i, _)| except != Some(i)) {
            let ratio = parse(*amount)?.div(&made_per_craft)?;
            // a Map by item: an ingredient named again keeps its first place, the last ratio
            match ratios.iter_mut().find(|(i, _)| i == item) {
                Some(r) => r.1 = ratio,
                None => ratios.push((item.clone(), ratio)),
            }
        }
        if let Some(fuel) = m.fuel.as_ref().filter(|fuel| include_fuel && self.fuel_only_inserters_of(m, fuel).is_empty()) {
            let add = self.fuel_ratio_of(m, fuel)?;
            match ratios.iter_mut().find(|(i, _)| *i == fuel.item) {
                Some(r) => r.1 = r.1.add(&add)?,
                None => ratios.push((fuel.item.clone(), parse(0.0)?.add(&add)?)),
            }
        }
        // a result placed directly is supplied all by the first machine that places it, with no hand
        let placed: Vec<&Edge> = self.into(machine).filter(|e| e.via == Via::Placement && self.build.is_machine(&e.entity)).collect();
        for e in placed {
            let Some(at) = ratios.iter().position(|(i, _)| *i == e.item) else { continue };
            let ratio = ratios[at].1;
            let placer = &e.entity;
            let items = output_items.mul(&ratio)?.mul(&self.per_craft_of(placer, None)?)?.div(&self.per_craft_of(placer, Some(&e.item))?)?;
            ask(&mut asked.machines, placer, items)?;
            ratios.remove(at);
        }
        let inserter_edges: Vec<&Edge> = self.into(machine).filter(|e| e.via == Via::Inserter).collect();
        let per_item = |item: &ItemRef| inserter_edges.iter().filter(|e| &e.item == item).count();
        for entity in self.fillers(machine) {
            let mut items: Vec<(ItemRef, Fraction)> = Vec::new();
            let mut total = parse(0.0)?;
            for e in self.edges_of(&entity) {
                let Some((_, ratio)) = ratios.iter().find(|(i, _)| *i == e.item) else { continue };
                let n = match per_item(&e.item) {
                    0 => 1,
                    n => n,
                };
                let hands = ratio.mul(output_items)?.div(&parse(n as f64)?)?.div(&parse(e.hand)?)?;
                items.push((e.item.clone(), hands));
                total = total.add(&hands)?;
            }
            if !items.is_empty() {
                let stack = self.hand_of(&entity, &items[0].0)?;
                listing.add(Transfer { entity: entity.clone(), items: items.clone(), total, needed: None, items_per_count: stack })?;
                self.fillers_of(&entity, &total, &items, listing, asked, &[])?;
            }
        }
        // the drills that place into the machine, after its inserters: an even share of the item among them, in
        // units of DRILL_PLAN_UNIT items (the placed results above left no ratio for their items)
        let drill_edges: Vec<&Edge> = self.into(machine).filter(|e| e.via == Via::Placement && self.build.is_drill(&e.entity)).collect();
        for e in &drill_edges {
            let Some((_, ratio)) = ratios.iter().find(|(i, _)| *i == e.item) else { continue };
            let drills = drill_edges.iter().filter(|d| d.item == e.item).count();
            let count = ratio.mul(output_items)?.div(&parse(drills as f64)?)?.div(&parse(DRILL_PLAN_UNIT)?)?;
            listing.add(Transfer { entity: e.entity.clone(), items: vec![(e.item.clone(), count)], total: count, needed: None, items_per_count: DRILL_PLAN_UNIT })?;
        }
        Ok(())
    }

    /// comesFromMachinesAlone: whether a machine gets an item from machines of the build alone, straight or through finite
    /// containers. A belt can have it from outside too
    fn comes_from_machines_alone(&self, taker: &str, item: &ItemRef) -> bool {
        let mut places = vec![taker];
        let mut at = 0;
        while let Some(&place) = places.get(at) {
            at += 1;
            let mut fed = false;
            for edge in self.into(place).filter(|edge| edge.item == *item) {
                fed = true;
                if edge.via == Via::Placement {
                    if self.build.is_drill(&edge.entity) { return false; }
                    continue;
                }
                match &edge.from {
                    From::Machine(_) => {}
                    From::Container(c) if self.build.finite_chests.contains(c) => if !places.contains(&c.as_str()) { places.push(c) },
                    From::Container(_) | From::Lane(_) => return false,
                }
            }
            if !fed { return false; }
        }
        true
    }

    /// fillersOf: a machine is asked for the items, in the hands of the first, but for a by-product that the machine it is for gets
    /// from machines alone: that asks for the crafts that make it. A container's and a belt's fillers are listed.
    /// `path`: the containers and belts passed on the way from the machine
    fn fillers_of(&self, entity: &str, total: &Fraction, items: &[(ItemRef, Fraction)], listing: &mut Listing, asked: &mut Asked, path: &[&str]) -> Res<()> {
        match self.source_of(entity) {
            From::Machine(m) => {
                let maker = self.build.machine(m).expect("a machine");
                let (needed, others): (Vec<_>, Vec<_>) = items.iter().partition(|(item, _)| maker.outputs[1..].iter().any(|o| o.item == *item)
                    && asked.taker.as_ref().is_some_and(|taker| self.comes_from_machines_alone(taker, item)));
                let mut rest = *total;
                for (item, hands) in needed {
                    let taken = hands.mul(&parse(self.hand_of(entity, item)?)?)?.mul(&self.per_craft_of(m, None)?)?.div(&self.per_craft_of(m, Some(item))?)?;
                    asked.placed.push((m.clone(), item.clone(), taken));
                    rest = rest.sub(hands)?;
                }
                let Some((first, _)) = others.first() else { return Ok(()) };
                ask(&mut asked.machines, m, rest.mul(&parse(self.hand_of(entity, first)?)?)?)
            }
            From::Container(c) if asked.for_fuel && self.build.is_constant_supply_of(c, &items[0].0) => Ok(()),
            From::Container(c) => self.container_fillers_of(c, entity, items, listing, asked, path),
            From::Lane(b) => self.belt_fillers_of(b, entity, items, listing, asked, path),
        }
    }

    /// The machines that place their results into the container, one entry a result. None where a drill drops into it too:
    /// in such a container only the inserters share an item.
    fn placers<'s>(&'s self, container: &'s str) -> Vec<(&'s str, &'s ItemRef)> {
        let placements: Vec<&Edge> = self.into(container).filter(|e| e.via == Via::Placement).collect();
        if placements.iter().any(|e| self.build.is_drill(&e.entity)) { vec![] } else { placements.iter().map(|e| (e.entity.as_str(), &e.item)).collect() }
    }

    /// outletsOf: how many inserters take the item out of a machine or container and not into a machine, at least 1
    fn outlets_of(&self, place: &str, item: &ItemRef) -> f64 {
        self.build.inserters.iter().filter(|a| a.source == place && a.carries(item) && !self.build.is_machine(&a.sink)).count().max(1) as f64
    }

    /// machineSupply: of an inserter that takes the item straight out of a machine of it, the machine, an even part among its
    /// inserters of what it makes a cycle, and what it can still make beside what the export belts already ask
    fn machine_supply<'s>(&'s self, entity: &'s str, item: &ItemRef, cycle_ticks: &Fraction, asked: &MachineItems) -> Res<Option<(&'s str, Fraction, Fraction)>> {
        let Some(key) = self.edges_of(entity).next().and_then(|edge| match &edge.from { From::Machine(key) => Some(key), _ => None }) else { return Ok(None) };
        let Some(machine) = self.build.machine(key).filter(|m| m.main() == item) else { return Ok(None) };
        let all = output_shares::main_product_rate(machine)?.mul(cycle_ticks)?.div(&parse(60.0)?)?;
        let left = match asked.iter().find(|(m, _)| m == key) { Some((_, items)) => all.sub(items)?, None => all };
        Ok(Some((key, all.div(&parse(self.outlets_of(key, item))?)?, if left.numerator() > 0.0 { left } else { Fraction::whole(0) })))
    }

    /// supplyOf: the part and what is left (`machine_supply`) of an inserter out of a machine, or out of a container that
    /// machines alone fill, each straight; else None
    fn supply_of(&self, filler: &str, item: &ItemRef, cycle_ticks: &Fraction, asked: &MachineItems) -> Res<Option<(Fraction, Fraction)>> {
        let From::Container(c) = self.source_of(filler) else {
            return Ok(self.machine_supply(filler, item, cycle_ticks, asked)?.map(|(_, part, left)| (part, left)));
        };
        if self.build.is_constant_supply_of(c, item) {
            return Ok(None);
        }
        let mut machines: Vec<&str> = Vec::new();
        let (mut part, mut left) = (Fraction::whole(0), Fraction::whole(0));
        for edge in self.into(c).filter(|edge| edge.item == *item) {
            let supply = if edge.via == Via::Inserter { self.machine_supply(&edge.entity, item, cycle_ticks, asked)? } else { None };
            let Some((machine, its_part, its_left)) = supply else { return Ok(None) };
            part = part.add(&its_part)?;
            if !machines.contains(&machine) {
                machines.push(machine);
                left = left.add(&its_left)?;
            }
        }
        if machines.is_empty() { Ok(None) } else { Ok(Some((part.div(&parse(self.outlets_of(c, item))?)?, left))) }
    }

    /// cappedFillerShares (balance-capacity.ts): the hands a cycle of each filler of an export belt, or of a container
    /// (`from`) that an export belt is filled from, where a machine cannot make an even share; else None. Each machine first
    /// keeps the parts of its other inserters for their own belts. Where that is too little, it gives all it has left.
    fn capped_filler_shares(&self, fillers: &[&String], item: &ItemRef, items: &Fraction, cycle_ticks: &Fraction, asked: &MachineItems,
        from: Option<&str>) -> Res<Option<Vec<(String, Fraction)>>> {
        if fillers.len() < 2 {
            return Ok(None);
        }
        let outlets = parse(from.map_or(1.0, |place| self.outlets_of(place, item)))?;
        let place = |filler: &str| &self.build.inserters.iter().find(|a| a.key == filler).expect("an inserter").source;
        let (mut parts, mut lefts) = (Vec::new(), Vec::new());
        for filler in fillers {
            let Some((part, left)) = self.supply_of(filler, item, cycle_ticks, asked)? else { return Ok(None) };
            let part = part.div(&outlets)?;
            parts.push(if part.sub(&left)?.numerator() > 0.0 { left } else { part });
            lefts.push(left.div(&parse(fillers.iter().filter(|other| place(other) == place(filler)).count() as f64)?)?);
        }
        let hands = fillers.iter().map(|filler| self.hand_of(filler, item)).collect::<Res<Vec<_>>>()?;
        let shares = match capped_shares::capped_shares(items, &hands, &parts)? {
            Shares::None => capped_shares::capped_shares(items, &hands, &lefts)?,
            shares => shares,
        };
        Ok(match shares {
            Shares::Capped(shares) => Some(fillers.iter().map(|filler| filler.to_string()).zip(shares).collect()),
            Shares::Even | Shares::None => None,
        })
    }

    /// containerFillersOf: item by item, an even share among the inserters that bring the item into the container and the
    /// machines that place it there; the machines of the target are asked for nothing more. Listed inserters are not counted
    /// where the others share the rest: `ask_less_of` takes off once what those bring.
    fn container_fillers_of(&self, container: &str, downstream: &str, taken: &[(ItemRef, Fraction)], listing: &mut Listing, asked: &mut Asked, path: &[&str]) -> Res<()> {
        let path = &[path, &[container]].concat();
        let fillers = self.fillers(container);
        let placers = self.placers(container);
        let closers: Vec<Vec<&String>> = taken.iter().map(|(item, _)| self.ring_closers(fillers.iter().filter(|f| self.carries(f, item)), item, path)).collect();
        let closers_of = |item: &ItemRef| &closers[taken.iter().position(|(i, _)| i == item).expect("an item taken")];
        let sharing = |item: &ItemRef| -> Res<Fraction> {
            let all = placers.iter().filter(|(_, placed)| *placed == item).count() + fillers.iter().filter(|f| self.carries(f, item) && !closers_of(item).contains(f)
                && !(self.is_listed_output(f, item) && self.shares_rest(container, item))).count();
            parse(all as f64)
        };
        for (machine, item) in placers.iter().filter(|(m, _)| !self.targets.contains(m)) {
            let Some((_, hands)) = taken.iter().find(|(i, _)| i == *item) else { continue };
            let items = hands.mul(&parse(self.hand_of(downstream, item)?)?)?.div(&sharing(item)?)?
                .mul(&self.per_craft_of(machine, None)?)?.div(&self.per_craft_of(machine, Some(item))?)?;
            asked.placed.push((machine.to_string(), (*item).clone(), items));
        }
        let mut capped = Vec::new();
        for (item, _) in taken {
            capped.push(match &asked.export_cycle {
                Some(cycle) if placers.is_empty() => {
                    let sharers: Vec<&String> = fillers.iter().filter(|f| self.carries(f, item) && !closers_of(item).contains(f)).collect();
                    self.capped_filler_shares(&sharers, item, &summed(taken, item)?.mul(&parse(self.hand_of(downstream, item)?)?)?, cycle, &asked.machines, Some(container))?
                }
                _ => None,
            });
        }
        for filler in &fillers {
            let mut items: Vec<(ItemRef, Fraction)> = Vec::new();
            let mut total = parse(0.0)?;
            for ((item, hands), capped) in taken.iter().zip(&capped) {
                if !self.carries(filler, item) || closers_of(item).contains(&filler) || self.is_listed_output(filler, item) {
                    continue;
                }
                let hands = match capped.iter().flatten().find(|(key, _)| key == filler) {
                    Some(_) if items.iter().any(|(listed, _)| listed == item) => continue,
                    Some((_, hands)) => *hands,
                    None => hands.div(&sharing(item)?)?.mul(&parse(self.hand_of(downstream, item)?)?)?.div(&parse(self.hand_of(filler, item)?)?)?,
                };
                items.push((item.clone(), hands));
                total = total.add(&hands)?;
            }
            if !items.is_empty() {
                let stack = self.hand_of(filler, &items[0].0)?;
                listing.add(Transfer { entity: filler.clone(), items: items.clone(), total, needed: None, items_per_count: stack })?;
                self.fillers_of(filler, &total, &items, listing, asked, path)?;
            }
        }
        Ok(())
    }

    /// beltFillersOf: item by item, an even share among the inserters that can feed the pickup
    fn belt_fillers_of(&self, belt: &str, downstream: &str, taken: &[(ItemRef, Fraction)], listing: &mut Listing, asked: &mut Asked, path: &[&str]) -> Res<()> {
        let path = &[path, &[self.step_of(downstream)]].concat();
        for edge in self.into(belt).filter(|edge| edge.via == Via::Placement && self.build.is_drill(&edge.entity)) {
            let Some((item, hands)) = taken.iter().find(|(item, _)| *item == edge.item) else { continue };
            let count = hands.mul(&parse(self.hand_of(downstream, item)?)?)?.div(&parse(DRILL_PLAN_UNIT)?)?;
            listing.add(Transfer { entity: edge.entity.clone(), items: vec![(item.clone(), count)],
                total: count, needed: None, items_per_count: DRILL_PLAN_UNIT })?;
        }
        let direct = self.fillers(belt);
        let through_splitters = self.splitter_feeds_of(downstream);
        let mut fillers = direct.clone();
        for (filler, _) in through_splitters {
            if !fillers.contains(filler) {
                fillers.push(filler.clone());
            }
        }
        let reaches = |filler: &String, item: &ItemRef| self.carries(filler, item)
            && (direct.contains(filler) || through_splitters.iter().any(|(from, carried)| from == filler && carried == item));
        let closers: Vec<Vec<&String>> = taken.iter().map(|(item, _)| self.ring_closers(fillers.iter().filter(|f| reaches(f, item)), item, path)).collect();
        for filler in &fillers {
            let mut items: Vec<(ItemRef, Fraction)> = Vec::new();
            let mut total = parse(0.0)?;
            for ((item, hands), closers) in taken.iter().zip(&closers) {
                let feeds = |filler: &String| reaches(filler, item) && !closers.contains(&filler);
                if !feeds(filler) || self.is_listed_output(filler, item) {
                    continue;
                }
                let sharing = fillers.iter().filter(|f| feeds(f)).count() as f64;
                let hands = hands.div(&parse(sharing)?)?.mul(&parse(self.hand_of(downstream, item)?)?)?.div(&parse(self.hand_of(filler, item)?)?)?;
                items.push((item.clone(), hands));
                total = total.add(&hands)?;
            }
            if !items.is_empty() {
                let stack = self.hand_of(filler, &items[0].0)?;
                listing.add(Transfer { entity: filler.clone(), items: items.clone(), total, needed: None, items_per_count: stack })?;
                self.fillers_of(filler, &total, &items, listing, asked, path)?;
            }
        }
        Ok(())
    }

    /// beltFillersOf with the hand downstream 1 and the export step's filter (balanceMade): the belt's fillers whose
    /// first edge does not leave an output machine; item by item, an even share among those that drop the item, of which
    /// an inserter that brings the target out of a container is one, though the seed alone says what it moves
    fn export_fillers_of(&self, belt: &str, taken: &[(ItemRef, Fraction)], listing: &mut Listing, asked: &mut Asked, output_machines: &[&str], set: &[&str]) -> Res<()> {
        let included = |filler: &str| match &self.edges_of(filler).next().expect("an edge").from {
            From::Machine(m) => !output_machines.contains(&m.as_str()),
            From::Container(_) | From::Lane(_) => !set.contains(&filler),
        };
        let fillers: Vec<String> = self.fillers(belt).into_iter().filter(|f| included(f)).collect();
        let path = &[belt];
        let closers: Vec<Vec<&String>> = taken.iter().map(|(item, _)| self.ring_closers(fillers.iter().filter(|f| self.carries(f, item)), item, path)).collect();
        let mut capped = Vec::new();
        for ((item, _), closers) in taken.iter().zip(&closers) {
            let sharers: Vec<&String> = fillers.iter().filter(|f| self.carries(f, item) && !closers.contains(f)).collect();
            capped.push(match &asked.export_cycle {
                Some(cycle) => self.capped_filler_shares(&sharers, item, &summed(taken, item)?, cycle, &asked.machines, None)?,
                None => None,
            });
        }
        for filler in &fillers {
            let mut items: Vec<(ItemRef, Fraction)> = Vec::new();
            let mut total = parse(0.0)?;
            for (((item, hands), closers), capped) in taken.iter().zip(&closers).zip(&capped) {
                let feeds = |filler: &String| self.carries(filler, item) && !closers.contains(&filler);
                if !feeds(filler) || self.is_listed_output(filler, item) {
                    continue;
                }
                let sharing = fillers.iter().filter(|f| feeds(f)).count() as f64;
                let hands = match capped.iter().flatten().find(|(key, _)| key == filler) {
                    Some(_) if items.iter().any(|(listed, _)| listed == item) => continue,
                    Some((_, hands)) => *hands,
                    None => hands.div(&parse(sharing)?)?.mul(&parse(1.0)?)?.div(&parse(self.hand_of(filler, item)?)?)?,
                };
                items.push((item.clone(), hands));
                total = total.add(&hands)?;
            }
            if !items.is_empty() {
                let stack = self.hand_of(filler, &items[0].0)?;
                listing.add(Transfer { entity: filler.clone(), items: items.clone(), total, needed: None, items_per_count: stack })?;
                self.fillers_of(filler, &total, &items, listing, asked, path)?;
            }
        }
        Ok(())
    }
}

/// summedByItem: what is taken of the item in all. Two lanes of a belt that ask for one item are two entries of what is taken,
/// and a machine has its output only once to give to both. Where it cannot make an even share, its one share is for all of them.
fn summed(taken: &[(ItemRef, Fraction)], item: &ItemRef) -> Res<Fraction> {
    taken.iter().filter(|(of, _)| of == item).try_fold(Fraction::whole(0), |sum, (_, items)| sum.add(items))
}

/// partsOf: the strongly connected parts of the machine rows (Tarjan), each after every part that asks of it
fn parts_of(machines: &[String], asks: &[(String, MachineItems)]) -> Vec<Vec<String>> {
    let at = |m: &str| machines.iter().position(|x| x == m);
    let mut askers: Vec<Vec<usize>> = vec![vec![]; machines.len()];
    for (consumer, asked) in asks {
        for (machine, amount) in asked {
            if amount.to_decimal() != 0.0 {
                if let (Some(m), Some(c)) = (at(machine), at(consumer)) {
                    askers[m].push(c);
                }
            }
        }
    }
    struct Walk<'a> {
        askers: &'a [Vec<usize>],
        index: Vec<Option<usize>>,
        low: Vec<usize>,
        stack: Vec<usize>,
        on_stack: Vec<bool>,
        next: usize,
        parts: Vec<Vec<usize>>,
    }
    fn visit(w: &mut Walk, m: usize) {
        w.index[m] = Some(w.next);
        w.low[m] = w.next;
        w.next += 1;
        w.stack.push(m);
        w.on_stack[m] = true;
        for k in 0..w.askers[m].len() {
            let a = w.askers[m][k];
            match w.index[a] {
                None => {
                    visit(w, a);
                    w.low[m] = w.low[m].min(w.low[a]);
                }
                Some(i) if w.on_stack[a] => w.low[m] = w.low[m].min(i),
                Some(_) => {}
            }
        }
        if Some(w.low[m]) == w.index[m] {
            let mut part = Vec::new();
            loop {
                let member = w.stack.pop().expect("on the stack");
                w.on_stack[member] = false;
                part.push(member);
                if member == m {
                    break;
                }
            }
            part.sort();
            w.parts.push(part);
        }
    }
    let n = machines.len();
    let mut w = Walk { askers: &askers, index: vec![None; n], low: vec![0; n], stack: vec![], on_stack: vec![false; n], next: 0, parts: vec![] };
    for m in 0..n {
        if w.index[m].is_none() {
            visit(&mut w, m);
        }
    }
    w.parts.into_iter().map(|p| p.into_iter().map(|k| machines[k].clone()).collect()).collect()
}

fn asked_of<'a>(asks: &'a [(String, MachineItems)], consumer: &str) -> &'a MachineItems {
    &asks.iter().find(|(c, _)| c == consumer).expect("every machine asks").1
}

fn amount_in(asked: &MachineItems, machine: &str) -> Option<Fraction> {
    asked.iter().find(|(m, _)| m == machine).map(|(_, f)| *f)
}

fn uses_up_everything(machine: &str) -> String {
    format!("Machine {machine} is in a loop of machines that uses up everything it makes, so no amount of crafting meets the target.")
}

/// solveMade: part by part, the consumers first, a loop by Gaussian elimination on exact fractions
fn solve_made(machines: &[String], direct: &MachineItems, asks: &[(String, MachineItems)]) -> Res<MachineItems> {
    let mut made: MachineItems = Vec::new();
    let zero = |f: &Fraction| f.to_decimal() == 0.0;
    for part in parts_of(machines, asks) {
        let n = part.len();
        let mut rows: Vec<Vec<Fraction>> = Vec::new();
        for (i, row_id) in part.iter().enumerate() {
            let mut rhs = amount_in(direct, row_id).map_or_else(|| parse(0.0), Ok)?;
            for (consumer, solved) in &made {
                if !part.contains(consumer) {
                    if let Some(amount) = amount_in(asked_of(asks, consumer), row_id) {
                        rhs = rhs.add(&amount.mul(solved)?)?;
                    }
                }
            }
            let mut row = Vec::new();
            for (j, column_id) in part.iter().enumerate() {
                let a = amount_in(asked_of(asks, column_id), row_id).map_or_else(|| parse(0.0), Ok)?;
                row.push(parse(if i == j { 1.0 } else { 0.0 })?.sub(&a)?);
            }
            row.push(rhs);
            rows.push(row);
        }
        for column in 0..n {
            let pivot = (column..n).find(|&r| !zero(&rows[r][column])).ok_or_else(|| uses_up_everything(&part[column]))?;
            rows.swap(column, pivot);
            let p = rows[column][column];
            let pivot_row = rows[column].iter().map(|v| v.div(&p)).collect::<Res<Vec<_>>>()?;
            rows[column] = pivot_row.clone();
            for r in 0..n {
                if r != column && !zero(&rows[r][column]) {
                    let factor = rows[r][column];
                    rows[r] = rows[r].iter().zip(&pivot_row).map(|(v, q)| v.sub(&q.mul(&factor)?)).collect::<Res<Vec<_>>>()?;
                }
            }
        }
        for (i, id) in part.iter().enumerate() {
            made.push((id.clone(), rows[i][n]));
        }
    }
    Ok(made)
}

/// solveLed: `solve_made`, where a machine asked for several results makes what the one that needs the most crafts asks.
/// Each round lets the result that asks the most lead, until none asks more than the one that leads.
fn solve_led(machines: &[String], direct: &Asked, asks: &[(String, Asked)]) -> Res<MachineItems> {
    let mut leads: Vec<(String, ItemRef)> = Vec::new();
    let placed = || direct.placed.iter().chain(asks.iter().flat_map(|(_, asked)| &asked.placed));
    for (machine, item, _) in placed() {
        if !leads.iter().any(|(m, _)| m == machine) {
            leads.push((machine.clone(), item.clone()));
        }
    }
    let mut rounds = placed().count();
    loop {
        let led = asks.iter().map(|(m, asked)| Ok((m.clone(), asked.led(&leads)?))).collect::<Res<Vec<_>>>()?;
        let made = solve_made(machines, &direct.led(&leads)?, &led)?;
        let mut needs: Vec<(&String, &ItemRef, Fraction)> = Vec::new();
        let one = parse(1.0)?;
        for (consumer, asked) in std::iter::once((None, direct)).chain(asks.iter().map(|(m, asked)| (Some(m), asked))) {
            let times = consumer.map_or(one, |c| amount_in(&made, c).expect("every machine is solved"));
            for (machine, item, items) in &asked.placed {
                let need = items.mul(&times)?;
                match needs.iter_mut().find(|(m, i, _)| *m == machine && *i == item) {
                    Some((_, _, sum)) => *sum = sum.add(&need)?,
                    None => needs.push((machine, item, need)),
                }
            }
        }
        let mut changed = false;
        for lead in &mut leads {
            for (machine, item, need) in needs.iter().filter(|(m, _, _)| **m == lead.0) {
                let leading = needs.iter().find(|(m, i, _)| m == machine && **i == lead.1).expect("the lead is asked").2;
                if need.sub(&leading)?.numerator() > 0.0 {
                    lead.1 = (*item).clone();
                    changed = true;
                }
            }
        }
        if !changed {
            return Ok(made);
        }
        // only a loop that gives back all it takes can go on raising what is asked
        rounds = rounds.checked_sub(1).ok_or_else(|| uses_up_everything(&leads[0].0))?;
    }
}

/// machineLoaders: the machine rows solved, then each machine's loaders from the machines asked directly back
fn machine_loaders(view: &View, direct: &mut Asked, include_fuel: bool) -> Res<(Listing, MachineItems)> {
    let machines: Vec<String> = view.build.machines.iter().map(|m| m.key.clone()).collect();
    let mut asks: Vec<(String, Asked)> = Vec::new();
    for m in &machines {
        let mut asked = Asked::of(m);
        view.loaders_of(m, &parse(1.0)?, &mut Listing::default(), &mut asked, include_fuel, None)?;
        asks.push((m.clone(), asked));
    }
    let fueled = if include_fuel { fueled_from_outside(view, &mut asks)? } else { vec![] };
    // what is taken straight from a machine that is asked for a by-product too is one more result that may need the most crafts
    let mut all: Vec<&mut Asked> = std::iter::once(&mut *direct).chain(asks.iter_mut().map(|(_, asked)| asked)).collect();
    let placed: Vec<String> = all.iter().flat_map(|asked| &asked.placed).map(|(m, _, _)| m.clone()).collect();
    for m in placed.iter().filter_map(|m| view.build.machine(m)).filter(|m| m.target.is_none()) {
        for asked in &mut all {
            let Some(at) = asked.machines.iter().position(|(machine, _)| *machine == m.key) else { continue };
            let (machine, items) = asked.machines.remove(at);
            asked.placed.push((machine, m.main().clone(), items));
        }
    }
    let made = solve_led(&machines, direct, &asks)?;
    let mut listing = Listing::default();
    let mut listed: Vec<String> = Vec::new();
    #[allow(clippy::too_many_arguments)]
    fn list(machine: &str, view: &View, made: &[(String, Fraction)], asks: &[(String, Asked)], listing: &mut Listing, listed: &mut Vec<String>, include_fuel: bool, fueled: &[String]) -> Res<()> {
        if listed.iter().any(|m| m == machine) {
            return Ok(());
        }
        listed.push(machine.to_string());
        let items = made.iter().find(|(m, _)| m == machine).map_or_else(|| parse(0.0), |(_, f)| Ok(*f))?;
        if items.to_decimal() <= 0.0 {
            return Ok(());
        }
        view.loaders_of(machine, &items, listing, &mut Asked::default(), include_fuel, None)?;
        if fueled.iter().any(|m| m == machine) { view.fuel_suppliers_of(machine, &items, listing, &mut Asked::default())?; }
        for next in asks.iter().find(|(m, _)| m == machine).expect("every machine asks").1.asked_machines() {
            list(next, view, made, asks, listing, listed, include_fuel, fueled)?;
        }
        Ok(())
    }
    for m in direct.asked_machines() {
        list(m, view, &made, &asks, &mut listing, &mut listed, include_fuel, &fueled)?;
    }
    Ok((listing, made))
}

/// fueledFromOutside: adds what the fuel-only inserters ask to the machines whose fuel no machine makes that they supply
/// themselves, and returns those. A machine in such a loop is planned without its fuel: it burns part of what is planned.
fn fueled_from_outside(view: &View, asks: &mut [(String, Asked)]) -> Res<Vec<String>> {
    let mut fuel_asks: Vec<(String, Asked)> = Vec::new();
    for (machine, _) in asks.iter() {
        let mut asked = Asked::default();
        view.fuel_suppliers_of(machine, &parse(1.0)?, &mut Listing::default(), &mut asked)?;
        fuel_asks.push((machine.clone(), asked));
    }
    let next = |machine: &str| -> Vec<&String> {
        asks.iter().chain(&fuel_asks).filter(|(m, _)| m == machine).flat_map(|(_, asked)| asked.asked_machines()).collect()
    };
    let mut fueled = Vec::new();
    for (machine, asked) in &fuel_asks {
        let mut reached: Vec<&String> = asked.asked_machines().collect();
        let mut at = 0;
        while at < reached.len() {
            for m in next(reached[at]) { if !reached.contains(&m) { reached.push(m); } }
            at += 1;
        }
        if !reached.contains(&machine) { fueled.push(machine.clone()); }
    }
    for (machine, asked) in asks.iter_mut().filter(|(machine, _)| fueled.contains(machine)) {
        view.fuel_suppliers_of(machine, &parse(1.0)?, &mut Listing::default(), asked)?;
    }
    Ok(fueled)
}

/// fuelRoundedUp with no fuel: the hands as they are, items of no hand dropped, the total summed again, `needed` set
fn fuel_rounded_up(with_fuel: &Transfer, without_fuel: Option<&Transfer>) -> Res<Transfer> {
    let cycles = without_fuel.map_or(1.0, |t| t.total.denominator());
    let mut items = Vec::new();
    for (item, hands) in &with_fuel.items {
        let exact = match without_fuel.and_then(|t| t.items.iter().find(|(i, _)| i == item)) {
            Some((_, h)) => *h,
            None => parse(0.0)?,
        };
        let for_fuel = hands.to_decimal() - exact.to_decimal();
        let rounded = if for_fuel <= 1e-9 {
            exact
        } else {
            let parts = cycles.max(exact.denominator());
            exact.add(&Fraction::of((for_fuel * parts - 1e-9).ceil(), parts)?)?
        };
        if rounded.to_decimal() > 0.0 {
            items.push((item.clone(), rounded));
        }
    }
    let mut total = parse(0.0)?;
    for (_, h) in &items {
        total = total.add(h)?;
    }
    Ok(Transfer { entity: with_fuel.entity.clone(), items, total, needed: Some(with_fuel.total), items_per_count: with_fuel.items_per_count })
}

/// One output machine's seed: its machine, takers (entity, hand, part of its output swings) and feeders (entity, hand)
struct OutputSeed {
    machine: String,
    takers: Vec<(String, f64, Fraction)>,
    feeders: Vec<(String, f64)>,
}

struct MadeBalance {
    transfers: Vec<Transfer>,
    made: MachineItems,
}

/// balanceMade; `cycle_ticks` the seed's, exact, for the export belts
fn balance_made(view: &View, item: &ItemRef, outputs: &[OutputSeed], swings: &Fraction, hand: f64, cycle_ticks: &Fraction,
    shares: &std::collections::HashMap<&str, Fraction>) -> Res<MadeBalance> {
    let mut listing = Listing::default();
    let mut direct = Asked::default();
    for o in outputs {
        let swings = shares.get(o.machine.as_str()).unwrap_or(swings);
        for (entity, h, part) in &o.takers {
            let hands = swings.mul(part)?;
            listing.add(Transfer { entity: entity.clone(), items: vec![(item.clone(), hands)], total: hands, needed: None, items_per_count: *h })?;
        }
        if !o.feeders.is_empty() {
            let per_feeder = swings.mul(&parse(hand)?)?.div(&parse(o.feeders.len() as f64)?)?;
            for (entity, h) in &o.feeders {
                let hands = per_feeder.div(&parse(*h)?)?;
                listing.add(Transfer { entity: entity.clone(), items: vec![(item.clone(), hands)], total: hands, needed: None, items_per_count: *h })?;
            }
        }
        ask(&mut direct.machines, &o.machine, swings.mul(&parse(hand)?)?)?;
    }
    let takers = outputs.iter()
        .flat_map(|o| o.takers.iter().map(|(key, _, _)| key).chain(o.feeders.iter().map(|(key, _)| key))).cloned().collect();
    finish_balance(view, listing, direct, cycle_ticks, &[(item.clone(), takers)])
}

/// exportFillersOf and askedLoadersOf: the export belts, then the loaders of every machine that something is asked of
fn finish_balance(view: &View, mut listing: Listing, mut direct: Asked, cycle_ticks: &Fraction, listed_output: &[(ItemRef, Vec<String>)]) -> Res<MadeBalance> {
    // export belts: what consumers outside the build take off them, one entry a listed lane with a
    // consumption, from the fillers other than the target's own, in hands of 1 downstream
    let output_machines: Vec<String> = direct.machines.iter().map(|(machine, _)| machine.clone()).chain(view.targets.iter().map(|m| m.to_string())).collect();
    let output_machines: Vec<&str> = output_machines.iter().map(String::as_str).collect();
    // first, as an item that two lanes ask for is then added to one amount
    if view.destroyed {
        view.ask_less_of(&mut listing, &mut direct)?;
    }
    direct.export_cycle = Some(*cycle_ticks);
    for (belt, lanes) in &view.build.belt_lane_exports {
        // the takers of a destroyed item's results that drop onto the belt: what they bring is set, the others share the rest
        let set: Vec<&str> = view.listed_output.iter().flat_map(|(_, takers)| takers).map(String::as_str)
            .filter(|key| view.build.inserters.iter().any(|a| a.key == *key && a.sink == *belt)).collect();
        let mut left: Vec<(ItemRef, Fraction)> = Vec::new();
        for t in listing.0.iter().filter(|t| set.contains(&t.entity.as_str())) {
            for (item, hands) in &t.items {
                left.push((item.clone(), hands.mul(&parse(view.hand_of(&t.entity, item)?)?)?));
            }
        }
        let mut consumed: Vec<(ItemRef, Fraction)> = Vec::new();
        for (lane_item, consumption) in lanes {
            if let (Some(lane_item), Some(c)) = (lane_item, consumption.filter(|&c| c > 0.0)) {
                let mut hands = Fraction::of_lane_rate(c)?.mul(cycle_ticks)?.div(&parse(60.0)?)?;
                for (_, part) in left.iter_mut().filter(|(item, _)| item == lane_item) {
                    let taken = if part.sub(&hands)?.numerator() > 0.0 { hands } else { *part };
                    (*part, hands) = (part.sub(&taken)?, hands.sub(&taken)?);
                }
                if hands.numerator() > 0.0 {
                    consumed.push((lane_item.clone(), hands));
                }
            }
        }
        if !consumed.is_empty() {
            let export_view = View { listed_output, destroyed: view.destroyed, targets: view.targets.clone(), ..View::of(view.build, &[]) };
            export_view.export_fillers_of(belt, &consumed, &mut listing, &mut direct, &output_machines, &set)?;
        }
    }
    direct.export_cycle = None;
    if direct.asked_machines().next().is_none() {
        return Ok(MadeBalance { transfers: listing.0, made: vec![] });
    }
    let (without_fuel, _) = machine_loaders(view, &mut direct, false)?;
    let (with_fuel, made) = machine_loaders(view, &mut direct, true)?;
    for planned in &with_fuel.0 {
        listing.add(fuel_rounded_up(planned, without_fuel.get(&planned.entity))?)?;
    }
    Ok(MadeBalance { transfers: listing.0, made })
}

/// computeLCM: the lcm of the hands' denominators, as doubles; under a rate pair by
/// `exactCycleLcm` (setpoint-rate.ts 84-89: operands safe positive integers, the lcm refused past safe integers)
fn lcm_of(transfers: &[Transfer], exact: Option<(f64, f64)>) -> Res<f64> {
    let mut cycles = 1.0;
    for (_, hands) in transfers.iter().flat_map(|t| &t.items) {
        let d = hands.denominator();
        cycles = match exact {
            Some(rate) => exact_cycle_lcm(cycles, d, rate)?,
            None => lcm(cycles, d),
        };
    }
    Ok(cycles)
}

/// `exactCycleLcm` (setpoint-rate.ts 84-89)
fn exact_cycle_lcm(a: f64, b: f64, (n, d): (f64, f64)) -> Res<f64> {
    let message = || format!("The number of output cycles at {n}/{d} items/s exceeds exact precision.");
    if !(safe_positive(a) && safe_positive(b)) {
        return Err(message());
    }
    let (x, y) = (a as u128, b as u128);
    let (mut p, mut q) = (x, y);
    while q != 0 {
        (p, q) = (q, p % q);
    }
    let lcm = x / p * y;
    if lcm > 9007199254740991 {
        return Err(message());
    }
    Ok(lcm as f64)
}

/// `outputEndsOf` (shared-lane-verdict.ts 1139-1148): the target's item and the numbers of the inserters its share is
/// counted at (`targetInsertersOf` each of `targetMachinesOf`); None where they cannot be worked out (a refused output path)
pub fn output_ends(b: &PlanBuild, s: &Setpoint) -> Option<(ItemRef, Vec<u64>)> {
    let item = &s.item;
    let mut keys: Vec<String> = Vec::new();
    for m in &b.machines {
        let of: Vec<String> = if s.destroyed {
            if !m.takes(item) {
                continue;
            }
            b.bringing_in(m, item).iter().map(|a| a.key.clone()).collect()
        } else {
            if m.main() != item {
                continue;
            }
            b.build_output_inserters_of(m).ok()?.iter().map(|a| a.key.clone()).collect()
        };
        keys.extend(of);
    }
    let numbers = keys.iter().map(|k| k.rsplit_once(':').and_then(|(_, n)| n.parse().ok())).collect::<Option<Vec<u64>>>()?;
    Some((item.clone(), numbers))
}

/// The plan of a prepared build: `crafts` are the prepared World's craft counts by machine, in the config's order
/// `crafts_with_backpressure` makes `craftsWithBackpressure`'s second prepare, asked only where the plan needs it
pub fn plan_of(
    b: &PlanBuild,
    s: &Setpoint,
    o: &PlanOverrides,
    crafts: &[i64],
    fractional_swings: bool,
    crafts_with_backpressure: &mut dyn FnMut() -> Res<Vec<i64>>,
) -> Res<Plan> {
    if s.destroyed {
        return destroyed_plan_of(b, s, o);
    }
    assert_result_targets_supported(b)?;
    let item = &s.item;
    // targetMachinesOf (made), in the registry's order, which is the context's
    let targets: Vec<&PlanMachine> = b.machines.iter().filter(|m| m.main() == item).collect();
    if targets.is_empty() {
        return Err(format!("No machine with output {} found", item_label_in_error(&Value::Null, item)));
    }
    if targets[0].outputs[0].stack.is_none() {
        return fluid_plan_of(b, s, o, &targets);
    }
    // returnedTargetRefusal
    for m in &targets {
        let Some(target) = &m.target else { continue };
        let takers: Vec<&PlanInserter> = b.inserters.iter().filter(|a| a.source == *target && a.carries(item)).collect();
        if takers.is_empty() || !b.build_output_inserters_of(m)?.is_empty() || takers.iter().any(|t| t.sink != m.key) || !m.takes(item) {
            continue;
        }
        return Err(format!("{}: a target made that the build takes all back (returnedTargetRefusal)", m.key));
    }
    // the output inserters: every taker of the target, once, in the registry's order; one of them per machine
    let mut all: Vec<&PlanInserter> = Vec::new();
    let mut ids_by_machine: Vec<Vec<String>> = Vec::new();
    for m in &targets {
        let ids: Vec<String> = b.build_output_inserters_of(m)?.iter().map(|a| a.key.clone()).collect();
        for a in b.inserters.iter().filter(|a| ids.contains(&a.key)) {
            if !all.iter().any(|x| x.key == a.key) {
                all.push(a);
            }
        }
        ids_by_machine.push(ids);
    }
    let mut output_inserters: Vec<&PlanInserter> = Vec::new();
    for (m, ids) in targets.iter().zip(&ids_by_machine) {
        output_inserters.push(all.iter().copied().find(|a| ids.contains(&a.key)).ok_or(format!("No inserter with source machine {} found", m.key))?);
    }
    // swingsMadeOf over the prepare's crafts
    let main_per_craft = |m: &PlanMachine| per_craft(&m.outputs[0], m.productivity);
    let swings_made = |crafts: &[i64]| -> Res<Fraction> {
        let mut fewest: Option<Fraction> = None;
        for (m, a) in targets.iter().zip(&output_inserters) {
            let index = b.machines.iter().position(|x| x.key == m.key).expect("a machine");
            let crafted = main_per_craft(m)?.mul(&parse(crafts[index] as f64)?)?;
            let swings = crafted.div(&parse(a.hand_for(item))?)?;
            if fewest.is_none_or(|f| swings.to_decimal() < f.to_decimal()) {
                fewest = Some(swings);
            }
        }
        Ok(fewest.expect("an output machine"))
    };
    let fractional_start = swings_made(crafts)?;
    // craftsWithBackpressure: where belts feed the build, the lanes are not all dead ends, no count is forced and the
    // swings are whole, a second prepare on every lane a dead end gives the crafts (the caller makes it)
    let belt_fed = b.inserters.iter().any(|a| a.source.starts_with("belt:"));
    let forced = o.terminal_swing_count.filter(|_| !o.internal_terminal_swing_count);
    let backpressure = belt_fed && !fractional_swings && forced.is_none() && !every_input_lane_is_dead_end(b, o.backed_up_belts);
    let max_swings = match forced {
        Some(n) => parse(n)?,
        None if backpressure => swings_made(&crafts_with_backpressure()?)?,
        None => fractional_start,
    };
    // createMadePlan
    let first_hands: Vec<&PlanInserter> = targets
        .iter()
        .map(|m| b.build_output_inserters_of(m)?.first().copied().ok_or(format!("No inserter found that takes output from machine {}", m.key)))
        .collect::<Res<_>>()?;
    let stack = first_hands[0].hand_for(item);
    if first_hands.iter().any(|a| a.hand_for(item) != stack) {
        return Err("All output inserters must have the same stack size.".into());
    }
    // the swings a cycle: with fractional swings the fraction itself (the override, else what the machines made)
    let mut output_swing_pruning = None;
    let swings = if fractional_swings {
        match o.terminal_swing_count {
            Some(n) => parse(n)?,
            None => max_swings,
        }
    } else {
        let mut whole = if max_swings.to_decimal() >= 2.0 { max_swings.to_decimal().floor() } else { 1.0 };
        if let Some(n) = o.terminal_swing_count {
            whole = n;
        }
        if whole.fract() != 0.0 || !whole.is_finite() {
            return Err(format!("Swings per single output cycle must be an integer but got {whole}"));
        }
        if let Some((limit, wait)) = &o.output_swing_limit {
            let allowed = |count| limit.known_wait(count).is_none_or(|bound| bound <= *wait);
            let requested = whole as u64;
            let skipped = (1..=limit.through_count.min(requested)).filter(|&count| !allowed(count)).collect();
            if !allowed(requested) {
                if o.terminal_swing_count.is_some() {
                    return Err("NO_ALLOWED_OUTPUT_SWING_COUNT".into());
                }
                whole = (1..requested).rev().find(|&count| allowed(count))
                    .ok_or("NO_ALLOWED_OUTPUT_SWING_COUNT")? as f64;
            }
            output_swing_pruning = Some((*wait, skipped));
        }
        parse(whole)?
    };
    // kept as a fraction; under a rate pair the exact units and the exact product (output-cycle.ts 247-253)
    let total_duration_ticks = match s.exact {
        Some(rate) => {
            let tick_rate = exact_copy_tick(rate, s.copies)?;
            let numerators = [stack, targets.len() as f64, tick_rate.denominator(), swings.numerator()];
            exact_period(rate, &numerators, &[tick_rate.numerator(), swings.denominator()], "an output cycle")?
        }
        None => {
            let tick_rate = parse(s.items_per_second)?.div(&parse(60.0)?)?.div(&parse(s.copies)?)?;
            parse(stack)?.div(&tick_rate.div(&parse(targets.len() as f64)?)?)?.mul(&swings)?
        }
    };
    // madeTargetBalance
    let view = View::of(b, &targets);
    let mut seeds = Vec::new();
    for m in &targets {
        let (feeders, from_containers) = b.output_path_of(m)?;
        let takers = PlanBuild::output_parts_of(&feeders, &from_containers)?;
        if takers.is_empty() {
            return Err(format!("Output machine {} must have at least one dedicated output inserter, but found 0.", m.key));
        }
        let first = takers[0].0.hand_for(m.main());
        if takers.iter().any(|(a, _)| a.hand_for(m.main()) != first) {
            return Err(format!("All output inserters from machine {} must have the same stack size.", m.key));
        }
        seeds.push(OutputSeed {
            machine: m.key.clone(),
            takers: takers.iter().map(|(a, part)| (a.key.clone(), a.hand_for(m.main()), *part)).collect(),
            feeders: if from_containers.is_empty() { vec![] } else { feeders.iter().map(|a| (a.key.clone(), a.hand_for(m.main()))).collect() },
        });
    }
    let groups = output_shares::recipe_shares_of(b, &targets, stack)?;
    let balance = |shares: &std::collections::HashMap<&str, Fraction>| {
        balance_made(&view, item, &seeds, &swings, stack, &total_duration_ticks, shares)
    };
    let all_output_inserters = all.iter().map(|a| a.key.clone()).collect::<Vec<_>>();
    let MadeBalance { transfers, made } = if o.equal_output_shares && !groups.is_empty() {
        let equal = balance(&std::collections::HashMap::new())?;
        output_shares::check_equal_transfers(b, &groups, &swings, &total_duration_ticks, stack, s.exact, o, &equal)?;
        equal
    } else {
        output_shares::allocate_output_transfers(&groups, &swings, &total_duration_ticks, stack, s.exact, o, fractional_swings,
            &balance)?
    };
    if let Some(refusal) = by_product_short::refusal(b, &made, &transfers, &total_duration_ticks) {
        return Err(refusal);
    }
    let unused = unused_machines::unused_machines(b, &targets, &made, &transfers);
    // the swing distributions of fractional swings over `cycle_multiplier` sub-cycles (read by the planner's controls),
    // by entity in the transfers' order
    let mut cycle_multiplier = None;
    let mut swing_distribution = Vec::new();
    if fractional_swings {
        let multiplier = lcm_of(&transfers, s.exact)?;
        if multiplier > 1.0 {
            for t in &transfers {
                // a refusal of the insertion limits names the output swings a cycle the plan was made at, which
                // TypeScript's error carries (`distributionsAt`), so that the caller can throw the same error
                let checked = check_swing_distribution(b, t, multiplier).map_err(|e| {
                    if e.contains(FRACTIONAL_REFUSAL) {
                        format!("{e} Planned at {}/{} output swings a cycle.", swings.numerator(), swings.denominator())
                    } else {
                        e
                    }
                })?;
                swing_distribution.push((t.entity.clone(), checked));
            }
            cycle_multiplier = Some(multiplier);
        }
    }
    // assertBeltFillersPlanned
    for a in b.inserters.iter().filter(|a| a.sink.starts_with("belt:")) {
        if !transfers.iter().any(|t| t.entity == a.key) && !by_product_only(b, a) {
            return Err(belt_filler_refusal(&view, a, &[]));
        }
    }
    let computed_lcm = lcm_of(&transfers, s.exact)?;
    let recipe_lcm = o.lcm.unwrap_or(computed_lcm);
    let mut plan = Plan {
        fluid_pacing: None,
        exact: s.exact,
        output_machines: targets.iter().map(|m| m.key.clone()).collect(),
        output_inserters: output_inserters.iter().map(|a| a.key.clone()).collect(),
        all_output_inserters,
        transfers,
        fluid_per_cycle: None,
        total_duration_ticks,
        fractional_start: Some(fractional_start),
        swings,
        has_output_shares: !groups.is_empty(),
        swings_overridden: forced.is_some(),
        output_swing_pruning,
        cycle_multiplier,
        swing_distribution,
        computed_lcm,
        recipe_lcm,
        inserter_clocks: Ok(vec![]),
        first_output_end: output_inserters[0].source.clone(),
        counted_at_sink: false,
        made_item: Some(item.clone()),
        unused,
    };
    plan.inserter_clocks = plan.window_cycle_ticks().and_then(|w| unplanned_inserter_clocks(b, w, None, &plan.off()));
    Ok(plan)
}

fn fluid_plan_of(b: &PlanBuild, s: &Setpoint, o: &PlanOverrides, targets: &[&PlanMachine]) -> Res<Plan> {
    let mut direct = Asked::default();
    let mut fluid_per_cycle = parse(0.0)?;
    let mut payout_cycles = 1.0;
    for m in targets {
        let produced = per_craft(&m.outputs[0], m.productivity)?;
        fluid_per_cycle = fluid_per_cycle.add(&produced)?;
        ask(&mut direct.machines, &m.key, produced)?;
        payout_cycles = exact_cycle_lcm(payout_cycles, parse(m.productivity)?.div(&parse(100.0)?)?.denominator(), s.exact.unwrap_or((s.items_per_second, 1.0)))?;
    }
    let total_duration_ticks = match s.exact {
        Some(rate) => {
            let tick_rate = exact_copy_tick(rate, s.copies)?;
            exact_period(rate, &[fluid_per_cycle.numerator(), tick_rate.denominator()],
                &[fluid_per_cycle.denominator(), tick_rate.numerator()], "an output cycle")?
        }
        None => fluid_per_cycle.div(&parse(s.items_per_second)?.div(&parse(60.0)?)?.div(&parse(s.copies)?)?)?,
    };
    let fluid_pacing = b.fluid_layout.as_deref().map(|layout|
        crate::fluid::pacing::Pacing::of(layout, b, s, total_duration_ticks)).transpose()?;
    if let Some(pacing) = &fluid_pacing {
        direct.machines.clear();
        for (id, crafts) in &pacing.crafts {
            let machine = b.machine(id).ok_or_else(|| format!("missing machine {id}"))?;
            let amount = per_craft(&machine.outputs[0], machine.productivity)?.mul(crafts)?;
            ask(&mut direct.machines, id, amount)?;
        }
        for factor in pacing.phase_multiplier()? {
            payout_cycles = exact_cycle_lcm(payout_cycles, factor, s.exact.unwrap_or((s.items_per_second, 1.0)))?;
        }
        payout_cycles = exact_cycle_lcm(payout_cycles, total_duration_ticks.denominator(), s.exact.unwrap_or((s.items_per_second, 1.0)))?;
    }
    let mut transfers = Listing(finish_balance(&View::of(b, targets), Listing::default(), direct, &total_duration_ticks, &[])?.transfers);
    for machine in targets {
        for item in &machine.outputs[1..] {
            let mut remaining = per_craft(item, machine.productivity)?;
            let mut outlets = Vec::new();
            for taker in b.inserters.iter().filter(|a| a.source == machine.key && a.carries(&item.item)) {
                if let Some(t) = transfers.get(&taker.key) {
                    if let Some((_, hands)) = t.items.iter().find(|(name, _)| *name == item.item) {
                        remaining = remaining.sub(&hands.mul(&parse(taker.hand_for(&item.item))?)?)?;
                    }
                } else {
                    outlets.push(taker);
                }
            }
            if remaining.numerator() <= 0.0 || outlets.is_empty() { continue; }
            let per_outlet = remaining.div(&parse(outlets.len() as f64)?)?;
            for outlet in outlets {
                let stack = outlet.hand_for(&item.item);
                let hands = per_outlet.div(&parse(stack)?)?;
                transfers.add(Transfer { entity: outlet.key.clone(), items: vec![(item.item.clone(), hands)], total: hands, needed: None, items_per_count: stack })?;
            }
        }
    }
    let transfers = transfers.0;
    let hand_cycles = lcm_of(&transfers, s.exact)?;
    let precision = s.exact.unwrap_or((s.items_per_second, 1.0));
    let computed_lcm = exact_cycle_lcm(hand_cycles, payout_cycles, precision)?;
    let recipe_lcm = exact_cycle_lcm(o.lcm.unwrap_or(computed_lcm), payout_cycles, precision)?;
    let mut plan = Plan {
        fluid_pacing,
        exact: s.exact,
        output_machines: targets.iter().map(|m| m.key.clone()).collect(),
        output_inserters: vec![],
        all_output_inserters: vec![],
        transfers,
        fluid_per_cycle: Some(fluid_per_cycle),
        total_duration_ticks,
        fractional_start: None,
        swings: parse(0.0)?,
        has_output_shares: false,
        swings_overridden: false,
        output_swing_pruning: None,
        cycle_multiplier: None,
        swing_distribution: vec![],
        computed_lcm,
        recipe_lcm,
        inserter_clocks: Ok(vec![]),
        first_output_end: targets[0].key.clone(),
        counted_at_sink: false,
        made_item: None,
        unused: vec![],
    };
    plan.inserter_clocks = plan.window_cycle_ticks().and_then(|w| unplanned_inserter_clocks(b, w, None, &[]));
    Ok(plan)
}

// ---- a target that counts an item destroyed ----

/// The longest window cycle the windows of results are planned on (exhaust.ts `EXHAUST_WINDOW_CYCLE_BUDGET_TICKS`)
const EXHAUST_WINDOW_CYCLE_BUDGET_TICKS: f64 = 24_000.0;
/// Hands of the target a cycle a machine is brought, at most, for a cycle of whole ticks (planner/exhaust.ts)
const MAX_DESTROYED_CYCLE_HANDS: f64 = 1000.0;

impl PlanBuild {
    /// insertersBringingIn: into the machine, carrying the item, from an infinity chest that gives it or from another
    /// chest or a belt that the build does not put the item into
    fn bringing_in(&self, m: &PlanMachine, item: &ItemRef) -> Vec<&PlanInserter> {
        let filled = |key: &str| self.inserters.iter().any(|a| a.sink == key && a.carries(item))
            || self.drills.iter().any(|d| d.target == key && d.item == *item)
            || self.machines.iter().any(|x| x.target.as_deref() == Some(key) && x.outputs.iter().any(|o| o.item == *item));
        self.inserters.iter().filter(|a| a.sink == m.key && a.carries(item) && !self.is_machine(&a.source)
            && (self.is_constant_supply_of(&a.source, item) || !filled(&a.source))).collect()
    }

    /// resultTakersOf: out of the machine's result target, carrying the item
    fn result_takers(&self, m: &PlanMachine, item: &ItemRef) -> Vec<&PlanInserter> {
        match &m.target {
            None => vec![],
            Some(t) => self.inserters.iter().filter(|a| a.source == *t && a.carries(item)).collect(),
        }
    }

    /// destroyedTargetCrafts: what is brought over what a craft uses of it less what comes back into the machine
    fn destroyed_crafts(&self, m: &PlanMachine, item: &ItemRef, brought: &Fraction) -> Res<Fraction> {
        let takers = self.result_takers(m, item);
        let back = takers.iter().filter(|a| a.sink == m.key).count();
        if back != 0 && back != takers.len() {
            return Err(format!("{}: of the inserters that take {} out of its result target, some bring it back and some take it elsewhere", m.key, item_label_in_error(&Value::Null, item)));
        }
        let returned = match m.outputs.iter().find(|o| &o.item == item) {
            Some(o) if back > 0 => per_craft(o, m.productivity)?,
            _ => parse(0.0)?,
        };
        let used = parse(m.ingredients.iter().find(|(i, _)| i == item).ok_or(format!("{} takes no {}", m.key, item_label_in_error(&Value::Null, item)))?.1)?;
        if !(used.to_decimal() > returned.to_decimal()) {
            return Err(format!("{} gives back as much {} as it uses: it destroys none", m.key, item_label_in_error(&Value::Null, item)));
        }
        brought.div(&used.sub(&returned)?)
    }
}

/// destroyedTargetBalance and balanceDestroyed: each machine brought `hands` hands, its results taken out at what its
/// crafts give, its other ingredients and fuel as any machine's; then the export belts of a cycle of `cycle_ticks`
fn balance_destroyed(view: &View, machines: &[&PlanMachine], item: &ItemRef, hands: &Fraction, cycle_ticks: &Fraction) -> Res<Vec<Transfer>> {
    let b = view.build;
    struct Seed<'a> {
        machine: &'a PlanMachine,
        bringing: Vec<String>,
        crafts: Fraction,
        results: Vec<(ItemRef, Vec<String>)>,
    }
    let mut seeds = Vec::new();
    for &m in machines {
        if m.target.is_none() || !m.places_results {
            return Err(format!("{} destroys {}, which is planned for a machine that places its results itself into a container only", m.key, item_label_in_error(&Value::Null, item)));
        }
        let bringing = b.bringing_in(m, item);
        let Some(first) = bringing.first() else {
            return Err(format!("{}: no inserter brings {} into it from outside the build", m.key, item_label_in_error(&Value::Null, item)));
        };
        let hand = first.hand_for(item);
        if let Some(a) = bringing.iter().find(|a| a.hand_for(item) != hand) {
            return Err(format!("{}: the inserters that bring {} in have hands of {hand} and {}; they have to be the same", m.key, item_label_in_error(&Value::Null, item), a.hand_for(item)));
        }
        let crafts = b.destroyed_crafts(m, item, &hands.mul(&parse(hand)?)?)?;
        let mut results = Vec::new();
        for o in &m.outputs {
            let takers = b.result_takers(m, &o.item);
            if takers.is_empty() {
                return Err(format!("{} places {} into its result target, and no inserter takes it out: it fills up", m.key, item_label_in_error(&Value::Null, &o.item)));
            }
            if let Some(a) = takers.iter().find(|a| b.is_machine(&a.sink) && a.sink != m.key) {
                return Err(format!("{} takes {} out of the result target into another machine, which is not planned yet", a.key, item_label_in_error(&Value::Null, &o.item)));
            }
            results.push((o.item.clone(), takers.iter().map(|a| a.key.clone()).collect()));
        }
        seeds.push(Seed { machine: m, bringing: bringing.iter().map(|a| a.key.clone()).collect(), crafts, results });
    }
    let mut listing = Listing::default();
    for s in &seeds {
        for entity in &s.bringing {
            let h = hands.div(&parse(s.bringing.len() as f64)?)?;
            listing.add(Transfer { entity: entity.clone(), items: vec![(item.clone(), h)], total: h, needed: None, items_per_count: view.hand_of(entity, item)? })?;
        }
        for (result, takers) in &s.results {
            let per_taker = view.per_craft_of(&s.machine.key, Some(result))?.mul(&s.crafts)?.div(&parse(takers.len() as f64)?)?;
            for taker in takers {
                let stack = view.hand_of(taker, result)?;
                let h = per_taker.div(&parse(stack)?)?;
                listing.add(Transfer { entity: taker.clone(), items: vec![(result.clone(), h)], total: h, needed: None, items_per_count: stack })?;
            }
        }
        let items = s.crafts.mul(&view.per_craft_of(&s.machine.key, None)?)?;
        let mut others = Listing::default();
        view.loaders_of(&s.machine.key, &items, &mut others, &mut Asked::default(), true, Some(item))?;
        for planned in others.0 {
            listing.add(planned)?;
        }
    }
    // the machines behind an export belt are asked for nothing that the takers of the results bring
    let listed_output: Vec<(ItemRef, Vec<String>)> = seeds.into_iter().flat_map(|s| s.results).collect();
    let export_view = View { listed_output: &listed_output, destroyed: true, targets: view.targets.clone(), ..View::of(b, &[]) };
    let transfers = finish_balance(&export_view, listing, Asked::default(), cycle_ticks, &listed_output)?.transfers;
    export_view.assert_something_to_bring(&transfers)?;
    Ok(transfers)
}

/// The top of countDistribution's support (random-margins.ts 73-122): the last count of the binomial's window
/// (`binomialPmf`: 12 standard deviations over the mean, at most the trials), scaled as the result's shape scales it.
/// Only sqrt, ceil and min: correctly rounded on both sides. The normal shape (amount, chance and extra together) is
/// refused by name: no result of the game data has it.
fn top_count(o: &PlanOutput, rolls: f64) -> Res<f64> {
    let trials = (rolls - 1e-9).ceil();
    if trials >= 1e12 {
        return Err(format!("{} rolls of {}: a support too wide for the bound of the exhaust arithmetic", trials, item_label_in_error(&Value::Null, &o.item)));
    }
    let last = |p: f64| -> f64 {
        if trials <= 0.0 || p <= 0.0 {
            0.0
        } else if p >= 1.0 {
            trials
        } else {
            let mean = trials * p;
            let sd = (mean * (1.0 - p)).sqrt();
            libm::fminimum(trials, (mean + 12.0 * sd).ceil() + 1.0)
        }
    };
    if o.amount == 0.0 {
        Ok(last(o.chance * o.extra))
    } else if o.chance >= 1.0 {
        Ok(last(o.extra) + o.amount * trials)
    } else if o.extra == 0.0 {
        Ok(last(o.chance) * o.amount)
    } else {
        Err(format!("{}: a result of amount, chance and extra together (countDistribution's normal amount)", item_label_in_error(&Value::Null, &o.item)))
    }
}

/// takerGroupsOf's checks (exhaust.ts 288-318): every result taken, the takers of a result taking the same results with
/// the same hands and swing ticks; the groups' results in the recipe's order
fn taker_groups(b: &PlanBuild, m: &PlanMachine) -> Res<Vec<Vec<usize>>> {
    let target = m.target.as_deref().expect("a result target");
    let takers_from: Vec<&PlanInserter> = b.inserters.iter().filter(|a| a.source == target).collect();
    let items_of = |a: &PlanInserter| -> Vec<usize> { (0..m.outputs.len()).filter(|&k| a.carries(&m.outputs[k].item)).collect() };
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for o in &m.outputs {
        let takers: Vec<&&PlanInserter> = takers_from.iter().filter(|a| a.carries(&o.item)).collect();
        let Some(first) = takers.first() else {
            return Err(format!("{} places {} into {target}, and no inserter takes it out: it fills up", m.key, item_label_in_error(&Value::Null, &o.item)));
        };
        let items = items_of(first);
        if takers.iter().any(|a| items_of(a) != items) {
            return Err(format!("{}: {} is taken out of {target} by inserters that take different results", m.key, item_label_in_error(&Value::Null, &o.item)));
        }
        if !groups.contains(&items) {
            let hand_of = |a: &PlanInserter| items.iter().map(|&k| a.hand_for(&m.outputs[k].item)).fold(f64::INFINITY, libm::fminimum);
            let (hand, swing) = (hand_of(first), first.swing_ticks);
            if takers.iter().any(|a| a.swing_ticks != swing || hand_of(a) != hand) {
                return Err(format!("{}: the inserters that take its results out of {target} have different hands or swing times", m.key));
            }
            groups.push(items);
        }
    }
    Ok(groups)
}

/// resultsFitContainer (exhaust.ts 484-499) decided without the quantile: true where the result target's room is not
/// known (no slot chest), or where the top of every result's support over `cycles` feed cycles, in slots, sums to at
/// most the free slots (then every cell the quantile can land on is within the capacity). Refused by name otherwise.
fn results_fit_container(b: &PlanBuild, m: &PlanMachine, cycle_ticks: f64, crafts_per_cycle: f64, cycles: f64) -> Res<bool> {
    let target = m.target.as_deref().expect("a result target");
    let Some(measure) = b.slot_chests.iter().find(|c| c.key == target) else {
        return Ok(true);
    };
    let free = measure.free;
    let groups = taker_groups(b, m)?;
    // worstHeld, "shared": every window opens at 0, so each result is counted over the whole window cycle
    let window_cycle_ticks = cycles * cycle_ticks;
    let rolls_per_cycle = crafts_per_cycle * (1.0 + m.productivity / 100.0);
    let rolls = (window_cycle_ticks / cycle_ticks - 1e-9).ceil() * rolls_per_cycle;
    let mut slots = 0.0;
    for k in groups.iter().flatten() {
        let o = &m.outputs[*k];
        // unitsOf: the slots beyond the item's own
        slots += libm::fmaximum(0.0, (top_count(o, rolls)? / o.stack.expect("a destroyed target has item results")).ceil() - measure.own(&o.item));
    }
    if slots <= free {
        Ok(true)
    } else {
        Err(format!("{}: its results may fill {slots} of the {free} slots of {target} (the quantile of exhaust.ts, V8's log and exp, is not ported)", m.key))
    }
}

/// The refusal of results that need enable windows of their own (exhaustPlan, not ported), in words for the user. Check
/// recognizes it by its last sentence (`saysCannotClockYet`, core-check.ts).
fn results_too_slow(m: &PlanMachine) -> String {
    let number = m.key.trim_start_matches("machine:");
    format!("Machine {number} makes some of its results too slowly to fill an inserter's hand in each output cycle. The clock generator cannot clock that yet.")
}

/// The plan of a target that counts an item destroyed (`createDestroyedPlan`, `exhaustDecisionOf`): by arithmetic, no
/// prepare; the hands a cycle are whole hands, the windows of results are refused by name
pub fn destroyed_plan_of(b: &PlanBuild, s: &Setpoint, o: &PlanOverrides) -> Res<Plan> {
    assert_result_targets_supported(b)?;
    let item = &s.item;
    // targetMachinesOf (destroyed), in the registry's order
    let machines: Vec<&PlanMachine> = b.machines.iter().filter(|m| m.takes(item) && !b.bringing_in(m, item).is_empty()).collect();
    if machines.is_empty() {
        return Err(format!("No machine takes {} in from outside the build to destroy it", item_label_in_error(&Value::Null, item)));
    }
    // the output inserters: every bringer once, in the registry's order; the first of each machine
    let mut all: Vec<&PlanInserter> = Vec::new();
    let mut output_inserters: Vec<&PlanInserter> = Vec::new();
    let ids: Vec<Vec<String>> = machines.iter().map(|m| b.bringing_in(m, item).iter().map(|a| a.key.clone()).collect()).collect();
    for a in b.inserters.iter().filter(|a| ids.iter().any(|l| l.contains(&a.key))) {
        if !all.iter().any(|x| x.key == a.key) {
            all.push(a);
        }
    }
    for l in &ids {
        output_inserters.push(all.iter().copied().find(|a| l.contains(&a.key)).expect("a bringer"));
    }
    // destroyedTargetBasisOf; under a rate pair it and exhaust.ts compose their periods exactly (exhaust.ts 52-87), not
    // ported
    if s.exact.is_some() {
        return Err("A target that counts an item destroyed needs a decimal number as its rate, such as 0.5, not a fraction. The clock generator cannot clock that yet.".into());
    }
    let hand_of = |m: &PlanMachine| b.bringing_in(m, item)[0].hand_for(item);
    // one hand into each machine, each of its own size
    let items_per_hand: f64 = machines.iter().map(|m| hand_of(m)).sum();
    let rate = parse(s.items_per_second)?.div(&parse(60.0)?)?.div(&parse(s.copies)?)?;
    let ticks_per_hand = parse(items_per_hand)?.div(&rate)?;
    let mut base_hands = 1.0;
    while base_hands < MAX_DESTROYED_CYCLE_HANDS && ticks_per_hand.mul(&parse(base_hands)?)?.denominator() != 1.0 {
        base_hands += 1.0;
    }
    let forced = o.terminal_swing_count;
    // exhaustDecisionOf: an inserter that waits for a full hand and takes several of a machine's results out of its target
    // stops the build for good
    for m in &machines {
        let Some(target) = &m.target else { continue };
        if let Some(a) = b.inserters.iter().find(|a| a.waits_for_full_hand && a.source == *target && m.outputs.iter().filter(|r| a.carries(&r.item)).count() > 1) {
            return Err(format!("{} takes several results of {} out of {target} (sharedHandRefusal)", a.key, m.key));
        }
    }
    let view = View::of(b, &machines);
    let whole_hands = forced.unwrap_or(base_hands);
    let total_duration_ticks = ticks_per_hand.mul(&parse(whole_hands)?)?;
    let transfers = balance_destroyed(&view, &machines, item, &parse(whole_hands)?, &total_duration_ticks)?;
    let cycle_ticks = ticks_per_hand.mul(&parse(base_hands)?)?.to_decimal();
    let whole_ticks = total_duration_ticks.to_decimal();
    let crafts_of = |m: &PlanMachine, hands: f64| -> Res<f64> { Ok(b.destroyed_crafts(m, item, &parse(hands * hand_of(m))?)?.to_decimal()) };
    // wholeHandsFit: the first machine whose results do not come out in whole hands
    let mut too_slow: Option<&PlanMachine> = None;
    for m in &machines {
        let results: Vec<&ItemRef> = m.outputs.iter().map(|r| &r.item).collect();
        let mut cycles = 1.0;
        for t in &transfers {
            let from_target = b.inserters.iter().any(|a| a.key == t.entity && Some(&a.source) == m.target.as_ref());
            if from_target && t.items.iter().any(|(i, _)| results.contains(&i)) {
                cycles = lcm(cycles, t.total.denominator());
            }
        }
        if !(cycles * whole_ticks <= EXHAUST_WINDOW_CYCLE_BUDGET_TICKS && results_fit_container(b, m, whole_ticks, crafts_of(m, whole_hands)?, cycles)?) {
            too_slow = Some(m);
            break;
        }
    }
    if let Some(slow) = too_slow {
        // exhaustFeasible: false where the feed cycle is not whole ticks or the room is not known (whole hands then)
        if let Some(m) = machines.first() {
            let known = m.target.as_ref().is_some_and(|t| b.slot_chests.iter().any(|c| &c.key == t));
            if cycle_ticks.fract() == 0.0 && known {
                return Err(results_too_slow(slow));
            }
        }
    }
    for a in b.inserters.iter().filter(|a| a.sink.starts_with("belt:")) {
        if !transfers.iter().any(|t| t.entity == a.key) && !by_product_only(b, a) {
            return Err(belt_filler_refusal(&view, a, &transfers));
        }
    }
    let computed_lcm = lcm_of(&transfers, None)?;
    let recipe_lcm = o.lcm.unwrap_or(computed_lcm);
    let mut plan = Plan {
        fluid_pacing: None,
        exact: None,
        output_machines: machines.iter().map(|m| m.key.clone()).collect(),
        output_inserters: output_inserters.iter().map(|a| a.key.clone()).collect(),
        all_output_inserters: all.iter().map(|a| a.key.clone()).collect(),
        transfers,
        fluid_per_cycle: None,
        total_duration_ticks,
        fractional_start: None,
        swings: parse(whole_hands)?,
        has_output_shares: false,
        swings_overridden: forced.is_some(),
        output_swing_pruning: None,
        cycle_multiplier: None,
        swing_distribution: Vec::new(),
        computed_lcm,
        recipe_lcm,
        inserter_clocks: Ok(vec![]),
        first_output_end: output_inserters[0].sink.clone(),
        counted_at_sink: true,
        made_item: None,
        unused: vec![],
    };
    plan.inserter_clocks = plan.window_cycle_ticks().and_then(|w| unplanned_inserter_clocks(b, w, None, &[]));
    Ok(plan)
}

/// assertMachineResultTargetsSupported: a placer whose target machine takes exactly one of its results
fn assert_result_targets_supported(b: &PlanBuild) -> Res<()> {
    for m in &b.machines {
        if let Some(target) = m.target.as_ref().and_then(|t| b.machine(t)) {
            let taken = m.outputs.iter().filter(|r| target.takes(&r.item)).count();
            if taken != 1 {
                return Err(format!("{} places {taken} of its results into {}", m.key, target.key));
            }
        }
    }
    Ok(())
}

/// The start of the refusal where a sub-cycle would take more swings than the insertion limits allow
const FRACTIONAL_REFUSAL: &str = "Cannot satisfy fractional swing constraint";

/// `SWINGS_PER_SUBCYCLE_BUDGET` (swing-distribution.ts 40)
const SWINGS_PER_SUBCYCLE_BUDGET: f64 = 100.0;

/// `computeMaxSwingsPerSubCycle` (swing-distribution.ts 90-126): the swings one sub-cycle takes before the machine's stock
/// before a swing reaches its insertion limit
fn max_swings_per_sub_cycle(limit: f64, per_tick: f64, stack: f64, animation_total: f64) -> f64 {
    let effective = libm::fminimum(stack, limit);
    if effective <= 0.0 {
        return 0.0;
    }
    let consumed = per_tick * animation_total;
    if consumed >= effective {
        return SWINGS_PER_SUBCYCLE_BUDGET;
    }
    1.0 + ((limit / (effective - consumed)).ceil() - 1.0)
}

/// `computeSwingDistributionForEntity` and `createAlternatingDistribution` (swing-distribution.ts 147-326) as the check
/// they make: the distribution is read by no clock run, so only whether it throws is kept. The Bresenham split's largest
/// sub-cycle is `base + 1` exactly where the remainder is above 0 (the accumulator passes the multiplier at least once).
fn check_swing_distribution(b: &PlanBuild, t: &Transfer, cycle_multiplier: f64) -> Res<Vec<f64>> {
    let total = t.total.mul(&parse(cycle_multiplier)?)?.to_decimal().round();
    // a mining drill: the simpler distribution, the budget alone (swing-distribution.ts 249-263)
    if b.is_drill(&t.entity) {
        alternating_distribution_fits(total, cycle_multiplier, SWINGS_PER_SUBCYCLE_BUDGET).map_err(|e| format!("{}: {e}", t.entity))?;
        return Ok(alternating_distribution(total, cycle_multiplier));
    }
    let a = b.inserters.iter().find(|a| a.key == t.entity).ok_or(format!("{}: a transfer of no inserter or drill of the build", t.entity))?;
    let most_allowed = match b.machine(&a.sink) {
        // into a belt or a chest: the budget alone
        None => SWINGS_PER_SUBCYCLE_BUDGET,
        Some(m) => {
            let item = &t.items.first().ok_or(format!("No item transfers found for entity {}", t.entity))?.0;
            // getInsertableInput: the ingredient; else the fuel a burner burns (its slot's limit, its rate a tick); else none
            let (limit, per_tick) = match m.ingredients.iter().position(|(i, _)| i == item) {
                // ConsumptionRate.fromCraftingSpeed: Fraction(amount) x speed / time / 60, as a double
                Some(k) => (
                    m.limits[k],
                    parse(m.ingredients[k].1)?.mul(&parse(m.crafting_speed)?)?.div(&parse(m.energy_required)?)?.div(&parse(60.0)?)?.to_decimal(),
                ),
                None => match &m.fuel {
                    Some(fuel) if fuel.item == *item => (fuel.slot_limit, fuel.per_tick),
                    _ => return Err(format!("Machine {} has no input for {}", m.key, item_label_in_error(&Value::Null, item))),
                },
            };
            let animation_total = a.pickup_ticks + a.drop_ticks.clone()? + 2.0 * a.swing_ticks;
            max_swings_per_sub_cycle(limit, per_tick, a.hand_for(item), animation_total)
        }
    };
    alternating_distribution_fits(total, cycle_multiplier, most_allowed).map_err(|e| format!("{}: {e}", t.entity))?;
    Ok(alternating_distribution(total, cycle_multiplier))
}

/// `createAlternatingDistribution`'s split, once `alternating_distribution_fits` let it through: the floor in every
/// sub-cycle, one more where the Bresenham accumulator passes the multiplier
fn alternating_distribution(total: f64, cycle_multiplier: f64) -> Vec<f64> {
    let base = (total / cycle_multiplier).floor();
    let remainder = total % cycle_multiplier;
    let mut accumulator = 0.0;
    (0..cycle_multiplier as usize)
        .map(|_| {
            if remainder == 0.0 {
                return base;
            }
            accumulator += remainder;
            let extra = if accumulator >= cycle_multiplier {
                accumulator -= cycle_multiplier;
                1.0
            } else {
                0.0
            };
            base + extra
        })
        .collect()
}

/// `createAlternatingDistribution`'s asserts and refusals: whether `total` swings split over `cycle_multiplier` sub-cycles
/// (the floor in each, one more in `remainder` of them) keep every sub-cycle at most `most_allowed`
fn alternating_distribution_fits(total: f64, cycle_multiplier: f64, most_allowed: f64) -> Res<()> {
    if !(total > 0.0) {
        return Err("Total swings must be positive".into());
    }
    if !(cycle_multiplier > 0.0) {
        return Err("Cycle multiplier must be positive".into());
    }
    if total.fract() != 0.0 || cycle_multiplier.fract() != 0.0 {
        return Err(format!("Total swings ({total}) and cycle multiplier ({cycle_multiplier}) must be integers"));
    }
    let base = (total / cycle_multiplier).floor();
    let most = if total % cycle_multiplier == 0.0 { base } else { base + 1.0 };
    if most > most_allowed {
        return Err(format!(
            "{FRACTIONAL_REFUSAL}: a sub-cycle requires {most} swings, but maximum allowed is {most_allowed} due to insertion limits. Total swings: {total}, cycle multiplier: {cycle_multiplier}."
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A request whose config still names the retired exclusion is refused with the schema's message, not planned without it
    #[test]
    fn refuses_the_retired_exclusion() {
        let setpoint: SetpointConfig = serde_json::from_value(serde_json::json!({
            "item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 1, "copies": 1,
        })).unwrap();
        let excluded = serde_json::json!({"ignored_lcm_ingredients": []});
        assert_eq!(targets_of(&setpoint, Some(&excluded)).err(), Some(RETIRED_EXCLUSION.to_string()));
        let period = serde_json::json!({"lcm": 3});
        assert_eq!(targets_of(&setpoint, Some(&period)).unwrap().1.lcm, Some(3.0));
    }

    /// About 0.047 jellynut seeds a tick into a stack of 10: a window takes one hand, so it comes back before more than a hand
    /// builds up, and with a hand of 8 before the 2 the stack has room for over it (unplanned-inserter-clock.test.ts)
    #[test]
    fn a_by_product_clock_comes_back_within_a_hand() {
        let item = |name: &str| serde_json::json!({"name": name, "quality": "normal"});
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let clocks_of = |hand: i32, window_cycle_ticks: f64| {
            let config = crate::config::config_of_value(serde_json::json!({
                "setpoint": {"item": item("jelly"), "items_per_second": 1, "copies": 1}, "belts": [],
                "machines": [{"id": 1, "recipe": item("jellynut-processing"), "crafting_speed": 56.122, "productivity": 150}],
                "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
                "inserters": [{"id": 1, "prototype": "stack-inserter", "quality": "legendary", "stack_size": hand,
                    "filters": [item("jellynut-seed")], "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}}],
            }))
            .unwrap();
            let b = crate::config::build_for_run(&config, &data).unwrap().plan_build();
            unplanned_inserter_clocks(&b, window_cycle_ticks, None, &[])
        };
        for (hand, modulus) in [(1, 21.0), (4, 84.0), (8, 42.0)] {
            let clocks = clocks_of(hand, 2688.0).unwrap();
            assert_eq!(clocks.iter().map(|c| (c.kind, c.modulus)).collect::<Vec<_>>(), [("by-product", modulus)], "a hand of {hand}");
        }
        // no divisor: several windows within the room's 42 ticks, and within a hand's 21 also over the end of a cycle of 42 or 43
        for (hand, cycle, starts) in [(8, 211.0, vec![0.0, 36.0, 71.0, 106.0, 141.0, 176.0]), (1, 42.5, vec![0.0, 14.0, 28.0])] {
            let clocks = clocks_of(hand, cycle).unwrap();
            assert_eq!((clocks[0].modulus, clocks[0].own_clock), (cycle, false));
            assert_eq!(clocks[0].windows, starts.iter().map(|s| (*s, s + 4.0)).collect::<Vec<_>>(), "a cycle of {cycle}");
        }
        assert_eq!(clocks_of(8, 7.5).unwrap_err(), "Inserter inserter:1 cannot keep up: a hand the machine makes lasts 171 ticks and a swing takes 9");
    }

    /// Inserter 1 takes a by-product that is made faster than it swings; beside it, inserter 2 brings the machine its fuel
    #[test]
    fn an_inserter_with_windows_of_the_config_needs_no_clock_that_keeps_up() {
        let item = |name: &str| serde_json::json!({"name": name, "quality": "normal"});
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let clocks_of = |control: serde_json::Value, bonus: f64| {
            let config = crate::config::config_of_value(serde_json::json!({
                "setpoint": {"item": item("jelly"), "items_per_second": 1, "copies": 1}, "belts": [],
                "machines": [{"id": 1, "recipe": item("jellynut-processing"), "prototype": "biochamber", "crafting_speed": 400, "productivity": 0, "energy_consumption_bonus": bonus}],
                "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true},
                    {"id": 2, "type": "infinity-chest", "item_filter": [{"item_name": item("nutrients"), "request_count": 100}]}],
                "inserters": [{"id": 1, "prototype": "inserter", "quality": "normal", "stack_size": 1, "filters": [item("jellynut-seed")],
                        "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}, "overrides": {"enable_control": control.clone()}},
                    {"id": 2, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16, "filters": [item("nutrients")],
                        "source": {"type": "chest", "id": 2}, "sink": {"type": "machine", "id": 1}, "overrides": {"enable_control": control}}],
            }))
            .unwrap();
            let b = crate::config::build_for_run(&config, &data).unwrap().plan_build();
            unplanned_inserter_clocks(&b, 960.0, None, &[]).map(|clocks| clocks.iter().map(|c| c.kind).collect::<Vec<_>>())
        };
        let (auto, clocked) = (serde_json::json!({"mode": "AUTO"}), serde_json::json!({"mode": "CLOCKED", "ranges": [{"start": 0, "end": 9}]}));
        assert!(clocks_of(auto.clone(), 0.0).unwrap_err().starts_with("Inserter inserter:1 cannot keep up"));
        assert!(clocks_of(auto, 100_000.0).unwrap_err().starts_with("Inserter 2 cannot keep up"));
        assert_eq!(clocks_of(clocked.clone(), 0.0).unwrap(), ["fuel"]);
        assert!(clocks_of(clocked, 100_000.0).unwrap().is_empty());
    }

    #[test]
    fn a_by_product_clock_keeps_a_whole_tick_where_the_speed_is_a_decimal() {
        let item = |name: &str| serde_json::json!({"name": name, "quality": "normal"});
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        for (speed, modulus) in [(64.51612903225806, 93.0), (61.855670103092784, 97.0), (89.55223880597015, 67.0)] {
            let config = crate::config::config_of_value(serde_json::json!({
                "setpoint": {"item": item("yumako-mash"), "items_per_second": 1, "copies": 1}, "belts": [],
                "machines": [{"id": 1, "recipe": item("yumako-processing"), "crafting_speed": speed, "productivity": 0}],
                "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
                "inserters": [{"id": 1, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 2,
                    "filters": [item("yumako-seed")], "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}}],
            }))
            .unwrap();
            let b = crate::config::build_for_run(&config, &data).unwrap().plan_build();
            let clocks = unplanned_inserter_clocks(&b, modulus, None, &[]).unwrap();
            assert_eq!(clocks.iter().map(|c| (c.kind, c.modulus)).collect::<Vec<_>>(), [("by-product", modulus)], "a speed of {speed}");
        }
    }

    /// setpoint-rate.test.ts and output-cycle.test.ts 39-52 (master 2ed8519f): the exact arithmetic of a rate pair
    #[test]
    fn ts_exact_rate_arithmetic() {
        const MAX: f64 = 9007199254740991.0;
        let one = (1.0, 1.0);
        assert_eq!(exact_cycle_lcm(MAX, 1.0, one), Ok(MAX));
        assert_eq!(exact_cycle_lcm(MAX, 2.0, one), Err("The number of output cycles at 1/1 items/s exceeds exact precision.".into()));
        for bad in [0.0, -1.0, 1.5, f64::NAN, f64::INFINITY, f64::NEG_INFINITY, MAX + 1.0] {
            assert!(exact_cycle_lcm(bad, 1.0, one).is_err() && exact_cycle_lcm(1.0, bad, one).is_err());
        }
        // "reduces the selected swing count before checking the base period"
        let rate = (342857142857143.0, 150000000000000.0);
        let tick = exact_copy_tick(rate, 1.0).unwrap();
        let period = exact_period(rate, &[4.0, 1.0, tick.denominator(), 1.0], &[tick.numerator(), 4.0], "an output cycle").unwrap();
        assert_eq!((period.numerator(), period.denominator()), (9000000000000000.0, 342857142857143.0));
        // "reports exact unit conversion precision at the rate field": 1/1e14 holds at one copy, not at two; 1/MAX not at all
        assert!(exact_copy_tick((1.0, 100_000_000_000_000.0), 1.0).is_ok());
        assert_eq!(exact_copy_tick((1.0, 100_000_000_000_000.0), 2.0), Err(RATE_PRECISION_ERROR.into()));
        assert_eq!(exact_copy_tick((1.0, MAX), 1.0), Err(RATE_PRECISION_ERROR.into()));
        // isRatePair: the rejected pairs of "rejects malformed rates"; a reduced pair, including a whole one, accepted
        let pair = |v: serde_json::Value| rate_pair_of(&v);
        assert_eq!(pair(serde_json::json!({"denominator": 7, "numerator": 16})), Some((16.0, 7.0)));
        assert_eq!(pair(serde_json::json!({"numerator": 16, "denominator": 1})), Some((16.0, 1.0)));
        for bad in [
            serde_json::json!({}),
            serde_json::json!({"numerator": 1}),
            serde_json::json!({"numerator": 1, "denominator": 0}),
            serde_json::json!({"numerator": -1, "denominator": 3}),
            serde_json::json!({"numerator": 1.5, "denominator": 2}),
            serde_json::json!({"numerator": 1, "denominator": 9007199254740992.0}),
            serde_json::json!({"numerator": 32, "denominator": 14}),
            serde_json::json!({"numerator": 16, "denominator": 7, "extra": true}),
        ] {
            assert_eq!(pair(bad.clone()), None, "{bad}");
        }
    }

    /// swing-distribution.test.ts `computeMaxSwingsPerSubCycle`, every case
    #[test]
    fn ts_max_swings_per_sub_cycle() {
        assert_eq!(max_swings_per_sub_cycle(32.0, 16.0 / 12.0, 16.0, 12.0), 100.0);
        assert_eq!(max_swings_per_sub_cycle(32.0, 0.5, 16.0, 12.0), 4.0);
        assert_eq!(max_swings_per_sub_cycle(32.0, 24.925 / 60.0, 16.0, 8.0), 3.0);
        assert_eq!(max_swings_per_sub_cycle(16.0, 0.0, 16.0, 8.0), 1.0);
        assert_eq!(max_swings_per_sub_cycle(16.0, 0.0, 16.0, 12.0), 1.0);
        assert_eq!(max_swings_per_sub_cycle(8.0, 0.0, 16.0, 12.0), 1.0);
        assert_eq!(max_swings_per_sub_cycle(16.0, 5.0, 16.0, 12.0), 100.0);
    }

    /// swing-distribution.test.ts `createAlternatingDistribution`'s refusals
    #[test]
    fn ts_alternating_distribution_refusals() {
        assert!(alternating_distribution_fits(5.0, 2.0, 2.0).unwrap_err().contains("Cannot satisfy fractional swing constraint"));
        assert!(alternating_distribution_fits(4.0, 2.0, 2.0).is_ok());
        assert!(alternating_distribution_fits(0.0, 2.0, 100.0).is_err());
        assert!(alternating_distribution_fits(3.0, 0.0, 100.0).is_err());
    }

    /// The top of countDistribution's support, by hand from random-margins.ts 73-122: the voider's 640 rolls at 1/4 end
    /// at min(640, ceil(160 + 12 sqrt(120)) + 1) = 293; a chance of 1 adds the amount every roll; a chance of 0 gives 0
    #[test]
    fn the_top_of_a_results_support() {
        let ore = |amount: f64, chance: f64, extra: f64| PlanOutput { item: ItemRef::normal("iron-ore"), amount, chance, extra, expected: 0.0, ignored: 0.0, stack: Some(50.0), blocked_at: 50.0 };
        assert_eq!(top_count(&ore(1.0, 0.25, 0.0), 640.0).unwrap(), 293.0);
        assert_eq!(top_count(&ore(2.0, 0.25, 0.0), 640.0).unwrap(), 586.0);
        assert_eq!(top_count(&ore(0.0, 1.0, 0.5), 10.0).unwrap(), 10.0);
        assert_eq!(top_count(&ore(3.0, 1.0, 0.0), 10.0).unwrap(), 30.0);
        assert_eq!(top_count(&ore(1.0, 0.0, 0.0), 10.0).unwrap(), 0.0);
        assert!(top_count(&ore(1.0, 0.5, 0.5), 10.0).is_err());
        assert!(top_count(&ore(1.0, 0.5, 0.0), 2e12).is_err());
    }

    /// The largest sub-cycle of the TypeScript's Bresenham loop, made literally, is what the check compares
    #[test]
    fn the_largest_sub_cycle_is_the_loops() {
        for total in 1..=60u32 {
            for multiplier in 1..=24u32 {
                let (base, remainder) = (total / multiplier, total % multiplier);
                let (mut accumulator, mut largest) = (0, 0);
                for _ in 0..multiplier {
                    accumulator += remainder;
                    let extra = if accumulator >= multiplier { accumulator -= multiplier; 1 } else { 0 };
                    largest = largest.max(base + extra);
                }
                let (t, m) = (total as f64, multiplier as f64);
                assert!(alternating_distribution_fits(t, m, largest as f64).is_ok(), "{total} over {multiplier}");
                assert!(alternating_distribution_fits(t, m, largest as f64 - 1.0).is_err(), "{total} over {multiplier}");
            }
        }
    }

    /// belt.test.ts "every belt speed, belt stack 1 to 4, tick 0 to 499 and amount 0 to 249": the stacks of the first 16
    /// ticks, then each speed repeats every 8 ticks
    #[test]
    fn belt_drop_ticks_every_speed_stack_and_amount() {
        for (speed, first) in [(15.0, "1100000010000000"), (30.0, "1100100010001000"), (45.0, "1110010010100100"), (60.0, "1110101010101010")] {
            let drops = |tick: usize| first.as_bytes()[if tick < 16 { tick } else { 8 + tick % 8 }] == b'1';
            for stack in 1..=4 {
                let (mut ticks, mut dropped) = (0, 0);
                for amount in 0..250 {
                    while dropped < amount {
                        dropped += if drops(ticks) { stack } else { 0 };
                        ticks += 1;
                    }
                    let got = belt_drop_ticks(speed, stack as f64, amount as f64);
                    assert_eq!(got, Ok(ticks as f64), "speed {speed} stack {stack} amount {amount}");
                }
            }
        }
        assert_eq!(belt_drop_ticks(60.0, 4.0, -1.0), Ok(0.0));
        for speed in [0.0, 7.5, f64::NAN, f64::INFINITY] {
            assert!(belt_drop_ticks(speed, 4.0, 4.0).is_err(), "speed {speed}");
        }
    }
}

/// everyInputLaneIsDeadEnd (lane-ends.ts) over the lane facts (lane-facts.ts laneFactsOf, lane-role.ts laneRolesOf):
/// every lane taken from (an input or a buffer lane) ends in a dead end, a stated end as it is, else the switch's end
/// where the config states `backed_up_belts`, else its role's; an empty lane has the other lane's role, and its end
/// where it states none; with no such lane, the switch
fn every_input_lane_is_dead_end(b: &PlanBuild, backed_up_belts: Option<bool>) -> bool {
    let carried = |belt: &str, item: &ItemRef, source: bool| {
        b.inserters.iter().any(|a| (if source { &a.source } else { &a.sink }) == belt && a.carries(item))
    };
    let mut lanes_taken_from = Vec::new();
    for (belt, lanes) in &b.belt_lanes {
        // (taken, dropped) of a lane's own item; an empty lane has none of its own
        let own: Vec<Option<(bool, bool)>> = lanes
            .iter()
            .map(|(item, _)| item.as_ref().map(|item| (carried(belt, item, true), carried(belt, item, false))))
            .collect();
        let role = |k: usize| -> Option<(bool, bool)> {
            let r = if lanes[k].0.is_none() { lanes.get(1 - k).and(own.get(1 - k).copied().flatten()) } else { own[k] };
            r.filter(|(taken, dropped)| *taken || *dropped)
        };
        let taken_from = |k: usize| role(k).is_some_and(|(taken, _)| taken);
        let default_end = |k: usize| match backed_up_belts {
            Some(dead) => dead,
            None => taken_from(k),
        };
        let own_end = |k: usize| lanes[k].1.unwrap_or_else(|| default_end(k));
        for k in 0..lanes.len() {
            if !taken_from(k) {
                continue;
            }
            let other_has_item = lanes.get(1 - k).is_some_and(|(item, _)| item.is_some());
            let end = match lanes[k].1 {
                Some(stated) => stated,
                None if lanes[k].0.is_none() && backed_up_belts.is_none() && other_has_item => own_end(1 - k),
                None => default_end(k),
            };
            lanes_taken_from.push(end);
        }
    }
    if lanes_taken_from.is_empty() {
        return backed_up_belts == Some(true);
    }
    lanes_taken_from.iter().all(|&dead| dead)
}

/// itemLabel (item-ref.ts): the id, after its quality above normal
fn item_label(item: &ItemRef) -> String {
    match item.quality.as_str() {
        "normal" => item.name.clone(),
        quality => format!("{}{} {}", quality[..1].to_uppercase(), &quality[1..], item.name),
    }
}

/// assertBeltFillersPlanned (unclocked-run-helpers.ts): its refusal, in the same words. `destroying`: the transfers of a
/// destroyed target, whose results are planned first: where they reach the rate of a lane, the others have no share
fn belt_filler_refusal(view: &View, a: &PlanInserter, destroying: &[Transfer]) -> String {
    let items = a.items.iter().map(item_label).collect::<Vec<_>>().join(", ");
    let (inserter, belt) = (a.key.trim_start_matches("inserter:"), a.sink.trim_start_matches("belt:"));
    if view.is_in_ring(&a.key) {
        return format!("Inserter {inserter} passes {items} around a ring, and the clock generator cannot clock it there. Remove an inserter of that ring or let one drop into another place.");
    }
    let met = a.items.iter().find(|item| view.build.belt_lane_exports.iter().filter(|(key, _)| *key == a.sink).flat_map(|(_, lanes)| lanes)
        .any(|(carried, rate)| carried.as_ref() == Some(*item) && rate.is_some_and(|rate| rate > 0.0))
        && view.into(&a.sink).any(|e| e.item == **item && destroying.iter().any(|t| t.entity == e.entity && t.items.iter().any(|(i, _)| i == *item))));
    if let Some(item) = met.map(item_label) {
        return format!("Inserter {inserter} has nothing to bring onto belt {belt}: the results that other inserters put there already meet the consumption rate of {item}. Raise the consumption rate (items/s) on that lane or remove inserter {inserter}.");
    }
    format!("Inserter {inserter} puts {items} onto belt {belt}, but nothing in the configuration takes it off. Make it an export belt with a consumption rate (items/s) on that lane.")
}

/// isByProductOnlyInserter: from a machine, every item it carries a by-product that no machine takes, or that only
/// machines of the same recipe take while none gets it from where the inserter puts it. A by-product that a machine burns counts too,
/// but not straight into that machine, nor where the source works for it alone. Or `clears_main_product`
pub(crate) fn by_product_only(b: &PlanBuild, a: &PlanInserter) -> bool {
    let Some(source) = b.machine(&a.source) else { return false };
    if a.items.is_empty() || source.outputs[0].stack.is_none() {
        return false;
    }
    // a machine that also works for its main product makes the fuel whatever its inserter does
    let supplies_fuel = b.machine(&a.sink).is_some() || b.inserters.iter().any(|o| o.source == source.key && clears_main_product(b, o, source));
    clears_main_product(b, a, source) || a.items.iter().all(|i| {
        let mut takers = b.machines.iter().filter(|m| m.takes(i)).peekable();
        let burned = supplies_fuel && b.machines.iter().any(|m| m.fuel.as_ref().is_some_and(|fuel| fuel.item == *i));
        source.outputs[1..].iter().any(|o| o.item == *i)
            && (takers.peek().is_none() && !burned || takers.all(|m| m.recipe == source.recipe) && unused_machines::reach(b, &a.sink, Some(a), i).machines.is_empty())
    })
}

/// clearsMainProduct: the inserter takes away the main product of a machine that works for its by-product alone
fn clears_main_product(b: &PlanBuild, a: &PlanInserter, source: &PlanMachine) -> bool {
    let from_source = || b.inserters.iter().filter(|o| o.source == source.key);
    // an infinity chest that no inserter takes the item from
    let ends = |o: &PlanInserter, item: &ItemRef| o.sink.starts_with("chest:") && !b.finite_chests.contains(&o.sink)
        && !b.inserters.iter().any(|t| t.source == o.sink && t.carries(item));
    a.carries(source.main()) && a.items.iter().all(|i| ends(a, i)) && b.made_target.as_ref() != Some(source.main())
        && from_source().filter(|o| o.carries(source.main())).all(|o| ends(o, source.main()))
        && from_source().any(|o| o.items.iter().any(|i| i != source.main() && !unused_machines::reach(b, &o.sink, Some(o), i).machines.is_empty()))
}

/// `Machine.isFuelOnly` of an inserter's sink: a burner whose fuel is every item the inserter carries, and no ingredient
pub(crate) fn fuel_only(b: &PlanBuild, a: &PlanInserter) -> bool {
    let Some(m) = b.machine(&a.sink) else { return false };
    let Some(fuel) = &m.fuel else { return false };
    !a.items.is_empty() && a.items.iter().all(|i| i == &fuel.item && !m.takes(i))
}

/// `unplannedInserterClocks` (unplanned-inserter-clock.ts 346-391): a fuel clock of its own for every inserter that
/// brings a burner only its fuel, in the registry's order, on one shared count where there is one; then a by-product
/// clock for every inserter that takes only by-products. The config's ALWAYS inserters get none. One stagger index a
/// machine for both kinds: a fuel inserter's sink, a by-product inserter's source. `shares`: the planned crafting
/// share by machine (`plannedCraftingShares`), a machine left out crafting all the time; `None` for none at all (every
/// share 1, as `heldOffByTheClock` asks). No measured fuel intervals: the run never has them. An inserter that the config gives
/// enable windows runs in these, so it gets no clock where none can be made that keeps up, and the build is not refused. An inserter
/// in `off` has a clock with no window, whatever it carries.
pub fn unplanned_inserter_clocks(b: &PlanBuild, window_cycle_ticks: f64, shares: Option<&[(String, f64)]>, off: &[String]) -> Res<Vec<InserterClock>> {
    let mut used_per_machine: Vec<(String, usize)> = Vec::new();
    let mut next_index = |key: &str| match used_per_machine.iter_mut().find(|(k, _)| k == key) {
        Some((_, n)) => {
            *n += 1;
            *n - 1
        }
        None => {
            used_per_machine.push((key.to_string(), 1));
            0
        }
    };
    let share_of = |m: &PlanMachine| shares.and_then(|s| s.iter().find(|(k, _)| *k == m.key).map(|(_, x)| *x)).unwrap_or(1.0);
    let mut fuel_inserters = Vec::new();
    for a in b.inserters.iter().filter(|a| fuel_only(b, a) && !a.always_by_config && !off.contains(&a.key)) {
        let m = b.machine(&a.sink).expect("a fuel-only inserter's sink is a machine");
        let fuel = m.fuel.as_ref().expect("a fuel-only inserter's sink burns fuel");
        let delivery = fuel_delivery_ticks(b, a, &fuel.item)?;
        let burn = fuel_burn_interval_ticks(b, a, fuel, share_of(m))? - delivery;
        fuel_inserters.push((a, m, fuel, burn, animation_total_of(a)? + 1.0));
    }
    let shared = shared_fuel_clock_ticks(window_cycle_ticks, &fuel_inserters.iter().map(|f| (f.3, f.4)).collect::<Vec<_>>());
    let mut clocks = Vec::new();
    for (a, m, fuel, burn, swing_ticks) in fuel_inserters {
        // fuelClockFor: a little more often than the fuel lasts, where that lets one short clock hold every fuel clock
        let interval = match shared {
            None => burn,
            Some(s) => largest_divisor_at_most(s, burn, swing_ticks).unwrap_or(burn),
        };
        // clockEvery on a clock of its own
        if interval < swing_ticks {
            if a.clocked_by_config {
                next_index(&m.key);
                continue;
            }
            let items = libm::fminimum(a.hand_for(&fuel.item), fuel.slot_limit);
            return Err(format!(
                "Inserter {} cannot keep up: {items} {} in the fuel slot of {} lasts {interval} ticks and a swing takes {swing_ticks}. Add another inserter or raise its stack size.",
                a.key.trim_start_matches("inserter:"),
                item_label_in_error(&Value::Null, &fuel.item),
                m.key
            ));
        }
        let modulus = interval;
        let window_ticks = libm::fminimum(pickup_ticks_of(b, a, &fuel.item) + 4.0, modulus);
        let stagger = next_index(&m.key) as f64 * (window_ticks + 1.0);
        let start = if stagger + window_ticks <= modulus { stagger } else { 0.0 };
        clocks.push(InserterClock { inserter: a.key.clone(), kind: "fuel", modulus, own_clock: true, windows: vec![(start, start + window_ticks - 1.0)] });
    }
    for a in b.inserters.iter().filter(|a| by_product_only(b, a)) {
        let Some(m) = b.machine(&a.source) else { continue };
        if a.always_by_config || off.contains(&a.key) {
            continue;
        }
        let index = next_index(&m.key);
        match by_product_clock(a, m, window_cycle_ticks, index) {
            Err(_) if a.clocked_by_config => {}
            made => clocks.push(made?),
        }
    }
    clocks.extend(off.iter().map(|key| InserterClock { inserter: key.clone(), kind: "off", modulus: window_cycle_ticks, own_clock: false, windows: vec![] }));
    Ok(clocks)
}

/// `inserter.animation.total.ticks`: pickup, drop and two rotations
fn animation_total_of(a: &PlanInserter) -> Res<f64> {
    Ok(a.pickup_ticks + a.drop_ticks.clone()? + 2.0 * a.swing_ticks)
}

/// `pickupTicks` (unplanned-inserter-clock.ts 122-130): from a belt a lane stack a tick (the first lane of the item; no
/// stack, or 0, the animation's pickup), else the animation's pickup
fn pickup_ticks_of(b: &PlanBuild, a: &PlanInserter, item: &ItemRef) -> f64 {
    if a.source.starts_with("belt:") {
        let stack = b.belt_lane_stacks.iter().find(|(k, _)| *k == a.source).and_then(|(_, lanes)| lanes.iter().find(|(i, _)| i.as_ref() == Some(item))).map(|(_, s)| *s);
        return match stack {
            Some(s) if s != 0.0 && !s.is_nan() => (a.hand_for(item) / s).ceil(),
            _ => a.pickup_ticks,
        };
    }
    a.pickup_ticks
}

/// `fuelDeliveryTicks` (unplanned-inserter-clock.ts 230-233): the pickup with its slack, a rotation, the drop and 2
/// spare ticks
fn fuel_delivery_ticks(b: &PlanBuild, a: &PlanInserter, fuel_item: &ItemRef) -> Res<f64> {
    Ok(pickup_ticks_of(b, a, fuel_item) + 4.0 + a.swing_ticks + a.drop_ticks.clone()? + 2.0)
}

/// `windowsForAHand` (unplanned-inserter-clock.ts): a hand leaves a machine full, and a machine that stops with less than
/// a hand fills it in several windows
fn windows_for_a_hand(b: &PlanBuild, a: &PlanInserter, item: &ItemRef) -> f64 {
    let source = b.machine(&a.source).and_then(|m| m.outputs.iter().find(|o| o.item == *item));
    let held = source.map_or(f64::INFINITY, |o| libm::fminimum(o.blocked_at, o.stack.unwrap_or(f64::INFINITY)));
    libm::fmaximum(1.0, (a.hand_for(item) / held).ceil())
}

/// `fuelBurnIntervalTicks` (unplanned-inserter-clock.ts 236-245): the ticks the fuel a slot is sure to hold lasts a
/// machine crafting `share` of the time, that share counted 1.1 times (a share of 0 or NaN read as 1), over the windows
/// that fill a hand, but no less than an arm can do where the fuel itself lasts that long
fn fuel_burn_interval_ticks(b: &PlanBuild, a: &PlanInserter, fuel: &PlanFuel, share: f64) -> Res<f64> {
    let items = libm::fminimum(a.hand_for(&fuel.item), fuel.slot_limit);
    let burning = libm::fminimum(1.0, libm::fmaximum(share, 0.0) * 1.1);
    let burning = if burning == 0.0 || burning.is_nan() { 1.0 } else { burning };
    let lasts = items / (fuel.per_tick * burning);
    let shortest = fuel_delivery_ticks(b, a, &fuel.item)? + animation_total_of(a)? + 1.0;
    Ok(libm::fmaximum((lasts / windows_for_a_hand(b, a, &fuel.item)).floor(), libm::fminimum(lasts.floor(), shortest)))
}

/// `sharedFuelClockTicks` (unplanned-inserter-clock.ts 264-287) over (burn interval, swing) a fuel clock: the fewest
/// whole multiples of the window cycle, up to 36,000 ticks, where every fuel clock has a divisor and they enable at most
/// 1.05 times as often as the fuel needs; else the multiple that enables the least; none for a window cycle that is
/// not whole, no fuel clock, or no multiple with a divisor for each
fn shared_fuel_clock_ticks(window_cycle_ticks: f64, fuel_clocks: &[(f64, f64)]) -> Option<f64> {
    if window_cycle_ticks.fract() != 0.0 || !(window_cycle_ticks >= 1.0) || fuel_clocks.is_empty() {
        return None;
    }
    let needed = fuel_clocks.iter().fold(0.0, |sum, (burn, _)| sum + 1.0 / burn);
    let mut best: Option<(f64, f64)> = None;
    let mut ticks = window_cycle_ticks;
    while ticks <= window_cycle_ticks.max(36_000.0) {
        let moduli: Option<Vec<f64>> = fuel_clocks.iter().map(|&(burn, swing)| largest_divisor_at_most(ticks, burn, swing)).collect();
        if let Some(moduli) = moduli {
            let enables = moduli.iter().fold(0.0, |sum, m| sum + 1.0 / m);
            if enables <= needed * 1.05 + 1e-12 {
                return Some(ticks);
            }
            if best.is_none_or(|(_, e)| enables < e - 1e-12) {
                best = Some((ticks, enables));
            }
        }
        ticks += window_cycle_ticks;
    }
    best.map(|(t, _)| t)
}

/// largestDivisorAtMost: the largest divisor of the window cycle at most `limit`, at least `minimum`
fn largest_divisor_at_most(window_cycle_ticks: f64, limit: f64, minimum: f64) -> Option<f64> {
    let mut divisor = limit.floor().min(window_cycle_ticks);
    while divisor >= minimum.max(1.0) {
        if window_cycle_ticks % divisor == 0.0 {
            return Some(divisor);
        }
        divisor -= 1.0;
    }
    None
}

/// severalWindowStarts: the first ticks of the fewest windows in one window cycle at most `interval` apart, also over its
/// end, where they are at least a swing apart. A cycle that is not whole lasts its whole ticks or one more.
fn several_window_starts(window_cycle_ticks: f64, interval: f64, swing_ticks: f64) -> Option<Vec<f64>> {
    let whole = window_cycle_ticks.floor();
    let count = (window_cycle_ticks / interval).ceil();
    (count * swing_ticks <= whole).then(|| (0..count as usize).map(|k| (k as f64 * whole / count).ceil()).collect())
}

/// byProductClockFor with clockEvery on the window cycle's clock
fn by_product_clock(a: &PlanInserter, m: &PlanMachine, window_cycle_ticks: f64, index: usize) -> Res<InserterClock> {
    let by_products: Vec<&PlanOutput> = m.outputs.iter().filter(|o| a.carries(&o.item)).collect();
    if by_products.is_empty() {
        return Err(format!("{} does not take a by-product of {}", a.key, m.key));
    }
    let total = a.pickup_ticks + a.drop_ticks.clone()? + 2.0 * a.swing_ticks;
    let swing_ticks = total + 1.0;
    // CraftingRate.fromCraftingSpeed: crafts a tick as a decimal
    let ticks_per_craft = parse(m.energy_required)?.div(&parse(m.crafting_speed)?)?.mul(&parse(60.0)?)?;
    let crafts_per_tick = parse(1.0)?.div(&ticks_per_craft)?.to_decimal();
    // per by-product (ticks to make a hand, ticks to fill the room it has)
    let mut limits = Vec::new();
    for o in by_products {
        let hand = a.hand_for(&o.item);
        let rate = per_craft(o, m.productivity)?.mul(&parse(crafts_per_tick)?)?.to_decimal();
        // roomForByProduct: at most a hand; under its output block where that is less than its stack, else over a hand in the stack
        let stack = o.stack.expect("a by-product has an item stack");
        let room = hand.min(if o.blocked_at < stack { o.blocked_at - o.amount } else { stack - hand }).max(1.0);
        // ticksToMake: a speed is a decimal, so a time a hair under a whole tick is that tick
        let ticks_to_make = |items: f64| (items / rate * (1.0 + 1e-12)).floor();
        limits.push((ticks_to_make(hand), ticks_to_make(room)));
    }
    // the first of the soonest, as a strict `<` scan keeps it
    let soonest = |key: fn(&(f64, f64)) -> f64| limits[1..].iter().fold(key(&limits[0]), |m, l| if key(l) < m { key(l) } else { m });
    let room_ticks = soonest(|l| l.1);
    let hand_ticks = soonest(|l| l.0);
    let divisor_fits = |ticks: f64| largest_divisor_at_most(window_cycle_ticks, ticks, swing_ticks).is_some();
    let room_fits = divisor_fits(room_ticks)
        || !divisor_fits(hand_ticks) && several_window_starts(window_cycle_ticks, room_ticks, swing_ticks).is_some();
    let interval = if room_fits { room_ticks } else { hand_ticks };
    // pickupTicks: from a machine, the pickup of the animation
    let pickup = a.pickup_ticks;
    let refusal = || format!("Inserter {} cannot keep up: a hand the machine makes lasts {interval} ticks and a swing takes {swing_ticks}", a.key);
    // the ticks the windows repeat in, their starts, and the fewest ticks from one start to the next
    let (modulus, starts, gap) = match largest_divisor_at_most(window_cycle_ticks, interval, swing_ticks) {
        Some(divisor) => (divisor, vec![0.0], divisor),
        None => {
            let starts = several_window_starts(window_cycle_ticks, interval, swing_ticks).ok_or_else(refusal)?;
            let gap = (window_cycle_ticks.floor() / starts.len() as f64).floor();
            (window_cycle_ticks, starts, gap)
        }
    };
    let window_ticks = (pickup + 4.0).min(gap);
    let stagger = index as f64 * (window_ticks + 1.0);
    let first = if stagger + window_ticks <= gap { stagger } else { 0.0 };
    let windows = starts.iter().map(|start| (first + start, first + start + window_ticks - 1.0)).collect();
    Ok(InserterClock { inserter: a.key.clone(), kind: "by-product", modulus, own_clock: false, windows })
}

/// `plannedCraftingShares` (plan/unclocked-run.ts 2882-2907): by machine, in the registry's order, what the planned
/// inserters take of its main product a cycle over what it makes a cycle when it never stops, at most 1; a machine nothing
/// planned takes from (or taken 0, or making nothing) is left out. The takes are summed in the transfers' order.
pub fn crafting_shares(b: &PlanBuild, plan: &Plan) -> Res<Vec<(String, f64)>> {
    let mut taken: Vec<(String, f64)> = Vec::new();
    for t in &plan.transfers {
        let Some(a) = b.inserters.iter().find(|a| a.key == t.entity) else { continue };
        let Some(source) = b.machine(&a.source) else { continue };
        let item = source.main();
        let hands = t.items.iter().find(|(i, _)| i == item).map_or(0.0, |(_, f)| f.to_decimal());
        let add = hands * a.hand_for(item);
        match taken.iter_mut().find(|(k, _)| *k == source.key) {
            Some((_, sum)) => *sum += add,
            None => taken.push((source.key.clone(), 0.0 + add)),
        }
    }
    let cycle_ticks = plan.total_duration_ticks.to_decimal();
    let mut shares = Vec::new();
    for m in &b.machines {
        if plan.fluid_per_cycle.is_some() && m.outputs[0].stack.is_none() {
            let time_per_craft = m.energy_required * 60.0 / m.crafting_speed;
            shares.push((m.key.clone(), (time_per_craft / cycle_ticks).min(1.0)));
            continue;
        }
        let Some(&(_, taken)) = taken.iter().find(|(k, _)| *k == m.key) else { continue };
        let made_per_cycle = main_amount_per_tick(m)? * cycle_ticks;
        if taken > 0.0 && made_per_cycle > 0.0 {
            shares.push((m.key.clone(), libm::fminimum(1.0, taken / made_per_cycle)));
        }
    }
    Ok(shares)
}

/// `machine.output.production_rate.amount_per_tick.toDecimal()` (machine.ts `mainProductOf` on `machineCraftingRate`,
/// crafting-rate.ts, production-rate.ts): with no amount ignored by productivity, the crafting rate's items a second as a
/// double, made a Fraction again, times the productivity, over 60; else the amount a craft times the crafts a tick (a double)
fn main_amount_per_tick(m: &PlanMachine) -> Res<f64> {
    let o = &m.outputs[0];
    let ticks_per_craft = parse(m.energy_required)?.div(&parse(m.crafting_speed)?)?.mul(&parse(60.0)?)?;
    let crafts_per_tick = parse(1.0)?.div(&ticks_per_craft)?;
    if o.ignored == 0.0 {
        let amount_per_second = parse(o.expected)?.mul(&crafts_per_tick)?.mul(&parse(60.0)?)?.to_decimal();
        let bonus = parse(1.0)?.add(&parse(m.productivity)?.div(&parse(100.0)?)?)?;
        Ok(parse(amount_per_second)?.mul(&bonus)?.div(&parse(60.0)?)?.to_decimal())
    } else {
        Ok(per_craft(o, m.productivity)?.mul(&parse(crafts_per_tick.to_decimal())?)?.to_decimal())
    }
}

/// Belt.dropDuration (belt.ts durationToDropItemAmount): ticks to drop `amount` onto a lane of `belt_stack` at a belt
/// speed (15, 30, 45 or 60): a burst of 3 drops on ticks 0 to 2 (2 at 30 or slower), then drop n on tick
/// floor(n * 120 / speed), from the first n past the burst
pub fn belt_drop_ticks(speed: f64, belt_stack: f64, amount: f64) -> Res<f64> {
    if !(speed.is_finite() && speed > 0.0 && speed.fract() == 0.0) {
        return Err(format!("a belt speed of {speed}"));
    }
    if !(belt_stack > 0.0) {
        return Err(format!("a belt stack of {belt_stack}"));
    }
    if !(amount > 0.0) {
        return Ok(0.0);
    }
    let drops = (amount / belt_stack).ceil();
    let burst = if speed > 30.0 { 3.0 } else { 2.0 };
    if drops <= burst {
        return Ok(drops);
    }
    let first_regular_n = (burst * speed / 120.0).ceil();
    Ok(1.0 + ((first_regular_n + drops - burst - 1.0) * 120.0 / speed).floor())
}

#[cfg(test)]
#[path = "shared_result_hand_tests.rs"]
mod shared_result_hand_tests;
#[cfg(test)]
#[path = "slow_results_tests.rs"]
mod slow_results_tests;
#[cfg(test)]
#[path = "recycler_hands_tests.rs"]
mod recycler_hands_tests;
#[path = "rings.rs"]
mod rings;
#[cfg(test)]
#[path = "ring_tests.rs"]
mod ring_tests;
