//! The preflight of `output_lines`: what the config alone makes each drop eligible for, by its effective inserter id and
//! copy. A refusal the config shows is a fallback of every drop of its component; imported records are carried; a
//! fallback goes before any other entry of its key; a marked drop with no section is legacy; a hand section's drops are
//! `hand`. The copies of the lines are checked against the setpoint's.
use super::*;
use crate::config::config_of_value;
use serde_json::json;

const SAMPLE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/config-samples/science/automation/automation-240.json");

/// The automation science 240 sample at `copies`, without its output belt where `lines` are given, with them as its
/// `output_lines`. Its inserter 2 puts the science onto belt 2, a turbo belt with stacks of 4.
fn sample(copies: u64, lines: Option<Value>) -> Value {
    let mut config: Value = serde_json::from_str(&std::fs::read_to_string(SAMPLE).expect("the sample")).expect("JSON");
    let object = config.as_object_mut().expect("an object");
    object.remove("format");
    object["setpoint"]["copies"] = json!(copies);
    if let Some(lines) = lines {
        object.remove("output_belt");
        object.insert("output_lines".into(), lines);
    }
    config
}

fn config(value: Value) -> Config {
    config_of_value(value).expect("the config decodes")
}

/// Two copies of inserter 2: copy 1 drops on line `a`, which runs into a splitter whose outputs end in loaders; copy 2
/// drops on line `own`, which ends in a loader of its own. Two components: the splitter's, and `own`'s.
fn lines_with_a_splitter(input_priority: &str, output_priority: &str) -> Value {
    json!({
        "lines": [
            { "id": "a", "length": 256 }, { "id": "b", "length": 256 }, { "id": "c", "length": 256 }, { "id": "d", "length": 256 },
            { "id": "e", "length": 256, "end": "loader" }, { "id": "f", "length": 256, "end": "loader" },
            { "id": "g", "length": 256, "end": "loader" }, { "id": "h", "length": 256, "end": "loader" },
            { "id": "own", "length": 512, "end": "loader" },
        ],
        "side_loads": [],
        "splitters": [{ "inputs": { "left": ["a", "b"], "right": ["c", "d"] }, "outputs": { "left": ["e", "f"], "right": ["g", "h"] },
            "input_priority": input_priority, "output_priority": output_priority }],
        "drops": [
            { "inserter": 2, "copy": 1, "entity": 7, "line": "a", "spot": 128 },
            { "inserter": 2, "copy": 2, "entity": 8, "line": "own", "spot": 128 },
        ],
        "terminal_lanes": [
            { "line": "e", "belt": 2, "lane": 1, "physical": 1 }, { "line": "f", "belt": 2, "lane": 1, "physical": 2 },
            { "line": "g", "belt": 2, "lane": 1, "physical": 1 }, { "line": "h", "belt": 2, "lane": 1, "physical": 2 },
            { "line": "own", "belt": 2, "lane": 1, "physical": 1 },
        ],
        "copies": 2,
        "fallbacks": [],
    })
}

fn graph(inserter: u64, copy: u64) -> DropStatus {
    DropStatus { inserter, copy, status: Status::Graph }
}

#[test]
fn every_drop_of_lines_the_model_runs_is_eligible_for_the_graph_and_the_text_names_it_eligible() {
    let config = config(sample(2, Some(lines_with_a_splitter("left", "right"))));
    assert_eq!(preflight(&config).expect("a preflight"), vec![graph(2, 1), graph(2, 2)]);
    let text: Value = serde_json::from_str(&preflight_text(&serde_json::to_string(&sample(2, Some(lines_with_a_splitter("left", "right")))).unwrap())).unwrap();
    assert_eq!(text, json!({ "ok": true, "preflight": [{ "inserter": 2, "copy": 1, "eligible": "graph" }, { "inserter": 2, "copy": 2, "eligible": "graph" }] }));
}

#[test]
fn a_splitter_with_no_priority_is_a_fallback_of_every_drop_of_its_component_and_of_none_other() {
    for (input, output) in [("none", "right"), ("left", "none")] {
        let statuses = preflight(&config(sample(2, Some(lines_with_a_splitter(input, output))))).expect("a preflight");
        let Status::Fallback { rule, entity, .. } = &statuses[0].status else { panic!("a fallback: {statuses:?}") };
        assert_eq!((statuses[0].inserter, statuses[0].copy, *rule, *entity), (2, 1, FallbackRule::SplitterPriorityNone, Some(7)));
        assert_eq!(statuses[1], graph(2, 2));
    }
}

#[test]
fn a_second_splitter_on_one_component_is_a_fallback_of_its_drops() {
    let mut lines = lines_with_a_splitter("left", "right");
    // a second splitter after the first's left output: e and f run into it, its outputs end in loaders
    for id in ["e", "f"] {
        lines["lines"].as_array_mut().unwrap().iter_mut().find(|l| l["id"] == id).unwrap().as_object_mut().unwrap().remove("end");
    }
    for id in ["x", "y"] {
        lines["lines"].as_array_mut().unwrap().push(json!({ "id": id, "length": 256 }));
    }
    for id in ["i", "j", "k", "l"] {
        lines["lines"].as_array_mut().unwrap().push(json!({ "id": id, "length": 256, "end": "loader" }));
        lines["terminal_lanes"].as_array_mut().unwrap().push(json!({ "line": id, "belt": 2, "lane": 1, "physical": 1 }));
    }
    lines["terminal_lanes"].as_array_mut().unwrap().retain(|t| t["line"] != "e" && t["line"] != "f");
    lines["splitters"].as_array_mut().unwrap().push(json!({ "inputs": { "left": ["e", "f"], "right": ["x", "y"] },
        "outputs": { "left": ["i", "j"], "right": ["k", "l"] }, "input_priority": "left", "output_priority": "left" }));
    let statuses = preflight(&config(sample(2, Some(lines)))).expect("a preflight");
    assert!(matches!(statuses[0].status, Status::Fallback { rule: FallbackRule::SplitterSeveral, .. }), "{statuses:?}");
    assert_eq!(statuses[1], graph(2, 2));
}

