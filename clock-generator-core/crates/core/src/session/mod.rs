//! Admission, dispatch and caches for one host job.
pub(crate) mod part;
mod loss_feeds;
mod controls;
mod held;
pub(crate) mod warmup;

use crate::config::{self, RadiusTable};
use crate::contracts::config::Config;
use crate::contracts::options::{PrepareOptions, RunOptions};
use crate::contracts::request::{Members, Operation, Request};
use crate::contracts::response::{self, plan::transfer_plan_as_value, KindAnswer};
use crate::recording::wake_count;
use crate::run::{self, Prepared, RunInput};
use crate::serialization::{json_numbers::codec_number, OrderedJsonValue};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;

impl Request {
    pub fn run(&self, session: &mut Session) -> Result<String, String> {
        match &self.operation {
            Operation::Run { members, copies } => session.run(&self.config, &self.options, copies.as_deref(), *members),
            Operation::Prepare => session.prepare_only(&self.config, &self.options),
            Operation::OutputSwingLimit => session.output_swing_limit(&self.config),
            Operation::Part(steps) => session.part(&self.config, &self.options, steps),
            Operation::HeldSeries(id, place) => Ok(session.held.answer(*id, *place)),
        }
    }
}

/// A config without its `enable_control` members (the windows and clocks), as text with sorted keys: its world
pub fn world_key(config: &Value) -> String {
    let input = OrderedJsonValue::deserialize(config).expect("a JSON value");
    ordered_world_key(&input)
}

// Sort references for the key alone. The config decoder still sees the caller's
// original member order for iteration and diagnostics.
fn ordered_world_key(input: &OrderedJsonValue) -> String {
    struct WorldKey<'a>(&'a OrderedJsonValue);
    impl Serialize for WorldKey<'_> {
        fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            match self.0 {
                OrderedJsonValue::Object(o) => {
                    let mut entries: Vec<_> = o.0.iter().filter(|(key, _)| key != "enable_control").collect();
                    entries.sort_unstable_by(|a, b| a.0.cmp(&b.0));
                    serializer.collect_map(entries.into_iter().map(|(key, value)| (key, WorldKey(value))))
                }
                OrderedJsonValue::Array(a) => serializer.collect_seq(a.iter().map(WorldKey)),
                OrderedJsonValue::Scalar(value) => value.serialize(serializer),
            }
        }
    }
    serde_json::to_string(&WorldKey(input)).expect("a world key serializes")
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
        let facts = json!({
            "transfer_plan": transfer_plan["serializable_transfer_plan"],
            "used_lcm": codec_number(plan.recipe_lcm),
            "output_swings_per_cycle": codec_number(plan.output_swings_per_cycle(&b)),
            "cycle_ticks": codec_number(plan.total_duration_ticks.to_decimal()),
            "window_cycle_ticks": codec_number(plan.window_cycle_ticks()?),
        });
        Ok(facts)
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
    build: Arc<Build>,
    options: RunOptions,
    key: String,
    prepared_here: bool,
    members: Members,
    copies: Option<crate::copies::Copies>,
    warmup_key: Option<warmup::WarmupBaseKey>,
}

pub struct Session {
    data: config::FactorioGameData,
    radius: RadiusTable,
    configs: Builds,
    prepared: HashMap<String, Prepared>,
    answers: Answers,
    warmups: warmup::WarmupCache,
    held: held::Stocks,
}

/// A config read from its text, with its world key
struct Build {
    config: Config,
    world_key: Arc<str>,
}

/// The builds a session keeps at most. A generation asks for a build several times in a row and seldom comes back to it.
const BUILDS_KEPT: usize = 64;

/// The builds read last by their config's text, the least recently asked dropped first past `BUILDS_KEPT`. An admitted run
/// holds its own build, so a dropped one stays until its runs are done.
#[derive(Default)]
struct Builds {
    kept: HashMap<String, (Result<Arc<Build>, String>, u64)>,
    controls: Option<controls::Pattern>,
    clock: u64,
    /// Configs parsed so far, the dropped ones too
    parsed: usize,
}

