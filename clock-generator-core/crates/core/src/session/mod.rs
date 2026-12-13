//! Admission, dispatch and caches for one host job.
pub(crate) mod part;

use crate::config::{self, RadiusTable};
use crate::contracts::config::Config;
use crate::contracts::options::{PrepareOptions, RunOptions};
use crate::contracts::request::{Members, Operation, Request};
use crate::contracts::response::{self, plan::transfer_plan_as_value, KindAnswer};
use crate::execution::loss::{OrbitRun, UndisturbedOrbit, ORBIT_SEED_MIN_BIN_TICKS};
use crate::execution::run::clock_run_with_orbit;
use crate::keys::word;
use crate::loss::TrialOptions;
use crate::run::{self, Prepared, RunInput};
use crate::serialization::{json_numbers::codec_number, Object, OrderedJsonValue};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

impl Request {
    pub fn run(&self, session: &mut Session) -> Result<String, String> {
        match &self.operation {
            Operation::Run { members, copies } => session.run(&self.config, &self.options, copies.as_deref(), *members),
            Operation::Prepare => session.prepare_only(&self.config, &self.options),
            Operation::OutputSwingLimit => session.output_swing_limit(&self.config),
            Operation::Part(steps) => session.part(&self.config, &self.options, steps),
        }
    }
}

/// A config without its `enable_control` members (the windows and clocks), as text with sorted keys: its world
pub fn world_key(config: &Value) -> String {
    fn strip(v: &Value) -> Value {
        match v {
            Value::Object(o) => Value::Object(o.iter().filter(|(k, _)| *k != "enable_control")
                .map(|(k,v)| (k.clone(),strip(v))).collect()),
            Value::Array(a) => Value::Array(a.iter().map(strip).collect()),
            other => other.clone(),
        }
    }
    strip(config).to_string()
}

/// What one prepared planned build is kept for: the world and the options that change the plan or the planned build a
/// planning run goes on from (prepared once a session): `pickup_start` decides the planned build's leads
/// (`prepared_with`), so an "entry" run never takes a "take" run's build
pub fn prepared_key(world_key: &str, opts: &RunOptions) -> String {
    format!(
        "{}|fractional_swings={:?}|equal_output_shares={:?}|competing_takers_order={:?}|moving_pickup_phases={:?}|pickup_leads={:?}|output_swing_wait={:?}|internal_terminal_swing_count={:?}",
        world_key,
        opts.fractional_swings,
        opts.equal_output_shares,
        opts.competing_takers_order,
        opts.moving_pickup_phases,
        opts.pickup_leads().ok(),
        opts.output_swing_wait,
        opts.internal_terminal_swing_count
    )
}

