# Copper cable

| Build | Credit | Source | Issues | Recorded in the game |
|---|---|---|---|---|
| `copper-cable-fast` | abucnasty (sample and setpoint) | One normal assembling machine 3 makes 4 cables/s. A legendary fast inserter (hand 4) takes copper plates from a straight turbo belt with stacks of four. Both input lanes have dead ends. A second fast inserter drops single cables from the side onto the right lane of a through turbo belt. | #501 | Factorio 2.1.24, staged start on Takt Batches (240 ticks). The assembler state and both arms repeated from period 3 through period 46. Each of those periods put 16 cables onto the right lane (4/s), with output stock holding and the drop clear. |

Two legendary stack inserters feed the input belt from filtered infinity chests. An input-mode turbo loader drains the output belt into an infinity chest that removes all items. The feeders and drain are outside the clocked build.

![Fast inserter scaffold for copper cable](screenshots/copper-cable-fast.jpg)
