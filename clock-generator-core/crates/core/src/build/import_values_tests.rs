//! The values that the import gives for the entities of a build, against the values that the simulator runs with. The engine writes
//! both the configuration of a run and what the import gives for its entities (`clock-generator/tests/import/core-values.ts`). This
//! test makes the world and the plan of that run and reads the values there. docs/maintainer/entity-records.md says how to run it
//! over a folder of builds.
use super::*;
use crate::belts::Stock;
use crate::config::{config_of_input, RadiusTable};
use crate::copies::{install_shared_lanes, twin_of, Copies};
use crate::world::inserter::InserterPhase;
use crate::world::{Pickup, Target, World};
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;

const ENGINE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator");
const NO_ROCKET_PARTS: &str = "a rocket silo only takes items in, and the core crafts no rocket parts";
const NO_RATE: &str = "a lane that neither copies share nor a drill fills has stock without end";
const FED: &str = "inserters put the items onto the lane, so none come in at a rate";
const NO_PICKUP: &str = "no inserter takes from the belt";
const FACTS: [&str; 12] = ["speed", "productivity", "fuel", "stack", "lane end", "judged end", "supply", "hand", "hand of an item", "drop ticks", "step", "bonus step"];

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Expected {
    entity: String,
    fact: String,
    item: Option<String>,
    value: Value,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Run {
    run: String,
    config: OrderedJsonValue,
    copies: Option<OrderedJsonValue>,
    values: Vec<Expected>,
}

/// A build, or the reason why the import gives no configuration for it
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    build: String,
    #[serde(default)]
    runs: Vec<Run>,
    refused: Option<String>,
}

/// A value where the simulator has it: `place` says where
#[derive(Debug)]
struct Seen {
    entity: String,
    fact: &'static str,
    item: Option<String>,
    place: &'static str,
    value: Value,
}

/// What a run uses, and why it has no use of a value
#[derive(Default)]
struct Used {
    seen: Vec<Seen>,
    unused: BTreeMap<(String, &'static str), &'static str>,
}

impl Used {
    fn see(&mut self, id: &str, fact: &'static str, place: &'static str, value: Value) {
        self.seen.push(Seen { entity: twin_of(id), fact, item: None, place, value });
    }

    fn see_on(&mut self, belt: &str, lane: usize, fact: &'static str, place: &'static str, value: Value) {
        self.seen.push(Seen { entity: lane_of(belt, lane), fact, item: None, place, value });
    }
}

fn lane_of(belt: &str, lane: usize) -> String {
    format!("{} lane {}", twin_of(belt), lane + 1)
}

fn name_of(item: &ItemRef) -> String {
    format!("{} {}", json!(item.quality).as_str().expect("a quality is a word"), item.name)
}

/// The same value: a number to its last bit
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        _ => match (a.as_f64(), b.as_f64()) {
            (Some(a), Some(b)) => a.to_bits() == b.to_bits(),
            _ => a == b,
        },
    }
}

/// The build, the world and its labels, made as a run makes them
fn made(run: &Run, data: &FactorioGameData) -> Res<(Build, World, Labels, Vec<(String, usize)>)> {
    let config = config_of_input(&run.config)?;
    let Some(layout) = &run.copies else {
        let build = build_for_run(&config, data)?;
        let (world, labels) = world_of(&build, data, &RadiusTable::builtin(), false)?;
        return Ok((build, world, labels, vec![]));
    };
    let copies = Copies::of(&run.config, layout)?;
    let build = build_of_copies(&copies.all, &config, data)?;
    let (mut world, labels) = world_of(&build, data, &RadiusTable::builtin(), false)?;
    install_shared_lanes(&mut world, &labels, copies.install_config(&config), &copies.rows)?;
    let rows = copies.rows.iter().map(|row| (format!("belt:{}", row.belt_id), usize::from(row.lane) - 1)).collect();
    Ok((build, world, labels, rows))
}

