//! The two front ends of a hand section agree: the core's `join_of(geometry(section))` written in the words of
//! `output_lines` equals the TypeScript accessor's (`outputLineOf`, then `outputLineFormOf`) on each sample that states
//! `output_belt`. The forms are files written once from the accessor; its own test reads them too, and neither test writes them.
use super::*;
use crate::config::config_of_value;
use serde_json::{json, Value};

const SAMPLES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/config-samples");
const FORMS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/src/entities/belt/join/fixtures/hand-section-forms");

/// The samples that state `output_belt`
const HAND_SECTION_SAMPLES: [&str; 7] = [
    "science/automation/automation-240.json",
    "science/logistic/logistic-240.json",
    "science/military/military-240.json",
    "science/utility/utility-120-processing-unit-and-lds-on-one-belt.json",
    "intermediates/flying-robot-frame/flying-robot-frame-80.json",
    "smelting/lithium-plate/lithium-plate-80-silo-chest.json",
    "smelting/iron-plate/iron-plate-80-car-chest.json",
];

fn end_word(end: End) -> &'static str {
    match end {
        End::Loader => "loader",
        End::Shut => "shut",
        End::None | End::Opening => unreachable!("a layout line states a loader or a shut end"),
    }
}

fn onto_word(entity: Layout) -> &'static str {
    match entity {
        Layout::Straight => "belt",
        Layout::Exit => "underground-exit",
        Layout::Entrance => "underground-entrance",
    }
}

fn sample_config(file: &str) -> Config {
    let mut sample: Value = serde_json::from_str(&std::fs::read_to_string(format!("{SAMPLES}/{file}")).expect("the sample")).expect("JSON");
    // the sample file's format version is the generator's, not a config member
    sample.as_object_mut().expect("an object").remove("format");
    config_of_value(sample).expect("the config")
}

/// The join of a config's section in the words of `output_lines`, with its loader lines (`OutputLineForm`)
fn form_of(config: &Config) -> Value {
    let section = section_of(config).expect("the section").expect("a section");
    let join = join_of(&geometry(&section, copy_spacing_of(config).expect("the spacing")).expect("the geometry")).expect("the join");
    let outputs = output_inserters_of(config).expect("the output inserters");
    let k = outputs.len() as i64;
    let lines: Vec<Value> = join
        .lines
        .iter()
        .map(|l| {
            let mut line = json!({ "id": l.id, "length": l.length });
            if let Some(feeds) = &l.feeds {
                line["feeds"] = json!(feeds);
            }
            if let Some(end) = l.end {
                line["end"] = json!(end_word(end));
            }
            line
        })
        .collect();
    let side_loads: Vec<Value> = join
        .side_loads
        .iter()
        .map(|s| json!({ "sender": s.sender, "receiver": s.receiver, "side": if s.downstream { "downstream" } else { "upstream" }, "onto": onto_word(s.entity) }))
        .collect();
    let splitters: Vec<Value> = join
        .splitters
        .iter()
        .map(|s| {
            json!({
                "inputs": { "left": s.inputs[0], "right": s.inputs[1] },
                "outputs": { "left": s.outputs[0], "right": s.outputs[1] },
                "input_priority": LANES[s.input_priority],
                "output_priority": LANES[s.output_priority],
            })
        })
        .collect();
    // number (c - 1) k + j is the j-th output inserter of copy c; by inserter, then copy
    let mut drops: Vec<(u64, i64, &str, i64)> =
        join.drops.iter().map(|(at, line, spot)| (outputs[(at - 1).rem_euclid(k) as usize], (at - 1).div_euclid(k) + 1, line.as_str(), *spot)).collect();
    drops.sort_by_key(|d| (d.0, d.1));
    let drops: Vec<Value> =
        drops.iter().map(|(inserter, copy, line, spot)| json!({ "inserter": inserter, "copy": copy, "entity": null, "line": line, "spot": spot })).collect();
    json!({
        "lines": lines,
        "side_loads": side_loads,
        "splitters": splitters,
        "drops": drops,
        "copies": config.setpoint.copies.map(|copies| if copies.fract() == 0.0 { json!(copies as u64) } else { json!(copies) }),
        "end_lines": join.infinite_end_lines,
    })
}

#[test]
fn the_core_join_of_each_hand_section_equals_the_accessor_form() {
    for file in HAND_SECTION_SAMPLES {
        let config = sample_config(file);
        let name = file.rsplit('/').next().expect("a name");
        let form: Value = serde_json::from_str(&std::fs::read_to_string(format!("{FORMS}/{name}")).expect("the form")).expect("JSON");
        let ours = form_of(&config);
        for member in ["lines", "side_loads", "splitters", "drops", "copies", "end_lines"] {
            assert_eq!(ours[member], form[member], "{file}: {member} of the core's join and of the accessor differ");
        }
        assert_eq!(ours, form, "{file}");
    }
}

/// Both ways into the run give the join the inserters' drops, so both cut the lanes before a splitter at the same places. The
/// drop onto the logistic science build's splitter lane has 3 belts between, which the game cuts 435 from the splitter
/// (`drop-3-belts` in clock-generator/tests/game/mechanics/splitter/side-load-cases.ts)
#[test]
fn both_sections_cut_the_lanes_before_a_splitter_alike() {
    let mut splitters = 0;
    for file in HAND_SECTION_SAMPLES {
        let config = sample_config(file);
        let section = section_of(&config).unwrap().unwrap();
        let join = join_of(&geometry(&section, copy_spacing_of(&config).unwrap()).unwrap()).unwrap();
        let (belt, _, _) = model_of(&join, 0).unwrap();
        let cuts = |belt: &OutputBelt| belt.lines.iter().filter(|l| l.splitter_input.is_some()).map(|l| l.cut).collect::<Vec<_>>();
        let mut form: Value = serde_json::from_str(&std::fs::read_to_string(format!("{FORMS}/{}", file.rsplit('/').next().unwrap())).unwrap()).unwrap();
        form.as_object_mut().unwrap().remove("end_lines");
        form["terminal_lanes"] = json!([]);
        form["fallbacks"] = json!([]);
        let graph = serde_json::from_value::<crate::contracts::output_lines::OutputLines>(form).unwrap().decoded().unwrap();
        assert_eq!(cuts(&replay_output_lines(&graph).unwrap().0), cuts(&belt), "{file}");
        splitters += belt.splitters.len();
        if file.ends_with("logistic-240.json") {
            let cut: Vec<i64> = cuts(&belt).into_iter().filter(|&cut| cut != crate::output_belt::NO_CUT).collect();
            assert_eq!(cut, [435], "{file}");
        }
    }
    assert_eq!(splitters, 2, "the automation science and logistic science samples have a splitter");
}
