# Pickup capture and configuration boundary

[Belt pickup documentation](README.md)

A manually configured belt pickup defaults to straight-belt geometry. An imported pickup is a different claim:
its capture must explicitly identify a model the current engine supports. A default or a newer version number
cannot supply facts that the old capture omitted.

## Physical layout

`source.pickup_layout` identifies the approach, separately from moving/backed-up supply:

| Layout | Length at pickup | Meaning |
| --- | --- | --- |
| `side-straight` | 1 tile | Side pickup from an ordinary straight belt; the manual default |
| `side-entrance` | 0.5 tile | Beside an underground entrance |
| `side-exit` | 0.5 tile | Beside an underground exit |
| `front-entrance` | 0.5 tile | Downstream, facing back into an entrance |
| `front-exit` | 0.5 tile | Downstream, facing back into an exit |
| `front-straight-end` | 1 tile | Downstream of a straight belt that stops, facing back into it |
| `over-hood-exit` | 0.5 tile | Upstream, reaching across an exit's hood |
| `bend-right-upstream` | Line 1: 295/256 tile, line 2: 106/256 tile | Opposite the outflow of a right bend |
| `bend-right-open-side`, `bend-right-terminal` | Line 1: 295/256 tile, line 2: 106/256 tile | On the open side or at the dead end of a right bend |
| `bend-left-upstream`, `bend-left-open-side`, `bend-left-terminal` | Line 1: 106/256 tile, line 2: 295/256 tile | Opposite the outflow, on the open side, or at the dead end of a left bend |