/// Every value of the import's facts that this run uses, in the world and in the plan
fn used_by(run: &Run, data: &FactorioGameData) -> Res<Used> {
    let (build, world, labels, rows) = made(run, data)?;
    let plan = build.plan_build();
    let mut used = Used::default();
    let item = |k: usize| name_of(&world.items[k]);

    for (id, machine) in labels.machines.iter().zip(&world.machines) {
        used.see(id, "speed", "machine of the world", json!(machine.crafting_speed));
        used.see(id, "productivity", "machine of the world", json!(machine.bonus_per_craft));
        used.see(id, "fuel", "burner of the world", json!(machine.burner.as_ref().map(|burner| item(burner.fuel_item))));
    }
    for machine in &plan.machines {
        used.see(&machine.key, "speed", "machine of the plan", json!(machine.crafting_speed));
        used.see(&machine.key, "productivity", "machine of the plan", json!(machine.productivity / 100.0));
        used.see(&machine.key, "fuel", "machine of the plan", json!(machine.fuel.as_ref().map(|fuel| name_of(&fuel.item))));
    }
    for (id, _) in &labels.containers {
        for fact in ["speed", "productivity"] {
            used.unused.insert((twin_of(id), fact), NO_ROCKET_PARTS);
        }
    }

    // a lane whose end the user does not know runs with an infinite end
    let end_of = |bi: usize, li: usize, dead_end: bool| json!(match (dead_end, build.belts[bi].1.lanes[li].stated_unknown) {
        (true, _) => "dead_end",
        (false, true) => "unknown",
        (false, false) => "infinite",
    });
    for (bi, (id, belt)) in labels.belts.iter().zip(&world.belts.belts).enumerate() {
        for (li, &lane) in belt.lanes.iter().enumerate() {
            used.see_on(id, li, "stack", "lane of the world", json!(world.belts.lanes[lane].stack_size));
            used.see_on(id, li, "lane end", "lane of the plan", json!(plan.belt_lanes[bi].1[li].1.map(|dead_end| end_of(bi, li, dead_end))));
            used.see_on(id, li, "stack", "lane of the plan", json!(plan.belt_lane_stacks[bi].1[li].1));
        }
    }
    // the shared lanes: a row of the copies each, or the lane that a drill fills
    let mut shared: BTreeMap<usize, (String, usize)> = rows.into_iter().enumerate().collect();
    for (drill, state) in build.drills.iter().zip(&world.drills) {
        if let (Some((li, _, _)), Target::Belt { belt, lane, .. }) = (drill.belt_drop, &state.target) {
            shared.insert(*lane, (labels.belts[*belt].clone(), li));
        }
    }
    if shared.len() != world.belts.shared_lanes.len() {
        return Err("a shared lane that belongs to no lane of a belt".into());
    }
    for (k, (id, li)) in &shared {
        let lane = &world.belts.shared_lanes[*k];
        used.see_on(id, *li, "stack", "shared lane", json!(lane.stack_size));
        if lane.feeders.is_empty() {
            used.see_on(id, *li, "supply", "shared lane", json!([lane.supply.numerator, lane.supply.denominator]));
        } else {
            used.unused.insert((lane_of(id, *li), "supply"), FED);
        }
    }
    let taken: BTreeSet<usize> = world.inserters.iter().filter_map(|inserter| if let Pickup::Belt { belt, .. } = &inserter.pickup { Some(*belt) } else { None }).collect();
    for (bi, (id, belt)) in labels.belts.iter().zip(&build.belts).enumerate() {
        for (li, lane) in belt.1.lanes.iter().enumerate() {
            if !shared.values().any(|(belt, lane)| (twin_of(belt), *lane) == (twin_of(id), li)) {
                used.unused.insert((lane_of(id, li), "supply"), NO_RATE);
            }
            if taken.contains(&bi) {
                used.see_on(id, li, "judged end", "lookup of a pickup", json!(match lane.judged_end { Some(true) => "dead_end", Some(false) => "infinite", None => "unknown" }));
            } else {
                used.unused.insert((lane_of(id, li), "judged end"), NO_PICKUP);
            }
        }
    }
    for inserter in &world.inserters {
        let Pickup::Belt { belt, stocks, .. } = &inserter.pickup else { continue };
        for (li, &stock) in stocks.iter().enumerate() {
            let (dead_end, stack_size) = match &world.belts.stocks[stock] {
                Stock::Backpressure { stack_size, .. } => (true, Some(*stack_size)),
                Stock::Moving { stack_size, .. } => (false, Some(*stack_size)),
                Stock::Reach { lane, .. } => (world.belts.shared_lanes[*lane].infinite_end.is_none(), None),
                Stock::Fed { dead_end, .. } => (*dead_end, None),
            };
            used.see_on(&labels.belts[*belt], li, "lane end", "pickup of the world", end_of(*belt, li, dead_end));
            if let Some(stack_size) = stack_size {
                used.see_on(&labels.belts[*belt], li, "stack", "pickup of the world", json!(stack_size));
            }
        }
    }

    for (inserter, (id, _)) in world.inserters.iter().zip(&labels.inserters) {
        for &k in &inserter.items {
            used.seen.push(Seen { entity: twin_of(id), fact: "hand of an item", item: Some(item(k)), place: "inserter of the world", value: json!(inserter.hand_size_of[k]) });
        }
    }
    for inserter in &plan.inserters {
        used.see(&inserter.key, "hand", "inserter of the plan", json!(inserter.stack_size));
        for (item, hand) in inserter.items.iter().zip(&inserter.hands) {
            used.seen.push(Seen { entity: twin_of(&inserter.key), fact: "hand of an item", item: Some(name_of(item)), place: "inserter of the plan", value: json!(hand) });
        }
        if inserter.sink.starts_with("belt:") {
            used.see(&inserter.key, "drop ticks", "inserter of the plan", inserter.drop_ticks.as_ref().map_or_else(|why| json!(why), |ticks| json!(ticks)));
        }
    }
    for (id, drill) in labels.drills.iter().zip(&world.drills) {
        used.see(id, "step", "drill of the world", json!(drill.step));
        used.see(id, "bonus step", "drill of the world", json!(drill.bonus_step));
    }
    Ok(used)
}