/// What `validateConfig` (validate-config.ts) returns of a plan, from the core's own: the prepare's ticks and crafts (none
/// for a target that counts an item destroyed: no prepare, as TypeScript makes none) and `{transfer_plan, used_lcm,
/// output_swings_per_cycle, cycle_ticks, window_cycle_ticks}` (its `counts` is the config's), or `{"refused": <text>}`
/// where the plan refuses. A refusal of the prepare is the request's.
#[allow(clippy::type_complexity)]
pub fn plan_facts(cfg: &Config, data: &config::FactorioGameData, radius: &RadiusTable, fractional_swings: bool) -> Result<(Option<(u64, Vec<(String, i64)>)>, Value), String> {
    let (setpoint, overrides) = crate::plan::targets_of(&cfg.setpoint, cfg.overrides.as_ref())?;
    let build = config::build_of(cfg, data)?;
    let b = build.plan_build();
    let facts_of = |plan: &crate::plan::Plan| -> Result<Value, String> {
        let transfer_plan = transfer_plan_as_value(&run::TransferPlan::of(plan, Ok(vec![]), vec![]));
        Ok(json!({
            "transfer_plan": transfer_plan["serializable_transfer_plan"],
            "used_lcm": codec_number(plan.recipe_lcm),
            "output_swings_per_cycle": codec_number(plan.output_swings_per_cycle(&b)),
            "cycle_ticks": codec_number(plan.total_duration_ticks.to_decimal()),
            "window_cycle_ticks": codec_number(plan.window_cycle_ticks()?),
        }))
    };
    if let Some(layout) = &b.fluid_layout {
        let options = RunOptions::parse(&json!({"fractional_swings": fractional_swings}).to_string())?;
        let mut request = RunInput { config: cfg, options: &options, data, radius, prepared: None,
            loss_series: false, members: Members::default(), copies: None };
        let prepared = run::prepared(&request)?;
        let plan = &prepared.plan;
        let window = plan.ticks_of_cycles(plan.recipe_lcm)?;
        plan.fluid_pacing.as_ref().ok_or("fluid_topology: InvalidPort")?.check_planned(window, plan.recipe_lcm)?;
        request.prepared = Some(&prepared);
        let run::ClockResult::Run(result) = crate::execution::run::check_fluid_clock(&request)? else {
            return Err("prepare_only: expected a clock run".into());
        };
        let check = result.fields.stability_check;
        if !check.holds {
            return Err(crate::fluid::pacing::issue(crate::fluid::Issue::InfeasibleQuota));
        }
        let prepared_counts = prepared.planned.as_ref().zip(prepared.ticks).map(|((world, labels), ticks)| {
            let crafts = labels.machines.iter().cloned().zip(world.machines.iter().map(|machine| machine.craft_count)).collect();
            (ticks, crafts)
        });
        let mut facts = facts_of(plan)?;
        facts["fluid_balance"] = json!(check.fluid_balance);
        facts["fluid_topology"] = layout.resolved.clone();
        return Ok((prepared_counts, facts));
    }
    let (prepared, plan) = if setpoint.destroyed {
        // the planned build is made (its checks run) and not prepared
        config::world_of_in(&build, data, radius, false, config::TakerOrder::of(None)?, &[])?;
        (None, crate::plan::destroyed_plan_of(&b, &setpoint, &overrides))
    } else {
        let (ticks, crafts) = run::prepare_only(cfg, data, radius, false)?;
        let counts: Vec<i64> = crafts.iter().map(|(_, n)| *n).collect();
        let mut backpressure = || run::crafts_with_backpressure(cfg, data, radius);
        let plan = crate::plan::plan_of(&b, &setpoint, &overrides, &counts, fractional_swings, &mut backpressure);
        (Some((ticks, crafts)), plan)
    };
    let facts = plan.and_then(|plan| facts_of(&plan));
    Ok((prepared, facts.unwrap_or_else(|why| json!({"refused": why}))))
}

/// One job's core: the game data and pickup geometry, every config text parsed once (with its world key), and the planned
/// build prepared once a world and the options that change it (`prepared_key`), kept for the job's later runs
/// A run `Session::admit` took in: what `Session::run_admitted` ticks
pub struct Admitted {
    config_text: String,
    options: RunOptions,
    key: String,
    members: Members,
    copies: Option<crate::copies::Copies>,
    orbit_key: Option<UndisturbedOrbitKey>,
    orbit_seed: Option<Arc<UndisturbedOrbit>>,
}

pub struct Session {
    data: config::FactorioGameData,
    radius: RadiusTable,
    configs: HashMap<String, Result<(Config, String), String>>,
    prepared: HashMap<String, Prepared>,
    answers: Answers,
    orbits: Orbits,
}

const ORBITS_KEPT: usize = 16;
const ORBITS_KEPT_BYTES: usize = 16 << 20;

#[derive(PartialEq, Eq)]
struct UndisturbedOrbitKey {
    config: String,
    copies: Option<String>,
    pre_loss_options: String,
    window_cycle_ticks: u64,
    expected_output_items: u64,
}

impl UndisturbedOrbitKey {
    fn of(config: &str, copies: Option<&str>, options: &str, trial: &TrialOptions) -> Option<Self> {
        let OrderedJsonValue::Object(mut before_loss) = OrderedJsonValue::options(options).ok()? else { return None };
        let loss = before_loss.remove("disturbance_trial")?;
        // The nested copies option controls how the outputs are grouped even
        // when there is no external layout text.
        if trial.copies.is_some() {
            let copies = loss.get("copies")?.clone();
            before_loss.insert("disturbance_trial", OrderedJsonValue::Object(Object(vec![("copies".into(), copies)])));
        }
        before_loss.0.sort_unstable_by(|(name, _), (other, _)| name.cmp(other));
        Some(Self {
            config: config.to_owned(),
            copies: copies.map(str::to_owned),
            pre_loss_options: OrderedJsonValue::Object(before_loss).to_string(),
            window_cycle_ticks: word(trial.window_cycle_ticks),
            expected_output_items: word(trial.expected_output_items),
        })
    }