#[test]
fn a_drop_onto_a_belt_the_model_does_not_run_is_a_fallback_of_its_component() {
    let mut value = sample(2, Some(lines_with_a_splitter("left", "right")));
    value["belts"].as_array_mut().unwrap().iter_mut().find(|b| b["id"] == 2).unwrap()["type"] = json!("express-transport-belt");
    let statuses = preflight(&config(value)).expect("a preflight");
    assert!(statuses.iter().all(|s| matches!(s.status, Status::Fallback { rule: FallbackRule::BeltNotModelled, .. })), "{statuses:?}");
}

#[test]
fn an_imported_record_is_carried_and_goes_before_the_graph_entry_of_its_key() {
    let mut lines = lines_with_a_splitter("left", "right");
    lines["fallbacks"] = json!([{ "inserter": 2, "copy": 2, "entity": 8, "rule": "drop-no-rule", "reason": "No rule." }]);
    let statuses = preflight(&config(sample(2, Some(lines)))).expect("a preflight");
    assert_eq!(statuses[0], graph(2, 1));
    assert_eq!(statuses[1], DropStatus { inserter: 2, copy: 2, status: Status::Fallback { rule: FallbackRule::DropNoRule, reason: "No rule.".into(), entity: Some(8) } });
    assert_eq!(statuses.len(), 2);
}

#[test]
fn a_section_of_fallbacks_alone_carries_its_records_and_installs_no_line() {
    let lines = json!({ "fallbacks": [{ "inserter": 2, "copy": 1, "entity": null, "rule": "graph-refused", "reason": "Refused." }] });
    let statuses = preflight(&config(sample(1, Some(lines)))).expect("a preflight");
    assert_eq!(statuses, vec![DropStatus { inserter: 2, copy: 1, status: Status::Fallback { rule: FallbackRule::GraphRefused, reason: "Refused.".into(), entity: None } }]);
}

#[test]
fn a_marked_drop_with_no_section_is_legacy_in_every_copy_and_a_hand_section_gives_hand() {
    let mut value = sample(2, None);
    value.as_object_mut().unwrap().remove("output_belt");
    value["inserters"][1]["sink"]["drop_capture"] = json!({ "status": "side-loaded", "tiles": 2 });
    let statuses = preflight(&config(value)).expect("a preflight");
    assert_eq!(statuses, vec![DropStatus { inserter: 2, copy: 1, status: Status::Legacy }, DropStatus { inserter: 2, copy: 2, status: Status::Legacy }]);
    // the sample's own hand section at its 9 copies: one drop of inserter 2 in each copy
    let hand = preflight(&config(sample(9, None))).expect("a preflight");
    assert_eq!(hand, (1..=9).map(|copy| DropStatus { inserter: 2, copy, status: Status::Hand }).collect::<Vec<_>>());
    assert_eq!(hand[0].value("eligible"), json!({ "inserter": 2, "copy": 1, "eligible": "hand" }));
}

#[test]
fn lines_of_other_copies_than_the_setpoint_are_refused_with_words() {
    let refused = preflight(&config(sample(3, Some(lines_with_a_splitter("left", "right"))))).err().expect("refused");
    assert_eq!(refused, "The output lines hold 2 copies, and the setpoint asks for 3. The run takes the output lines only at the copies they hold.");
    let text: Value = serde_json::from_str(&preflight_text(&serde_json::to_string(&sample(3, Some(lines_with_a_splitter("left", "right")))).unwrap())).unwrap();
    assert_eq!(text["ok"], json!(false));
}

#[test]
fn preflight_text_ignores_undefined_object_members_and_still_refuses_invalid_inputs() {
    let plain = sample(2, Some(lines_with_a_splitter("left", "right")));
    let expected: Value = serde_json::from_str(&preflight_text(&serde_json::to_string(&plain).unwrap())).unwrap();
    assert_eq!(expected["ok"], json!(true));

    let mut with_undefined = plain.clone();
    let object = with_undefined.as_object_mut().unwrap();
    object.insert("drills".into(), json!({ "~": "u" }));
    object.insert("overrides".into(), json!({ "~": "u" }));
    object["machines"][0].as_object_mut().unwrap().insert("energy_consumption_bonus".into(), json!({ "~": "u" }));
    let actual: Value = serde_json::from_str(&preflight_text(&serde_json::to_string(&with_undefined).unwrap())).unwrap();
    assert_eq!(actual, expected);

    let mut nan_member = plain.clone();
    nan_member["machines"][0].as_object_mut().unwrap().insert("energy_consumption_bonus".into(), json!({ "~": "NaN" }));
    let nan_answer: Value = serde_json::from_str(&preflight_text(&serde_json::to_string(&nan_member).unwrap())).unwrap();
    assert_eq!(nan_answer["ok"], json!(false));
    assert!(nan_answer["refused"].as_str().unwrap().contains("codec marker"), "{nan_answer}");

    let mut array_undefined = plain.clone();
    array_undefined["belts"].as_array_mut().unwrap().push(json!({ "~": "u" }));
    let array_answer: Value = serde_json::from_str(&preflight_text(&serde_json::to_string(&array_undefined).unwrap())).unwrap();
    assert_eq!(array_answer["ok"], json!(false));
    assert!(array_answer["refused"].as_str().unwrap().contains("codec marker"), "{array_answer}");
}