/// Every difference between what the import gives and what the run uses, with the entity and both values. A value on one side
/// only is a difference too, unless the run says why it has no use of it.
fn differences(expected: &[Expected], used: &Used) -> Vec<String> {
    let mut out = Vec::new();
    let named = |entity: &str, fact: &str, item: &Option<String>| format!("{entity}, {fact}{}", item.as_ref().map_or(String::new(), |item| format!(" ({item})")));
    for one in expected {
        let name = named(&one.entity, &one.fact, &one.item);
        let places: Vec<&Seen> = used.seen.iter().filter(|seen| seen.entity == one.entity && seen.fact == one.fact && seen.item == one.item).collect();
        if places.is_empty() && !used.unused.keys().any(|(entity, fact)| *entity == one.entity && *fact == one.fact) {
            out.push(format!("{name}: the import gives {}, and the core has no such value", one.value));
        }
        out.extend(places.iter().filter(|seen| !same(&seen.value, &one.value)).map(|seen| format!("{name}: the import gives {}, the {} has {}", one.value, seen.place, seen.value)));
    }
    let known = |seen: &&Seen| expected.iter().any(|one| seen.entity == one.entity && seen.fact == one.fact && seen.item == one.item);
    out.extend(used.seen.iter().filter(|seen| !known(seen)).map(|seen| format!("{}: the {} has {}, and the import gives none", named(&seen.entity, seen.fact, &seen.item), seen.place, seen.value)));
    out
}

fn game_data() -> FactorioGameData {
    serde_json::from_str(&std::fs::read_to_string(format!("{ENGINE}/resources/data-filtered.json")).expect("the game data")).expect("the game data's JSON")
}