    fn heap_bytes(&self) -> usize {
        self.config.capacity() + self.copies.as_ref().map_or(0, String::capacity) + self.pre_loss_options.capacity()
    }
}

#[derive(Default)]
struct Orbits {
    kept: VecDeque<(UndisturbedOrbitKey, Arc<UndisturbedOrbit>, usize)>,
    bytes: usize,
}

impl Orbits {
    fn take(&mut self, key: &UndisturbedOrbitKey) -> Option<(UndisturbedOrbitKey, Arc<UndisturbedOrbit>, usize)> {
        let index = self.kept.iter().position(|(k, _, _)| k == key)?;
        self.kept.remove(index)
    }

    fn get(&mut self, key: &UndisturbedOrbitKey) -> Option<Arc<UndisturbedOrbit>> {
        let entry = self.take(key)?;
        let orbit = Arc::clone(&entry.1);
        self.kept.push_back(entry);
        Some(orbit)
    }

    fn keep(&mut self, key: UndisturbedOrbitKey, orbit: UndisturbedOrbit) {
        let bytes = key.heap_bytes() + orbit.heap_bytes() + std::mem::size_of_val(&key) + std::mem::size_of_val(&orbit)
            + 2 * std::mem::size_of::<usize>();
        if bytes > ORBITS_KEPT_BYTES {
            return;
        }
        if let Some((_, _, old)) = self.take(&key) {
            self.bytes -= old;
        }
        while self.kept.len() >= ORBITS_KEPT || self.bytes + bytes > ORBITS_KEPT_BYTES {
            let (_, _, old) = self.kept.pop_front().expect("an orbit to evict");
            self.bytes -= old;
        }
        self.kept.push_back((key, Arc::new(orbit), bytes));
        self.bytes += bytes;
    }
}

fn long_loss_trial(options: &RunOptions) -> Option<TrialOptions> {
    let trial = TrialOptions::parse(options.disturbance_trial.as_ref()?).ok()?;
    let window = trial.window_cycle_ticks;
    let bin = if window.fract() == 0.0 {
        window as i64
    } else {
        let exact = options.exact_window_cycle.and_then(|r| crate::fraction::Fraction::of(r.numerator, r.denominator).ok());
        run::subtick_period(window, exact)?.0
    };
    (bin >= ORBIT_SEED_MIN_BIN_TICKS).then_some(trial)
}

/// The bytes of keys and texts a session keeps at most, and the largest text it keeps
const ANSWERS_KEPT_BYTES: usize = 32 << 20;
const ANSWER_KEPT_MAX: usize = 4 << 20;

/// What a run's text is a function of within a session: its config's, options' and layout's exact texts, and the
/// members asked
#[derive(Clone, PartialEq, Eq, Hash)]
struct AnswerKey {
    config: String,
    options: String,
    copies: Option<String>,
    members: Members,
}

impl AnswerKey {
    fn bytes(&self) -> usize {
        self.config.len() + self.options.len() + self.copies.as_ref().map_or(0, String::len)
    }
}

/// Answer texts kept by their key, the least recently asked dropped first past `ANSWERS_KEPT_BYTES`
#[derive(Default)]
struct Answers {
    kept: HashMap<AnswerKey, (String, u64)>,
    bytes: usize,
    clock: u64,
    /// Requests answered from a kept text
    hits: u64,
}

impl Answers {
    fn get(&mut self, key: &AnswerKey) -> Option<String> {
        self.clock += 1;
        let clock = self.clock;
        let text = self.kept.get_mut(key).map(|(text, asked)| {
            *asked = clock;
            text.clone()
        });
        self.hits += u64::from(text.is_some());
        text
    }

    fn keep(&mut self, key: AnswerKey, text: &str) {
        let size = key.bytes() + text.len();
        if size > ANSWER_KEPT_MAX {
            return;
        }
        self.clock += 1;
        self.bytes += size;
        if let Some((old, _)) = self.kept.insert(key.clone(), (text.to_string(), self.clock)) {
            self.bytes -= key.bytes() + old.len();
        }
        while self.bytes > ANSWERS_KEPT_BYTES {
            let oldest = self.kept.iter().min_by_key(|(_, (_, asked))| *asked).map(|(k, _)| k.clone()).expect("a kept answer");
            let (old, _) = self.kept.remove(&oldest).expect("the oldest kept answer");
            self.bytes -= oldest.bytes() + old.len();
        }
    }
}

