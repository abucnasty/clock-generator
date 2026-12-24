# Electronic circuits

| Build | Credit | Source | Issues | Recorded in the game |
|---|---|---|---|---|
| `electronic-circuit-2-belt-chest` | abucnasty (the ask of #650) | the generator's test build of the belt-to-chest route, and the scaffold drawn for it: one assembling machine 3 (speed 1.25) makes electronic circuits. A turbo belt with no exit, both lanes iron plates in stacks of 4, passes an inserter that drops into a steel chest of 4 slots (400 plates); a second inserter takes the plates from the chest into the machine. All four inserters are legendary stack inserters: hand 16, and a hand of 6 for the copper cable. The copper cable comes from an infinity chest, and the circuits leave into an infinity chest that removes what it gets. 2 a second from one copy. The scaffold has two legendary stack inserters from two infinity chests that fill the belt, one on each side | #650 | Scaffold: yes (2026-11-24); in `test:game` (`missing-recordings-clock`, from the backpressure start, Factorio 2.1.24, run twice with the same result). The selected clock, Coordinated Sources (480 ticks, 82.5 wake-ups a minute, all four inserters windowed), makes 112 of 112 circuits over the baseline's 7 whole clock cycles and its share (16) in every whole clock cycle, then recovers from an iron plate cut, the output block and a copper cable cut (recovered at tick 17,971, 22,291 and 23,291). With the iron plates cut off the belt, the output fell 2,923 ticks after the cut began, when the chest's 96 plates were used. The chest was empty when the lock opened and, while nothing was cut or blocked, rose 16 plates every 4 clock cycles, to 176 when the run stopped, so the slot limit of 4 (400 plates) never bound in the run. |
| `electronic-circuit-long-handed` | abucnasty (sample and setpoint) | One normal assembling machine 3 makes 2 circuits/s. Two legendary long-handed inserters (hand 4, two-tile reach) take from the same straight turbo belt with stacks of four. Both input lanes have dead ends. The filtered plate inserter takes from the near lane and the filtered cable inserter takes from the far lane. A third long-handed inserter drops single circuits from the side onto the right lane of a through turbo belt on the other side of the assembler. | #501 | Factorio 2.1.24, staged start on Takt Batches (240 ticks). The assembler state and all three arms repeated from cycle 3 through cycle 46. Each of those cycles put 8 circuits onto the right lane (2/s), with output stock holding and the drop clear. |

## Belt-to-chest build

2 a second is a sensible rate for one copy: one assembling machine 3 at speed 1.25 makes at most 2.5 a second, and 2 a second is the rate the generator was checked at on this build.

The belt inserter takes from the left lane of the belt (`near_lane` 1) beside a straight belt, and puts the plates into the chest. The chest has a slot limit of 4 (400 plates), the scaffold's chest bar. A chest of the full 48 slots is not compared with the game.

## Long-handed build

Two legendary stack inserters feed the input belt from filtered infinity chests. An input-mode turbo loader drains the output belt into an infinity chest that removes all items. The feeders and drain are outside the clocked build.

![Long-handed inserter scaffold for electronic circuits](screenshots/electronic-circuit-long-handed.jpg)