Layout supplies `pickup_length` when length is omitted; an explicit conflicting length is rejected. Manual
half-tile configs without a layout must choose one. The UI offers these choices for each belt-fed inserter.
An old underground capture becomes unclassified and requires a new paste of the blueprint; selecting a default cannot
supply the missing physical fact. Sidecar recognizes the centered upstream exit approach when the inserter faces with belt travel, using
mirroring for lane preference. Other unsupported inline approaches stay unclassified.
The [glossary](glossary.md) illustrates each approach. This field records geometry; the calibrated
[arm-reach model](../simulator.md#picking-up-from-moving-belts-and-underground-endpoints) also uses it to place
each stack relative to the inserter.

For bends, `pickup_length: 1` marks the pickup tile. The model uses the curved line lengths above.
Bend pickups require a turbo belt with stacks of four. Every electric inserter can take from a bend, with the hand that all
the research gives it. The long-handed inserter stands two tiles from the bend.
The recorded facings cover upstream, open-side and terminal pickups on both turns.
Both mirror settings are supported for those facings.
The generator refuses other bend pickups, with one exception.
The unmirrored legendary stack inserter opposite the outflow of a right bend also takes two items, or takes with any
hand, from any belt stacks and with any lane ends. The belt must be a turbo belt.
Its recordings hold one item and two items. The other cases have no recording, and the generator warns there about the
hand and the belt stacks.
The import reads this pickup wherever the belt goes on, and also where it cannot tell which item is on which lane. One belt feeding the bend is through supply.
An additional input from another direction can side-load the pickup.

The blueprint import reads a pickup in front of the last tile of a straight belt as `front-straight-end`. The pickup
tile must be the last tile of the belt. An unmirrored inserter prefers lane 1, a mirrored one lane 2. When the belt goes on, the import refuses the pickup
as `inline`. When another belt side-loads onto the last tile, it refuses the pickup as `side-loaded`.
Every electric inserter can take there, from a turbo belt with stacks of four and with the hand that all the research gives it.
The import refuses other belts, stacks and hands with the reason that the engine gives. One slower tile in the belt is enough for that.

A blueprint does not show if the belt stays full. The import assumes `front_end_supply: "kept_fed"` and adds the note
`default:front-end-supply`. It assumes nothing when the build itself fills the belt, for example with the inserter of a machine or
of a buffer chest, or with a drill. The engine then asks for the supply. An infinity chest that stocks an item does not count as the build.

## Belt stack size

Sidecar exports each lane's `stack_size` as the larger of 1 + the force's belt stack size bonus and the largest
stack it sees on the lane. The generator warns about a legendary stack inserter's pickup from a
`stack_size` that has no recording ([Not tested](experiments.md#belt-stack-sizes-and-hand-sizes)). With
the belt stacking research done, the bonus alone makes a lane 4, so a belt that carries unstacked items exports as
four-item stacks and the warning cannot see it. A lane exports below 4 only while that research is not done.

## Persistent per-pickup status

The blueprint import writes `source.pickup_capture` for each belt-fed inserter. It stays with that source through
file export, saved-build reload, sharing, and recording parsing.

A drop has a mark of its own: the import writes `sink.drop_capture` (`status: "side-loaded"`, `tiles`) on an
inserter whose drop onto a belt side-loads onto a belt that is fed from behind. It is a note for the
result: the drop stays a drop onto that belt.

- `supported`: a positive model declaration, `model: "belt"`, native `entity_type`, and the matching layout,
  reach and preferred lane. Version 2 identifies the ordinary straight and underground layouts, and the pickup in front of the last tile
  of a straight belt.
  Version 4 identifies the bends.
  The `pickup_lane_lines` field lists the physical lines in configured lane order.
  `mirrored: true` marks a mirrored inserter opposite the outflow of a right bend.
  An older build can have a `bend-right-upstream` pickup with version 3 and without `pickup_lane_lines`. The generator
  adds the lines `[1, 2]` and version 4 when it loads the build.
  Version 1 straight-belt captures remain valid. Version 1 underground captures require recapture.
  Saved unsupported bend captures remain unsupported until the build is captured again.
- `unsupported`: the import found a geometry or supply outside the engine's calibrated models. Its reason and
  the native entity type and name remain attached. This includes the out-of-scope
  pickups. Reasons include `bend` for an unsupported bend, `splitter` for a splitter and `side-loaded`
  for a belt tile that another belt side-loads onto, as one stream or two merging.
  See the [experiment history](experiments.md#side-loaded-pickups-and-merges).
- `unclassified`: a legacy export did not record a positive model declaration. Existing geometry fields are
  retained for inspection, but do not make the capture supported.

Parsing may fill a straight-belt `pickup_length` default for structural compatibility. The persistent capture
status still blocks simulation/generation: that default does not establish support for the physical source.
The same check applies to direct engine inputs, not only the UI. Unverified builds can be imported, saved and
reviewed. Their picker and coverage summary show the unverified state, including with backed-up supply; changing
a dropdown default cannot clear it. Reconfigure the physical input to a supported layout and capture it again,
or recapture when that geometry has an implemented model. Out-of-scope captures (`splitter`, `side-loaded`) show as
not supported instead: only rebuilding the input as a supported layout and capturing it again clears them.

A deliberate geometry edit on an already supported pickup becomes a manual configuration and clears its
capture declaration; it does not fabricate another native capture. Manual configurations and old files with
no surviving import provenance retain the existing explicit/default geometry rules. Manual assumptions do not
establish support for an unsupported source.

## Inserter kind, quality and filter mode

Sidecar 0.11.0 exports each inserter's `prototype` and `quality`, plus `filter_mode` when a blacklist is switched on.
On supported belt pickups, a static blacklist skips the listed items.
A configuration without `prototype` treats the inserter as a legendary stack inserter.

## Adding support later

A new mechanic needs an explicit model name and its required inputs, a capture implementation, and corresponding
engine validation. Unknown model names or format versions are rejected rather than stripped and interpreted
as an existing ordinary-belt model. Add or increment the model format when interpretation or required inputs change.

Regression coverage includes manual defaults; positive declarations; geometry mismatches; unknown future model
names/versions; direct simulation refusal; save/reload and form round trips; and editor presentation. Native timing
behavior is unchanged.