impl Session {
    fn output_swing_limit(&self, config_text: &str) -> Result<String, String> {
        let config = config::parse_config(config_text)?;
        let (setpoint, overrides) = crate::plan::targets_of(&config.setpoint, config.overrides.as_ref())?;
        let bound = if config.output_lines.is_some() && overrides.terminal_swing_count.is_none() {
            let build = config::build_for_run(&config, &self.data)?.plan_build();
            crate::build::output_belt::swing_limit::output_swing_limit(&config, &build, &setpoint)
        } else {
            None
        };
        Ok(json!({"ok": true, "kind": "output_swing_limit", "bound": bound}).to_string())
    }

    pub fn new(data: config::FactorioGameData, radius: RadiusTable) -> Session {
        Session { data, radius, configs: HashMap::new(), prepared: HashMap::new(), answers: Answers::default(), orbits: Orbits::default() }
    }

    /// `run_unkept`, answered from the texts kept where the same request was asked before: a run's text is a function of
    /// its key and of the session's game data and pickup geometry. Long loss trials can reuse an orbit, so each runs
    /// even where its request was already answered. A refusal is not kept. Check mode runs a kept request again and asks
    /// for the same value (`same_answer`). A batch (`admit` and `run_admitted`) neither reads nor keeps texts.
    pub fn run(&mut self, config_text: &str, options_text: &str, copies_text: Option<&str>, members: Members) -> Result<String, String> {
        let options = RunOptions::parse(options_text);
        let cache_answer = options.as_ref().is_ok_and(|opts| long_loss_trial(opts).is_none());
        let key = cache_answer.then(|| AnswerKey {
            config: config_text.to_string(),
            options: options_text.to_string(),
            copies: copies_text.map(str::to_string),
            members,
        });
        if let Some(text) = key.as_ref().and_then(|key| self.answers.get(key)) {
            #[cfg(feature = "wakecheck")]
            {
                let again = self.run_unkept(config_text, options_text, copies_text, members);
                assert!(again.as_deref().is_ok_and(|again| response::same_answer(again, &text)), "a kept answer differs from its run made again");
            }
            return Ok(text);
        }
        let admitted = self.admit_parsed(config_text, options_text, options, copies_text, members)?;
        let text = self.run_and_keep_orbit(admitted)?;
        if let Some(key) = key {
            self.answers.keep(key, &text);
        }
        Ok(text)
    }

    /// A run from its config's and options' codec texts (the options as entered at the seam: the start rule applied,
    /// `logger`, `debug` and `debug_steps` left out), for a run of the copies its layout's text (`SharedLaneLayout`:
    /// `{rows, copies: {later}}`, the config expanded here from the run's one-copy config), and the members asked for;
    /// its answer text (`response::outcome_text`), or the reason it is refused.
    /// The layout may carry the copies record's config as its member `config` (build/copies.rs `Copies::of`): the install of
    /// the shared lanes and the output belt then reads it, as `installSharedLanes` does
    pub fn run_unkept(&mut self, config_text: &str, options_text: &str, copies_text: Option<&str>, members: Members) -> Result<String, String> {
        let admitted = self.admit(config_text, options_text, copies_text, members)?;
        self.run_and_keep_orbit(admitted)
    }

    /// The first half of `run`, the only one that changes the session: the copies made, the config parsed (kept), the
    /// options parsed, and the planned build prepared where none is kept for its world and options (with what the config
    /// and the options refuse before that). A batch admits its runs one after another, then ticks them (`run_admitted`)
    /// against the session shared read-only.
    pub fn admit(&mut self, config_text: &str, options_text: &str, copies_text: Option<&str>, members: Members) -> Result<Admitted, String> {
        self.admit_parsed(config_text, options_text, RunOptions::parse(options_text), copies_text, members)
    }