impl Builds {
    fn read(&mut self, config_text: &str) -> Result<Arc<Build>, String> {
        self.clock += 1;
        if let Some((build, asked)) = self.kept.get_mut(config_text) {
            *asked = self.clock;
            return build.clone();
        }
        let build = (|| {
            if let Some(build) = self.controls.as_mut().and_then(|pattern| pattern.read(config_text)) {
                return Ok(build);
            }
            let mut input: OrderedJsonValue = serde_json::from_str(config_text).map_err(|e| format!("config text: {e}"))?;
            // The key includes undefined markers even though the simulator drops them.
            let world_key = ordered_world_key(&input);
            input.strip_undefined()?;
            let config = config::config_of_input(&input)?;
            let build = Arc::new(Build { config, world_key: world_key.into() });
            self.controls = controls::Pattern::of(config_text, &build);
            Ok(build)
        })();
        self.parsed += 1;
        if self.kept.len() >= BUILDS_KEPT {
            let oldest = self.kept.iter().min_by_key(|(_, (_, asked))| *asked).map(|(text, _)| text.clone()).expect("a kept build");
            self.kept.remove(&oldest);
        }
        self.kept.insert(config_text.to_string(), (build.clone(), self.clock));
        build
    }
}

/// The bytes of keys and texts a session keeps at most, and the largest text it keeps
const ANSWERS_KEPT_BYTES: usize = 16 << 20;
const ANSWER_KEPT_MAX: usize = 4 << 20;
/// Charge compact members at their ordinary wire size. Changing the cache's
/// eviction order changes which calls get an empty loop ledger. Count bytes
/// without allocating a second reply, stopping at the admission limit.
#[derive(Default)]
pub(crate) struct AnswerSize {
    ordinary: usize,
    compact: usize,
}

impl AnswerSize {
    pub(crate) fn encoded(&mut self, compact: impl serde::Serialize, ordinary: impl serde::Serialize) -> Box<serde_json::value::RawValue> {
        let text = crate::serialization::written::written(compact);
        self.compact += text.get().len();
        if self.ordinary <= ANSWER_KEPT_MAX && serde_json::to_writer(&mut *self, &ordinary).is_err() {
            self.ordinary = ANSWER_KEPT_MAX + 1;
        }
        text
    }

    fn bytes(&self, wire: usize) -> usize {
        wire - self.compact + self.ordinary
    }
}