fn cases_in(path: &std::path::Path) -> Vec<Case> {
    let text = std::fs::read_to_string(path).unwrap_or_else(|why| panic!("{}: {why}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|why| panic!("{}: {why}", path.display()))
}

/// The small builds that the engine's own test keeps up to date. The first two, "calculated" and "stated", have every fact.
fn small_builds() -> Vec<Case> {
    cases_in(&std::path::Path::new(ENGINE).join("tests/import/core-values.json"))
}

/// What a comparison of builds found
#[derive(Default)]
struct Report {
    compared: BTreeMap<(&'static str, &'static str), usize>,
    unused: BTreeMap<(&'static str, &'static str), usize>,
    refused: Vec<String>,
    differences: Vec<String>,
}

/// Compares these builds. `refusals` names the builds that the import or the core may refuse, each with words of the reason.
fn compare(cases: &[Case], refusals: &BTreeMap<String, String>, data: &FactorioGameData) -> Report {
    let mut report = Report::default();
    for case in cases {
        let mut refused: Vec<String> = case.refused.iter().map(|why| format!("the import: {why}")).collect();
        if case.refused.is_none() && case.runs.is_empty() {
            report.differences.push(format!("{}: no run", case.build));
        }
        for run in &case.runs {
            match used_by(run, data) {
                Err(why) => refused.push(format!("the core, {}: {why}", run.run)),
                Ok(_) if run.values.is_empty() => report.differences.push(format!("{}, {}: no value", case.build, run.run)),
                Ok(used) => {
                    report.differences.extend(differences(&run.values, &used).into_iter().map(|difference| format!("{}, {}: {difference}", case.build, run.run)));
                    for seen in &used.seen {
                        *report.compared.entry((seen.fact, seen.place)).or_default() += 1;
                    }
                    for one in &run.values {
                        if let Some(((_, fact), why)) = used.unused.iter().find(|((entity, fact), _)| *entity == one.entity && *fact == one.fact)
                            && !used.seen.iter().any(|seen| seen.entity == one.entity && seen.fact == one.fact) {
                            *report.unused.entry((fact, why)).or_default() += 1;
                        }
                    }
                }
            }
        }
        match refusals.get(&case.build) {
            None => report.differences.extend(refused.iter().map(|why| format!("{}: refused by {why}", case.build))),
            Some(_) if refused.is_empty() => report.differences.push(format!("{}: named as refused, and it is not", case.build)),
            Some(words) => report.differences.extend(refused.iter().filter(|why| !why.contains(words.as_str())).map(|why| format!("{}: refused for another reason by {why}", case.build))),
        }
        report.refused.extend(refused.into_iter().map(|why| format!("{}: {why}", case.build)));
    }
    report.differences.extend(refusals.keys().filter(|build| !cases.iter().any(|case| case.build == **build)).map(|build| format!("{build}: named as refused, and not in the list")));
    report
}

/// The builds of every file of a folder that the engine's test wrote. `refused.json` names the builds that may be refused.
fn compare_folder(folder: &std::path::Path, data: &FactorioGameData) -> Res<(usize, Report)> {
    let mut files: Vec<_> = std::fs::read_dir(folder).map_err(|why| format!("{}: {why}", folder.display()))?.map(|file| file.expect("a file of the folder").path())
        .filter(|file| file.extension().is_some_and(|end| end == "json") && file.file_name().is_some_and(|name| name != "refused.json")).collect();
    files.sort();
    let cases: Vec<Case> = files.iter().flat_map(|file| cases_in(file)).collect();
    if cases.iter().all(|case| case.runs.is_empty()) {
        return Err(format!("{}: no build to compare", folder.display()));
    }
    let named = folder.join("refused.json");
    let refusals = if named.exists() { serde_json::from_str(&std::fs::read_to_string(named).expect("refused.json")).map_err(|why| format!("refused.json: {why}"))? } else { BTreeMap::new() };
    Ok((cases.len(), compare(&cases, &refusals, data)))
}

#[test]
fn the_simulator_runs_with_the_values_of_the_import() {
    let report = compare(&small_builds(), &BTreeMap::new(), &game_data());
    assert_eq!((report.differences, report.refused), (vec![], vec![]));
    let compared: BTreeSet<&str> = report.compared.keys().map(|(fact, _)| *fact).collect();
    assert_eq!(compared, FACTS.into(), "each fact has a place in the core");
    let unused: Vec<_> = report.unused.keys().copied().collect();
    assert_eq!(unused, [("judged end", NO_PICKUP), ("productivity", NO_ROCKET_PARTS), ("speed", NO_ROCKET_PARTS), ("supply", NO_RATE), ("supply", FED)], "what the core has no use of, and why");
}

/// The smallest change of a value
fn changed(value: &Value) -> Value {
    match value {
        Value::Array(ratio) => json!([ratio[0].as_f64().expect("a numerator") + 1.0, ratio[1]]),
        value => value.as_f64().map_or(json!("another"), |number| json!(number.next_up())),
    }
}

#[test]
fn a_changed_value_of_the_import_is_a_difference() {
    let data = game_data();
    for case in small_builds() {
        let mut found = BTreeSet::new();
        for run in &case.runs {
            let used = used_by(run, &data).expect("the run");
            for (k, one) in run.values.iter().enumerate() {
                let mut values = run.values.clone();
                values[k].value = changed(&one.value);
                let places = used.seen.iter().filter(|seen| seen.entity == one.entity && seen.fact == one.fact && seen.item == one.item).count();
                let found_now = differences(&values, &used);
                assert_eq!(found_now.len(), places, "{}, {}, {} {}", case.build, run.run, one.entity, one.fact);
                assert!(found_now.iter().all(|it| it.starts_with(&format!("{}, {}", one.entity, one.fact)) && it.contains(&values[k].value.to_string())), "{found_now:?}");
                if places > 0 {
                    found.insert(one.fact.clone());
                    values.remove(k);
                    assert_eq!(differences(&values, &used).len(), places, "a value that the import does not give");
                } else {
                    values[k].entity = "machine:99".into();
                    assert_eq!(differences(&values, &used).len(), 1, "a value without a place or a reason");
                }
            }
        }
        if ["calculated", "stated"].contains(&case.build.as_str()) {
            assert_eq!(found, FACTS.map(String::from).into(), "{}: each fact was changed", case.build);
        }
    }
}

/// The hand is at the belt from its first drop until it holds nothing, which is as long as the import gives for a free belt
#[test]
fn a_hand_drops_onto_a_belt_for_as_long_as_the_import_gives() {
    let data = game_data();
    let counted = small_builds().iter().filter(|case| case.build != "fed by a drill").map(|case| {
        let run = &case.runs[0];
        let (_, mut world, labels, _) = made(run, &data).expect("the world");
        let planned: Vec<_> = run.values.iter().filter(|one| one.fact == "drop ticks").collect();
        assert_eq!(planned.len(), 1, "{}: one inserter drops onto a belt", case.build);
        let k = labels.inserters.iter().position(|(id, _)| *id == planned[0].entity).expect("the inserter");
        let mut ticks = 0;
        for _ in 0..2000 {
            crate::step(&mut world).expect("a tick");
            match world.inserters[k].phase {
                InserterPhase::Drop => ticks += 1,
                _ if ticks > 0 => break,
                _ => {}
            }
        }
        assert_eq!(planned[0].value, json!(ticks), "{}: the import and the ticks of the world", case.build);
        ticks
    }).collect::<Vec<_>>();
    // 16 gears in stacks of 4, 5 gears in stacks of 1, and one stack of 4
    assert_eq!(counted, [5, 7, 1]);
}

#[test]
fn a_refused_build_is_not_a_comparison() {
    let data = game_data();
    let refused = || Case { build: "refused".into(), runs: vec![], refused: Some("no configuration".into()) };
    let mut broken = small_builds().remove(0);
    broken.runs[0].config = serde_json::from_value(json!({})).expect("a JSON value");
    let found = |cases: &[Case], refusals: &[(&str, &str)]| {
        let report = compare(cases, &refusals.iter().map(|(build, why)| (build.to_string(), why.to_string())).collect(), &data);
        (report.differences.len(), report.refused.len())
    };
    assert_eq!(found(&[refused()], &[]), (1, 1));
    assert_eq!(found(&[refused()], &[("refused", "no configuration")]), (0, 1));
    assert_eq!(found(&[refused()], &[("refused", "another reason")]), (1, 1));
    assert_eq!(found(&[broken], &[]), (1, 1));
    assert_eq!(found(&small_builds(), &[("calculated", "")]), (1, 0), "named as refused, and it is not");
    assert_eq!(found(&small_builds(), &[("elsewhere", "")]), (1, 0), "named as refused, and not there");
    assert_eq!(found(&[Case { refused: None, ..refused() }], &[]), (1, 0), "no run");
    let mut bare = small_builds().remove(0);
    bare.runs[0].values.clear();
    assert_eq!(found(&[bare], &[]), (1, 0), "a run with no value");
    let folder = std::env::temp_dir().join(format!("import-values-{}", std::process::id()));
    std::fs::create_dir_all(&folder).expect("a folder");
    let empty = compare_folder(&folder, &data).err();
    std::fs::remove_dir(&folder).expect("the folder goes");
    assert_eq!(empty, Some(format!("{}: no build to compare", folder.display())));
    assert!(compare_folder(&folder, &data).is_err(), "no folder");
}

#[test]
#[ignore = "needs a folder of builds in CLOCK_CORE_VALUES"]
fn the_simulator_runs_with_the_values_of_the_import_in_a_folder_of_builds() {
    let folder = std::env::var("CLOCK_CORE_VALUES").expect("CLOCK_CORE_VALUES names the folder that the engine's test wrote");
    let (builds, report) = compare_folder(std::path::Path::new(&folder), &game_data()).unwrap();
    println!("{builds} builds");
    report.compared.iter().for_each(|((fact, place), count)| println!("compared {count}: {fact}, {place}"));
    report.unused.iter().for_each(|((fact, why), count)| println!("no use of {count}: {fact}, {why}"));
    report.refused.iter().for_each(|refused| println!("refused: {refused}"));
    assert!(report.differences.is_empty(), "{} differences\n{}", report.differences.len(), report.differences.join("\n"));
}
