# Iron gear wheels

| Build | Credit | Source | Issues | Recorded in the game |
|---|---|---|---|---|
| `iron-gear-wheel-bulk` | abucnasty (sample and setpoint) | One normal assembling machine 3 makes 2 gears/s. A legendary bulk inserter (hand 12) takes iron plates from a straight turbo belt with stacks of four. Both input lanes have dead ends. A second bulk inserter drops single gears from the side onto the right lane of a through turbo belt. | #501 | Factorio 2.1.24, staged start on Takt Batches (360 ticks). The right lane took 12 gears a period in periods 2–31 (2/s), with output stock holding and the drop clear. The output arm alternated its swing direction. Its position repeated every two periods. |
| `iron-gear-wheel-and-iron-stick-direct` | none: written by hand | Two products on one output belt, stated as `setpoints`: 2 gears and 4 iron sticks a second. One infinity chest of iron plates feeds an assembling machine 3 of gears and one of iron sticks. Their output inserters drop onto the two lanes of one turbo belt, gears on lane 1 and sticks on lane 2. | none | No scaffold, no recording. Not a blast job yet: its generation test (`two-setpoints.generation.test.ts`) checks the rate of each product |

Two legendary stack inserters feed the input belt from filtered infinity chests. An input-mode turbo loader drains the output belt into an infinity chest that removes all items. The feeders and drain are outside the clocked build.

![Bulk inserter scaffold for iron gear wheels](screenshots/iron-gear-wheel-bulk.jpg)