    fn admit_parsed(
        &mut self, config_text: &str, options_text: &str, options: Result<RunOptions, String>, copies_text: Option<&str>, members: Members,
    ) -> Result<Admitted, String> {
        // the copies, made for each run as `runOnSharedLanes` makes them inside the run
        let copies = match copies_text {
            None => None,
            Some(layout) => {
                let layout: OrderedJsonValue = serde_json::from_str(layout).map_err(|e| format!("copies: {e}"))?;
                Some(crate::copies::Copies::of(&config::config_input(config_text)?, &layout)?)
            }
        };
        let Session { data, radius, configs, prepared, .. } = self;
        let parsed = configs.entry(config_text.to_string()).or_insert_with(|| {
            let cfg = config::parse_config(config_text)?;
            let value: Value = serde_json::from_str(config_text).map_err(|e| format!("config text: {e}"))?;
            Ok((cfg, world_key(&value)))
        });
        let (cfg, world) = parsed.as_ref().map_err(|why| why.clone())?;
        let opts = options?;
        let mut key = prepared_key(world, &opts);
        if opts.output_swing_wait.is_some() {
            // The certificate also depends on which controls stay always enabled.
            key.push_str(config_text);
        }
        if run::tracks_prepare_states(&opts, &members) {
            key.push_str("|prepare_game_states");
        }
        if !prepared.contains_key(&key) {
            let input = RunInput { config: cfg, options: &opts, data: &*data, radius: &*radius, prepared: None, loss_series: false, members, copies: copies.as_ref() };
            // what the config and the options refuse, before the preparation ticks
            run::refused_before_the_run(&input, None)?;
            if let Ok(p) = run::prepared(&input) {
                prepared.insert(key.clone(), p);
            }
        }
        let orbit_key = long_loss_trial(&opts).and_then(|trial| UndisturbedOrbitKey::of(config_text, copies_text, options_text, &trial));
        let orbit_seed = orbit_key.as_ref().and_then(|key| self.orbits.get(key));
        Ok(Admitted { config_text: config_text.to_string(), options: opts, key, members, copies, orbit_key, orbit_seed })
    }

    fn run_and_keep_orbit(&mut self, admitted: Admitted) -> Result<String, String> {
        let mut orbit = OrbitRun { seed: admitted.orbit_seed.as_deref(), capture: admitted.orbit_key.is_some(), captured: None };
        let text = self.answer_admitted(&admitted, &mut orbit)?;
        if let (Some(key), Some(captured)) = (admitted.orbit_key, orbit.captured) {
            self.orbits.keep(key, captured);
        }
        Ok(text)
    }

    /// The second half of `run`: the run's ticks and its answer, reading the session only (so several admitted runs can
    /// tick at once on threads of their own, each run on one thread)
    pub fn run_admitted(&self, admitted: &Admitted) -> Result<String, String> {
        self.answer_admitted(admitted, &mut OrbitRun { seed: admitted.orbit_seed.as_deref(), ..OrbitRun::default() })
    }

    fn answer_admitted(&self, admitted: &Admitted, orbit: &mut OrbitRun<'_>) -> Result<String, String> {
        let Some(Ok((cfg, _))) = self.configs.get(&admitted.config_text) else {
            return Err("a run that was not admitted".into());
        };
        let input = RunInput { config: cfg, options: &admitted.options, data: &self.data, radius: &self.radius,
            prepared: self.prepared.get(&admitted.key), loss_series: false, members: admitted.members, copies: admitted.copies.as_ref() };
        Ok(match clock_run_with_orbit(&input, orbit)? {
            run::ClockResult::Run(outcome) => response::outcome_text(&outcome, admitted.members),
            run::ClockResult::PhaseCrossings(rows) => response::phase_crossings_text(rows),
        })

    }

    /// A request of the kind "prepare only" (`{"kind": "prepare_only", "config", "options"}`): the prepare step alone, no
    /// run (`run::prepare_only`), its answer `{"ok": true, "kind": "prepare_only", "ticks", "crafts": [[machine id, crafts],
    /// ...]}`; a refusal of the prepare (its config read, its world made, its ticks) is the request's, by the text the
    /// prepare gives. The options (`PrepareOptions`): `every_lane_dead_end` prepares the config with every lane a dead
    /// end (`craftsWithBackpressure`); `plan` adds the member `plan`: what `validateConfig` returns of the core's own plan
    /// on those crafts (`plan_facts`), or `{"refused": <text>}`. Neither reads nor keeps a text of `run`, nor a
    /// prepared world.
    pub fn prepare_only(&mut self, config_text: &str, options_text: &str) -> Result<String, String> {
        let Session { data, radius, configs, .. } = self;
        let parsed = configs.entry(config_text.to_string()).or_insert_with(|| {
            let cfg = config::parse_config(config_text)?;
            let value: Value = serde_json::from_str(config_text).map_err(|e| format!("config text: {e}"))?;
            Ok((cfg, world_key(&value)))
        });
        let (cfg, _) = parsed.as_ref().map_err(|why| why.clone())?;
        let opts = PrepareOptions::parse(options_text)?;
        let dead_end = opts.every_lane_dead_end == Some(true);
        let (prepared, plan) = if opts.plan == Some(true) {
            if dead_end {
                return Err("prepare_only: plan with every_lane_dead_end (the plan is of the config as it is)".into());
            }
            let (prepared, plan) = plan_facts(cfg, data, radius, opts.fractional_swings == Some(true))?;
            (prepared, Some(plan))
        } else {
            (Some(run::prepare_only(cfg, data, radius, dead_end)?), None)
        };
        let (ticks, crafts) = prepared.unzip();
        Ok(KindAnswer::PrepareOnly { ticks, crafts, plan }.text())
    }

