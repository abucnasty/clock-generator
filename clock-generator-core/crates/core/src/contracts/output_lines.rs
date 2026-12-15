//! The `output_lines` section of a config (clock-generator/src/config/output-lines.ts, `OutputLinesSchema`): the output
//! lines the import reads from the blueprint, as the join model's layout written out as data. Decode only: the checks of
//! the section (`outputLinesProblems`) stay TypeScript, and no run reads it yet. A section is either the full form, with
//! every member, or `{ fallbacks }` alone, which reads as one copy with no line.
#![forbid(unsafe_code)]

use serde::Deserialize;

type Res<T> = Result<T, String>;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum LineEnd {
    Shut,
    Loader,
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct OutputLine {
    pub id: String,
    /// In 1/256 tile
    pub length: i64,
    pub feeds: Option<String>,
    pub end: Option<LineEnd>,
    /// The belt piece's entity number in the blueprint and its transport line index
    pub entity: Option<u64>,
    pub line: Option<u64>,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SideLoadSide {
    Downstream,
    Upstream,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ReceivingEntity {
    Belt,
    UndergroundExit,
    UndergroundEntrance,
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct OutputSideLoad {
    pub sender: String,
    pub receiver: String,
    pub side: SideLoadSide,
    pub onto: ReceivingEntity,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SplitterPriority {
    Left,
    Right,
    None,
}

/// The lines of lane 1 and lane 2 on each side
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SplitterSides {
    pub left: [String; 2],
    pub right: [String; 2],
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct OutputSplitter {
    pub inputs: SplitterSides,
    pub outputs: SplitterSides,
    pub input_priority: SplitterPriority,
    pub output_priority: SplitterPriority,
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct OutputDrop {
    /// The effective inserter id (`id`, else its place in `inserters` from 1)
    pub inserter: u64,
    /// From 1
    pub copy: u64,
    /// The blueprint inserter, or null
    pub entity: Option<u64>,
    pub line: String,
    /// In 1/256 tile from the end of `line`
    pub spot: i64,
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct TerminalLane {
    pub line: String,
    pub belt: u64,
    /// From 1: the entry of the belt's `lanes`
    pub lane: u64,
    /// The transport line, 1 or 2
    pub physical: u8,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum FallbackRule {
    DropNoRule,
    LoaderEndNotModelled,
    SplitterPriorityNone,
    SplitterSeveral,
    SplitterFiltered,
    BeltNotModelled,
    PickupFromLine,
    OtherFeed,
    CycleNoEnd,
    GraphRefused,
    RuntimeRefused,
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Fallback {
    pub inserter: u64,
    pub copy: u64,
    pub entity: Option<u64>,
    pub rule: FallbackRule,
    pub reason: String,
    /// Optional cause for presentation. The simulator uses the rule and the drop.
    #[serde(rename = "cause")]
    pub _cause: Option<String>,
}

/// The section as the config states it: the full form, or `fallbacks` alone
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct OutputLines {
    pub lines: Option<Vec<OutputLine>>,
    pub side_loads: Option<Vec<OutputSideLoad>>,
    pub splitters: Option<Vec<OutputSplitter>>,
    pub drops: Option<Vec<OutputDrop>>,
    pub terminal_lanes: Option<Vec<TerminalLane>>,
    pub copies: Option<u64>,
    pub fallbacks: Option<Vec<Fallback>>,
}

/// The section as a run reads it (`decodeOutputLines`)
#[derive(Clone, Debug, PartialEq)]
pub struct OutputLinesGraph {
    pub lines: Vec<OutputLine>,
    pub side_loads: Vec<OutputSideLoad>,
    pub splitters: Vec<OutputSplitter>,
    pub drops: Vec<OutputDrop>,
    pub terminal_lanes: Vec<TerminalLane>,
    pub copies: u64,
    pub fallbacks: Vec<Fallback>,
}

impl OutputLines {
    /// The full form as it is; `{ fallbacks }` alone as one copy with no line, no drop and no end. A section with some
    /// members of the full form and not all is refused by the name of the first one missing.
    pub fn decoded(&self) -> Res<OutputLinesGraph> {
        let full = [
            ("lines", self.lines.is_some()),
            ("side_loads", self.side_loads.is_some()),
            ("splitters", self.splitters.is_some()),
            ("drops", self.drops.is_some()),
            ("terminal_lanes", self.terminal_lanes.is_some()),
            ("copies", self.copies.is_some()),
        ];
        if full.iter().all(|(_, stated)| !stated) {
            let fallbacks = self.fallbacks.clone().ok_or("output_lines: states neither its lines nor its fallbacks")?;
            return Ok(OutputLinesGraph { lines: vec![], side_loads: vec![], splitters: vec![], drops: vec![], terminal_lanes: vec![], copies: 1, fallbacks });
        }
        let missing = full.into_iter().chain([("fallbacks", self.fallbacks.is_some())]).find(|(_, stated)| !stated);
        if let Some((name, _)) = missing {
            return Err(format!("output_lines: states its lines without {name}"));
        }
        let copies = self.copies.expect("stated");
        if copies == 0 {
            return Err("output_lines: copies is 0".into());
        }
        Ok(OutputLinesGraph {
            lines: self.lines.clone().expect("stated"),
            side_loads: self.side_loads.clone().expect("stated"),
            splitters: self.splitters.clone().expect("stated"),
            drops: self.drops.clone().expect("stated"),
            terminal_lanes: self.terminal_lanes.clone().expect("stated"),
            copies,
            fallbacks: self.fallbacks.clone().expect("stated"),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::config_of_value;
    use serde_json::{json, Value};

    const SAMPLE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/config-samples/science/automation/automation-240.json");

    /// The automation science 240 sample without its output belt, with `output_lines` or `output_belt` as given
    fn config_with(output_lines: Value, keep_output_belt: bool) -> Value {
        let mut config: Value = serde_json::from_str(&std::fs::read_to_string(SAMPLE).expect("the sample")).expect("JSON");
        let object = config.as_object_mut().expect("an object");
        // the sample file's format version is the generator's, not a config member
        object.remove("format");
        if !keep_output_belt {
            object.remove("output_belt");
        }
        object.insert("output_lines".into(), output_lines);
        config
    }

    fn graph() -> Value {
        json!({
            "lines": [
                { "id": "10/1", "length": 256, "feeds": "11/1", "entity": 10, "line": 1 },
                { "id": "11/1", "length": 295, "entity": 11, "line": 1 },
                { "id": "20/1", "length": 256, "feeds": "drain/20/1", "entity": 20, "line": 1 },
                { "id": "drain/20/1", "length": 128, "end": "loader" },
            ],
            "side_loads": [{ "sender": "11/1", "receiver": "20/1", "side": "downstream", "onto": "underground-exit" }],
            "splitters": [{ "inputs": { "left": ["a", "b"], "right": ["c", "d"] }, "outputs": { "left": ["e", "f"], "right": ["g", "h"] },
                "input_priority": "none", "output_priority": "left" }],
            "drops": [{ "inserter": 2, "copy": 1, "entity": null, "line": "10/1", "spot": 128 }],
            "terminal_lanes": [{ "line": "drain/20/1", "belt": 2, "lane": 1, "physical": 1 }],
            "copies": 1,
            "fallbacks": [{ "inserter": 2, "copy": 2, "entity": 5, "rule": "splitter-priority-none", "reason": "No priority." }],
        })
    }

    #[test]
    fn decodes_the_full_form_by_value() {
        let config = config_of_value(config_with(graph(), false)).expect("decodes");
        let lines = config.output_lines.expect("kept").decoded().expect("the full form");
        assert_eq!(lines.lines.len(), 4);
        assert_eq!(lines.lines[3], OutputLine { id: "drain/20/1".into(), length: 128, feeds: None, end: Some(LineEnd::Loader), entity: None, line: None });
        assert_eq!(lines.side_loads[0].onto, ReceivingEntity::UndergroundExit);
        assert_eq!(lines.splitters[0].input_priority, SplitterPriority::None);
        assert_eq!(lines.drops[0], OutputDrop { inserter: 2, copy: 1, entity: None, line: "10/1".into(), spot: 128 });
        assert_eq!(lines.terminal_lanes[0], TerminalLane { line: "drain/20/1".into(), belt: 2, lane: 1, physical: 1 });
        assert_eq!(lines.fallbacks[0].rule, FallbackRule::SplitterPriorityNone);
        assert_eq!(lines.copies, 1);
    }

    #[test]
    fn decodes_fallbacks_alone_as_one_copy_with_no_line() {
        let fallbacks = json!({ "fallbacks": [{ "inserter": 2, "copy": 1, "entity": null, "rule": "graph-refused", "reason": "Refused." }] });
        let config = config_of_value(config_with(fallbacks, false)).expect("decodes");
        let lines = config.output_lines.expect("kept").decoded().expect("fallbacks alone");
        assert_eq!((lines.copies, lines.lines.len(), lines.side_loads.len(), lines.splitters.len(), lines.drops.len(), lines.terminal_lanes.len()), (1, 0, 0, 0, 0, 0));
        assert_eq!(lines.fallbacks.len(), 1);
    }

    #[test]
    fn refuses_a_config_with_both_sections() {
        let refused = config_of_value(config_with(graph(), true)).err().expect("refused");
        assert!(refused.starts_with("The config states output_belt and output_lines."), "{refused}");
    }

    #[test]
    fn refuses_a_member_it_does_not_know_and_a_full_form_without_all_its_members() {
        let mut extra = graph();
        extra["lines"][0]["width"] = json!(1);
        assert!(config_of_value(config_with(extra, false)).is_err());
        let mut rule = graph();
        rule["fallbacks"][0]["rule"] = json!("no-such-rule");
        assert!(config_of_value(config_with(rule, false)).is_err());
        let mut partial = graph();
        partial.as_object_mut().expect("an object").remove("terminal_lanes");
        assert_eq!(config_of_value(config_with(partial, false)).err(), Some("output_lines: states its lines without terminal_lanes".to_string()));
        let mut laneless = graph();
        laneless["terminal_lanes"][0].as_object_mut().expect("an object").remove("lane");
        assert!(config_of_value(config_with(laneless, false)).is_err());
        let mixed = json!({ "copies": 1, "fallbacks": [] });
        assert_eq!(config_of_value(config_with(mixed, false)).err(), Some("output_lines: states its lines without lines".to_string()));
    }
}
