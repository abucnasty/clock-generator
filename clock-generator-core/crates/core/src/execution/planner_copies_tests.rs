use super::*;
use super::super::prepare::prepared;
use serde_json::{json, Value};

/// The rocket fuel sample at two copies, `items_per_second` for both: inserters 10, 12 and 13 carry only nutrients, the
/// biochambers' fuel, and 11 takes only the jellynut seeds, a by-product. Its unstated lane ends are the ones the
/// generator states.
fn rocket_fuel_at_two_copies(items_per_second: u32) -> Value {
    let mut value: Value =
        serde_json::from_str(include_str!("../../../../../clock-generator/resources/config-samples/gleba/rocket-fuel/rocket-fuel-60.json")).unwrap();
    value.as_object_mut().unwrap().remove("format");
    value["setpoint"]["copies"] = json!(2);
    value["setpoint"]["items_per_second"] = json!(items_per_second);
    for lane in value["belts"][1]["lanes"].as_array_mut().unwrap() {
        lane["lane_end"] = json!({"kind": "infinite"});
    }
    value
}

/// Every inserter but `planner` on ALWAYS, so that only those are on the planner's control
fn with_only_on_the_planner(mut value: Value, planner: &[u64]) -> Value {
    for inserter in value["inserters"].as_array_mut().unwrap() {
        if !planner.contains(&inserter["id"].as_u64().unwrap()) {
            inserter["overrides"] = json!({"enable_control": {"mode": "ALWAYS"}});
        }
    }
    value
}

fn data() -> config::FactorioGameData {
    serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap()
}

/// A run of the copies of `value` with one later copy, whole, and no shared lane rows
fn two_copies(value: &Value) -> crate::copies::Copies {
    let layout = json!({"rows": [], "copies": {"later": ["whole"]}});
    crate::copies::Copies::of(&serde_json::from_value(value.clone()).unwrap(), &serde_json::from_value(layout).unwrap()).unwrap()
}

/// At 60 a second for both copies the biochambers craft well under the whole time, so their planned crafting shares are
/// under 1 and the fuel lasts longer than at a share of 1
#[test]
fn a_later_copys_fuel_inserter_runs_its_twins_clock() {
    let value = with_only_on_the_planner(rocket_fuel_at_two_copies(60), &[10, 12, 13]);
    let config = config::config_of_value(value.clone()).unwrap();
    let data = data();
    let radius = RadiusTable::builtin();
    let options = RunOptions { cold_start: Some(true), ..Default::default() };
    let input = RunInput { config: &config, options: &options, data: &data, radius: &radius, prepared: None, loss_series: false, members: Members::default(), copies: None };
    let prepared = prepared(&input).unwrap();
    let plan = &prepared.plan;
    // every copy's build, as a run of the copies makes it, and its clocks over every copy's registry
    let copies = two_copies(&value);
    let cold = config::build_of_copies(&copies.all, &config, &data).unwrap();
    let b = cold.plan_build();
    let clocks = cold_inserter_clocks(&b, plan).unwrap();
    let controls = cold_planner_controls(&cold, &b, plan, &clocks).unwrap();
    let clock_of = |id: &str| clocks.iter().find(|c| c.inserter == id).unwrap_or_else(|| panic!("no clock of {id}"));
    let control_of = |id: &str| format!("{:?}", controls.iter().find(|(c, _)| c == id).unwrap_or_else(|| panic!("no control of {id}")).1);
    let stride = crate::copies::COPY_NUMBER_STRIDE;
    let mut differs = Vec::new();
    for n in [10, 12, 13] {
        let (twin, later) = (format!("inserter:{n}"), format!("inserter:{}", stride + n));
        let own = clock_of(&twin);
        assert_eq!((own.kind, own.own_clock), ("fuel", true), "{twin}");
        // the later copy runs the twin's modulus and window, the control the factory makes for the twin
        assert_eq!(control_of(&later), control_of(&twin), "{later}");
        assert_eq!(control_of(&later), format!("{:?}", planning::unplanned_clock(own).unwrap()), "{later}");
        // the clock made for its own id is on a crafting share of 1 (its machine has no planned share): a lookup by it
        // would run another modulus
        let by_own_id = clock_of(&later);
        eprintln!("{twin}: modulus {} window {}..={}; {later} by its own id: modulus {} window {}..={}",
            own.modulus, own.windows[0].0, own.windows[0].1, by_own_id.modulus, by_own_id.windows[0].0, by_own_id.windows[0].1);
        differs.push(by_own_id.modulus != own.modulus);
    }
    assert!(differs.iter().all(|d| *d), "{differs:?}");
}

#[test]
fn a_run_of_the_copies_takes_fuel_only_inserters_on_the_planners_control() {
    let data = data();
    let options = RunOptions { cold_start: Some(true), build_copies: Some(json!(2)), ..Default::default() };
    let input_of = |config: &'_ config::Config, copies: &'_ crate::copies::Copies, check: &dyn Fn(Res<()>)| {
        let radius = RadiusTable::builtin();
        let input = RunInput { config, options: &options, data: &data, radius: &radius, prepared: None, loss_series: false, members: Members::default(), copies: Some(copies) };
        check(refused_before_the_run(&input, None));
    };
    // the fuel-only inserters alone
    let value = with_only_on_the_planner(rocket_fuel_at_two_copies(120), &[10, 12, 13]);
    input_of(&config::config_of_value(value.clone()).unwrap(), &two_copies(&value), &|r| assert_eq!(r, Ok(())));
    // a by-product-only inserter stays refused by name
    let value = with_only_on_the_planner(rocket_fuel_at_two_copies(120), &[10, 11, 12, 13]);
    input_of(&config::config_of_value(value.clone()).unwrap(), &two_copies(&value), &|r| {
        let refused = r.unwrap_err();
        assert!(refused.starts_with("inserter:11: a by-product-only inserter") && refused.ends_with("(not ported)"), "{refused}");
    });
    // any other inserter on the planner's control is refused as in a run of one copy
    let value = with_only_on_the_planner(rocket_fuel_at_two_copies(120), &[1, 10, 12, 13]);
    input_of(&config::config_of_value(value.clone()).unwrap(), &two_copies(&value), &|r| {
        assert_eq!(r, Err("inserter:1: a planner's control in a cold run (not ported)".to_string()));
    });
}