    /// A request of the kind "part" (`{"kind": "part", "config", "options": "{}", "steps": [...]}`): the steps applied to
    /// the parts of the world its config makes (a config of `null`: no world, lone parts only), with no tick of the
    /// world (part.rs); its answer `{"ok": true, "kind": "part", "build", "answers"}`. The config is parsed once and kept
    /// as a run's is; neither reads nor keeps a text of `run`, nor a prepared world.
    pub fn part(&mut self, config_text: &str, options_text: &str, steps: &[OrderedJsonValue]) -> Result<String, String> {
        let Session { data, radius, configs, .. } = self;
        let config_value: Value = serde_json::from_str(config_text).map_err(|e| format!("config text: {e}"))?;
        if config_value.is_null() {
            return part::answer(None, options_text, steps, data, radius);
        }
        let parsed = configs.entry(config_text.to_string()).or_insert_with(|| {
            let cfg = config::parse_config(config_text)?;
            Ok((cfg, world_key(&config_value)))
        });
        let (cfg, _) = parsed.as_ref().map_err(|why| why.clone())?;
        part::answer(Some(cfg), options_text, steps, data, radius)
    }

    /// Forgets every prepared world (after a run that panicked, whose preparation may have been cut short)
    pub fn forget_prepared(&mut self) {
        self.prepared.clear();
        self.orbits = Orbits::default();
    }

    /// Configs parsed and worlds prepared so far
    pub fn sizes(&self) -> (usize, usize) {
        (self.configs.len(), self.prepared.len())
    }