impl std::io::Write for AnswerSize {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.ordinary += bytes.len();
        if self.ordinary > ANSWER_KEPT_MAX {
            return Err(std::io::ErrorKind::WriteZero.into());
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[test]
fn compact_members_charge_the_ordinary_bytes_up_to_the_admission_limit() {
    let mut size = AnswerSize::default();
    let first = size.encoded([1, 2], ["one", "two"]);
    let second = size.encoded("longer", 3);
    let wire = 20 + first.get().len() + second.get().len();
    assert_eq!(size.bytes(wire), 20 + r#"["one","two"]"#.len() + 1);
    let last = size.encoded(0, "x".repeat(ANSWER_KEPT_MAX));
    assert!(size.bytes(wire + last.get().len()) > ANSWER_KEPT_MAX);
}

/// What the maker log's timetable adds to a request's options text: `"record_timetable":true` and `"log_timetable":true`,
/// each with its comma
const LOG_TIMETABLE_OPTION_BYTES: usize = r#""record_timetable":true,"#.len() + r#""log_timetable":true,"#.len();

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

/// Answer texts kept by their key, the least recently asked dropped first past `ANSWERS_KEPT_BYTES`. Each is counted by
/// its bytes as the session gives them (`Session::run`): for a run that records the maker log's timetable, those of the
/// same run without it.
#[derive(Default)]
struct Answers {
    kept: HashMap<AnswerKey, (String, u64, usize)>,
    bytes: usize,
    clock: u64,
    /// Requests answered from a kept text
    hits: u64,
}

impl Answers {
    fn get(&mut self, key: &AnswerKey) -> Option<String> {
        self.clock += 1;
        let clock = self.clock;
        let text = self.kept.get_mut(key).map(|(text, asked, _)| {
            *asked = clock;
            text.clone()
        });
        self.hits += u64::from(text.is_some());
        text
    }

    /// Keeps `text` counted as `size` bytes
    fn keep(&mut self, key: AnswerKey, text: &str, size: usize) {
        if size > ANSWER_KEPT_MAX {
            return;
        }
        self.clock += 1;
        self.bytes += size;
        if let Some((_, _, old)) = self.kept.insert(key, (text.to_string(), self.clock, size)) {
            self.bytes -= old;
        }
        while self.bytes > ANSWERS_KEPT_BYTES {
            let oldest = self.kept.iter().min_by_key(|(_, (_, asked, _))| *asked).map(|(k, _)| k.clone()).expect("a kept answer");
            let (_, _, old) = self.kept.remove(&oldest).expect("the oldest kept answer");
            self.bytes -= old;
        }
    }
}

/// The answer of a run, with the counts of its recording where the options ask for them, and the bytes of it that are not
/// charged (`AnswerSize`): those of the counts and of writing the series as texts
fn answer_text(outcome: &run::RunOutcome, admitted: &Admitted, held: Option<(u64, &std::cell::RefCell<Vec<String>>)>) -> (String, usize) {
    let counted = admitted.options.wake_count.as_ref().zip(outcome.stock.as_ref().and_then(|stock| stock.as_ref().ok()))
        .and_then(|(request, stock)| wake_count::count(request, stock, outcome.fields.state_repeat.as_ref()))
        .map(|counts| crate::serialization::written::written(&counts));
    let uncharged = std::cell::Cell::new(counted.as_ref().map_or(0, |counts| r#""wake_count":,"#.len() + counts.get().len()));
    let text = response::outcome_text_with(outcome, admitted.members, response::Beside { wake_count: counted.as_deref(), text_bytes: Some(&uncharged), held, ..Default::default() });
    (text, uncharged.get())
}

/// The bytes of the option `wake_count` in a request's options text, with its name and comma
fn wake_count_option_bytes(options_text: &str) -> usize {
    const NAME: &str = r#""wake_count":"#;
    options_text.split_once(NAME).and_then(|(_, rest)| serde_json::Deserializer::from_str(rest).into_iter::<&serde_json::value::RawValue>().next()?.ok())
        .map_or(0, |request| NAME.len() + request.get().len() + 1)
}

#[test]
fn the_option_wake_count_is_not_charged() {
    let (with, without) = (r#"{"a":1,"wake_count":{"inserters":[{"inserter_id":"x","b":[1]}]},"c":[2]}"#, r#"{"a":1,"c":[2]}"#);
    assert_eq!(with.len() - wake_count_option_bytes(with), without.len());
    assert_eq!(wake_count_option_bytes(without), 0);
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
        Session { data, radius, configs: Builds::default(), prepared: HashMap::new(), answers: Answers::default(), warmups: warmup::WarmupCache::bounded(), held: held::Stocks::default() }
    }

    pub fn set_warmup_cache_limit(&mut self, limit: usize) {
        self.warmups.set_limit(limit);
    }

    pub fn set_warmup_cache_byte_limit(&mut self, byte_limit: Option<usize>) {
        self.warmups.set_byte_limit(byte_limit);
    }

    pub fn warmup_cache_stats(&self) -> &warmup::WarmupCacheStats {
        self.warmups.stats()
    }

    /// `run_unkept` with reuse of completed answers. The request, game data and pickup geometry determine the result.
    /// The loop ledger records the work of this call, so a cache hit reuses the result with an empty work count.
    /// Check mode runs the request again and compares the result of the two calls. A refusal is not kept.
    pub fn run(&mut self, config_text: &str, options_text: &str, copies_text: Option<&str>, members: Members) -> Result<String, String> {
        // check mode compares two answers, and each would keep its stock as another
        #[cfg(feature = "wakecheck")]
        let members = Members { stock_held: false, stock_texts: members.stock_texts || members.stock_held, ..members };
        let key = AnswerKey {
            config: config_text.to_string(),
            options: options_text.to_string(),
            copies: copies_text.map(str::to_string),
            members,
        };
        if let Some(text) = self.answers.get(&key) {
            #[cfg(feature = "wakecheck")]
            {
                let again = self.run_unkept(config_text, options_text, copies_text, members);
                assert!(again.as_deref().is_ok_and(|again| response::same_answer(&response::reused_outcome_text(again), &response::reused_outcome_text(&text))), "a kept answer differs from its run made again");
            }
            return Ok(response::reused_outcome_text(&text));
        }
        let admitted = self.admit(config_text, options_text, copies_text, members)?;
        let (text, text_bytes) = self.run_admitted_counted(&admitted)?;
        let log_option_bytes = if admitted.options.log_timetable == Some(true) { LOG_TIMETABLE_OPTION_BYTES } else { 0 };
        let size = key.bytes().saturating_sub(log_option_bytes + wake_count_option_bytes(options_text)) + text_bytes;
        self.answers.keep(key, &text, size);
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
        self.run_admitted_counted(&admitted).map(|(text, _)| text)
    }

    /// The first half of `run`, the only one that changes the session: the copies made, the config parsed (kept), the
    /// options parsed, and the planned build prepared where none is kept for its world and options (with what the config
    /// and the options refuse before that).
    pub fn admit(&mut self, config_text: &str, options_text: &str, copies_text: Option<&str>, members: Members) -> Result<Admitted, String> {
        if members.loss_feeds && copies_text.is_some() {
            return Err(loss_feeds::ON_COPIES.into());
        }
        // the copies, made for each run as `runOnSharedLanes` makes them inside the run
        let copies = match copies_text {
            None => None,
            Some(layout) => {
                let layout: OrderedJsonValue = serde_json::from_str(layout).map_err(|e| format!("copies: {e}"))?;
                Some(crate::copies::Copies::of(&config::config_input(config_text)?, &layout)?)
            }
        };
        let Session { data, radius, configs, prepared, .. } = self;
        let build = configs.read(config_text)?;
        let (cfg, world) = (&build.config, &build.world_key);
        let opts = RunOptions::parse(options_text)?;
        let mut key = prepared_key(world, &opts);
        if opts.output_swing_wait.is_some() {
            // The certificate also depends on which controls stay always enabled.
            key.push_str(config_text);
        }
        if run::tracks_prepare_states(&opts, &members) {
            key.push_str("|prepare_game_states");
        }
        let mut prepared_here = false;
        if !prepared.contains_key(&key) {
            let input = RunInput { config: cfg, options: &opts, data: &*data, radius: &*radius, prepared: None, loss_series: false, members, copies: copies.as_ref() };
            // what the config and the options refuse, before the preparation ticks
            run::refused_before_the_run(&input, None)?;
            if let Ok(p) = run::prepared(&input) {
                prepared.insert(key.clone(), p);
                prepared_here = true;
            }
        }
        let warmup_key = if self.warmups.enabled() && !members.loss_feeds {
            Some(warmup::WarmupBaseKey::of(config_text, options_text, copies_text, members)?)
        } else {
            None
        };
        Ok(Admitted { build, options: opts, key, prepared_here, members, copies, warmup_key })
    }

    /// The second half of `run`: the run's ticks and its answer, reading the session only
    pub fn run_admitted(&self, admitted: &Admitted) -> Result<String, String> {
        self.run_admitted_inner(admitted, None).map(|(text, _)| text)
    }

    /// `run_admitted`, with the bytes its answers' bounds count for the text: its length, or for a run that records the
    /// maker log's timetable (`log_timetable`) the length of the same answer without the timetable
    fn run_admitted_counted(&mut self, admitted: &Admitted) -> Result<(String, usize), String> {
        let warmup_cache = admitted.warmup_key.as_ref().map(|k| (&mut self.warmups, k));
        let Session { data, radius, prepared, held, .. } = self;
        let counted = |text: String| { let bytes = text.len(); (text, bytes) };
        let cfg = &admitted.build.config;
        let feeds = admitted.members.loss_feeds;
        let input = RunInput { config: cfg, options: &admitted.options, data, radius,
            prepared: prepared.get(&admitted.key), loss_series: feeds, members: admitted.members, copies: admitted.copies.as_ref() };
        if feeds {
            return loss_feeds::answer(&input).map(counted);
        }
        Ok(match crate::execution::run::clock_run_with_warmup_cache(&input, None, warmup_cache)? {
            run::ClockResult::Run(mut outcome) => {
                if admitted.prepared_here && input.prepared.is_some() {
                    for work in [&mut outcome.loop_ledger.prepare, &mut outcome.loop_ledger.backpressure_prepare].into_iter().flatten() {
                        *work = crate::execution::outcome::LoopWork::stepped(work.credited);
                    }
                }
                let names = std::cell::RefCell::new(Vec::new());
                let holding = (admitted.members.stock_held && matches!(outcome.stock, Some(Ok(_)))).then(|| (held.next(), &names));
                let (text, uncharged) = answer_text(&outcome, admitted, holding);
                let answer = if admitted.options.log_timetable == Some(true) && outcome.timetable.take().is_some() {
                    let (without, uncharged) = answer_text(&outcome, admitted, holding);
                    (text, outcome.answer_size.bytes(without.len() - uncharged))
                } else {
                    let bytes = outcome.answer_size.bytes(text.len() - uncharged);
                    (text, bytes)
                };
                if let (Some(_), Some(Ok(stock))) = (holding, outcome.stock.take()) {
                    held.keep(stock, names.into_inner());
                }
                answer
            }
            run::ClockResult::PhaseCrossings(rows) => counted(response::phase_crossings_text(rows)),
        })
    }

    fn run_admitted_inner(&self, admitted: &Admitted, _unused: Option<()>) -> Result<(String, usize), String> {
        let counted = |text: String| { let bytes = text.len(); (text, bytes) };
        let cfg = &admitted.build.config;
        let feeds = admitted.members.loss_feeds;
        let input = RunInput { config: cfg, options: &admitted.options, data: &self.data, radius: &self.radius,
            prepared: self.prepared.get(&admitted.key), loss_series: feeds, members: admitted.members, copies: admitted.copies.as_ref() };
        if feeds {
            return loss_feeds::answer(&input).map(counted);
        }
        Ok(match run::clock_run(&input, None)? {
            run::ClockResult::Run(mut outcome) => {
                if admitted.prepared_here && input.prepared.is_some() {
                    for work in [&mut outcome.loop_ledger.prepare, &mut outcome.loop_ledger.backpressure_prepare].into_iter().flatten() {
                        *work = crate::execution::outcome::LoopWork::stepped(work.credited);
                    }
                }
                let (text, uncharged) = answer_text(&outcome, admitted, None);
                if admitted.options.log_timetable == Some(true) && outcome.timetable.take().is_some() {
                    let (without, uncharged) = answer_text(&outcome, admitted, None);
                    (text, outcome.answer_size.bytes(without.len() - uncharged))
                } else {
                    let bytes = outcome.answer_size.bytes(text.len() - uncharged);
                    (text, bytes)
                }
            }
            run::ClockResult::PhaseCrossings(rows) => counted(response::phase_crossings_text(rows)),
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
        let build = configs.read(config_text)?;
        let cfg = &build.config;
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
        part::answer(Some(&configs.read(config_text)?.config), options_text, steps, data, radius)
    }

    /// Forgets every prepared world (after a run that panicked, whose preparation may have been cut short)
    pub fn forget_prepared(&mut self) {
        self.prepared.clear();
        self.warmups.clear();
    }

    /// Configs parsed and worlds prepared so far. A config dropped past `BUILDS_KEPT` and asked again is parsed, and counted, again
    pub fn sizes(&self) -> (usize, usize) {
        (self.configs.parsed, self.prepared.len())
    }

    /// Requests answered from a kept text so far, the texts kept and their bytes with their keys'
    pub fn answers_kept(&self) -> (u64, usize, usize) {
        (self.answers.hits, self.answers.kept.len(), self.answers.bytes)
    }
}
