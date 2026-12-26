---
$schema: urn:oasis:names:tc:dita:xsd:reference.xsd
id: clock-blueprint-parts
---

# Parts of a clock blueprint

A clock blueprint has only combinators. It has no inserters and no machines. The combinators have wires between them.
Do not change these wires.

## Parts

| Part | Signal | Function | Wires |
|---|---|---|---|
| Clock: a decider combinator | **Clock**, or **Signal T** in some clocks | Counts from 1 to the wraparound value, one count each tick. Then it starts again at 1. It counts only while **Lock** is 0. | Green, from its output to its input. |
| **Clock lock**: a constant combinator, below the clock | **Lock** = 1 | Stops the clock when it is on. It is off in the blueprint. | Red, to the clock and to each filter. |
| Filter: a decider combinator | All signals | Sends the signals of the clock to the enable window combinators while the lock is off. | Green, from the clock network to the enable window combinators. |
| Enable window combinator: a decider combinator | The items of its inserters, each = 1 | Sends its items while the clock is in the enable windows of its inserters. Its description gives the inserters or mining drills. | Green, from the filter. Its output goes to the inserters. |
| Modulo combinators: arithmetic combinators, in some clocks only | **Signal A**, **Signal B** and the letters after B, or **Clock** | Make a shorter count from the clock, for inserters that have a shorter window cycle. | Green, on the clock network. |
| Subtick combinators: two arithmetic combinators, in a subtick clock only | **Clock** | Multiply the count, then give the position in parts of a tick. | Green, from the clock to the filter. |
| Fuel clock: a decider combinator and a filter, in some clocks only | **Clock** | Counts for the inserters that put fuel into machines, and for inserters that repeat in a time of their own. | Green. Red from the lock. |

There is one enable window combinator for each inserter, mining drill or group of inserters with the same enable
windows.

The filters and the modulo, subtick and fuel clock combinators have a text at the start of their description. It is:
"Part of the clock: do not wire or change."

The blueprint label is the name of the product, then "clock". The blueprint string of some clocks is a book. A book
contains two blueprints of the same clock. The label of its first blueprint contains "(modulo clock)". Use the first
blueprint. A single blueprint can also have modulo combinators.

## Stop a clock

To stop the clock, set the **Clock lock** to on. While the lock is on, the clock does not enable an inserter or a
mining drill.

To start the clock again, set the **Clock lock** to off. The clock starts again at 1. The first window cycle after this
can be one tick longer or shorter.

After a stop, a build for agricultural science can run out of pentapod eggs and make no more packs. Stop the clock, put
18 eggs into each egg biochamber, and start the clock again. To prevent this, set the two inserters between the egg
biochambers to **Always on** before you make the clock.

## Related information

- [Paste a blueprint of your build](paste-a-blueprint.md)