    /// Requests answered from a kept text so far, the texts kept and their bytes with their keys'
    pub fn answers_kept(&self) -> (u64, usize, usize) {
        (self.answers.hits, self.answers.kept.len(), self.answers.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gear_request(period: u32) -> (Value, Value) {
        let fixture: Value = serde_json::from_str(include_str!("../../tests/fixtures/fractional-loss.json")).unwrap();
        let mut config = fixture["config"].clone();
        let mut options = fixture["options"].clone();
        config["chests"][1] = json!({
            "type": "infinity-chest", "id": 2, "item_filter": [], "remove_unfiltered_items": true
        });
        config["inserters"][0]["overrides"]["enable_control"]["window_cycle_ticks"] = json!(period);
        config["inserters"][1]["overrides"]["enable_control"]["window_cycle_ticks"] = json!(period);
        config["inserters"][1]["overrides"]["enable_control"]["ranges"] = json!([{ "start": 114, "end": 125 }]);
        options.as_object_mut().unwrap().remove("exact_window_cycle");
        options["window_cycle_ticks"] = json!(period);
        options["disturbance_trial"]["window_cycle_ticks"] = json!(period);
        options["disturbance_trial"]["places"] = json!([0.0]);
        options["disturbance_trial"]["shares"] = json!([1.0, 0.5]);
        (config, options)
    }

    #[test]
    fn only_short_loss_trials_keep_answer_text() {
        for (period, kept) in [(1200, 1), (1201, 0)] {
            let (config, mut options) = gear_request(period);
            options["disturbance_trial"]["loss"] = json!({"kind": "none"});
            let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
            let mut session = Session::new(data, RadiusTable::builtin());
            let (config, options) = (config.to_string(), options.to_string());
            session.run(&config, &options, None, Members::default()).unwrap();
            session.run(&config, &options, None, Members::default()).unwrap();
            let (hits, count, _) = session.answers_kept();
            assert_eq!((hits, count), (kept, kept as usize), "period {period}");
        }
    }

    #[test]
    fn long_loss_seeds_aligned_and_partial_restores_and_survives_forget_prepared() {
        let (config, cut) = gear_request(10648);
        let config = config.to_string();
        let mut none = cut.clone();
        none["disturbance_trial"]["loss"] = json!({ "kind": "none" });
        let mut partial = cut.clone();
        // A known stop gives a partial cut through an entire supply window.
        partial["disturbance_trial"]["skipped_trials"] = json!([{ "plan_index": 0, "stopped_after_ticks": 21300 }]);
        let partial = partial.to_string();
        let cut = cut.to_string();
        let none = none.to_string();
        let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let mut session = Session::new(data, RadiusTable::builtin());
        let run = |session: &mut Session, options: &str| {
            let text = session.run(&config, options, None, Members::default()).unwrap();
            let value: Value = serde_json::from_str(&text).unwrap();
            value["fields"]["disturbance_trial"].clone()
        };
        let cold = run(&mut session, &cut);
        assert_eq!(cold["recovers"], true, "{cold}");
        let cold_partial = run(&mut session, &partial);
        assert_eq!(cold_partial["recovers"], true, "{cold_partial}");
        let undisturbed = run(&mut session, &none);
        assert_eq!(undisturbed["recovers"], true, "{undisturbed}");
        assert_eq!(session.orbits.kept.len(), 1, "{undisturbed}");
        let warm = run(&mut session, &cut);
        for i in 0..2 {
            let trial = &warm["trials"][i];
            assert_eq!(trial["proven"], true, "{trial}");
            assert_eq!(trial["recovers"], cold["trials"][i]["recovers"]);
            assert_eq!(trial["restore_at"], cold["trials"][i]["restore_at"]);
            assert_eq!(trial["loss_ticks"], cold["trials"][i]["loss_ticks"]);
            assert_eq!(trial["output_during_loss"], cold["trials"][i]["output_during_loss"]);
        }
        assert_eq!(warm["trials"][0]["restore_at"], 0.0);
        assert_eq!(warm["trials"][0]["output_per_bin"].as_array().unwrap().len(), 1);
        assert!(cold["trials"][0]["output_per_bin"].as_array().unwrap().len() > 1);
        assert_ne!(warm["trials"][1]["restore_at"], 0.0);
        assert_eq!(warm["trials"][1]["recovered_after_bins"], 1.0);

        let warm_partial = run(&mut session, &partial);
        let trial = &warm_partial["trials"][0];
        assert_eq!(trial["loss_ticks"], 10650.0);
        assert_eq!(trial["restore_at"], 2.0);
        assert_eq!(trial["recovers"], true, "{warm_partial}");
        assert_eq!(trial["proven"], true);
        assert!(trial["output_per_bin"].as_array().unwrap().len() < cold_partial["trials"][0]["output_per_bin"].as_array().unwrap().len(),
            "seeded {trial}, unseeded {}", cold_partial["trials"][0]);
        assert_eq!(session.answers_kept(), (0, 0, 0));
        session.forget_prepared();
        assert_eq!(run(&mut session, &cut), cold);
        run(&mut session, &none);
        assert_eq!(run(&mut session, &cut), warm);
    }

    #[test]
    fn orbit_key_uses_the_exact_clock_and_copy_layout() {
        let (config, opts) = gear_request(10648);
        let config = config.to_string();
        let key_of = |config: &str, copies, options: &Value| {
            let options = options.to_string();
            let trial = long_loss_trial(&RunOptions::parse(&options).unwrap()).unwrap();
            UndisturbedOrbitKey::of(config, copies, &options, &trial).unwrap()
        };
        let key = key_of(&config, None, &opts);
        let mut none = opts.clone();
        none["disturbance_trial"]["loss"] = json!({ "kind": "none" });
        assert!(key == key_of(&config, None, &none));
        assert!(key != key_of(&config, Some(r#"{"rows":[]}"#), &none));
        none["competing_takers_order"] = json!([]);
        assert!(key != key_of(&config, None, &none));
        let mut shifted: Value = serde_json::from_str(&config).unwrap();
        shifted["inserters"][0]["overrides"]["enable_control"]["ranges"] = json!([{ "start": 15, "end": 20 }]);
        assert!(key != key_of(&shifted.to_string(), None, &opts));
        assert!(key_of(&config, Some(r#"{"rows":[0]}"#), &opts) != key_of(&config, Some(r#"{"rows":[1]}"#), &opts));
    }
}
