# Rocket silo during a launch

`rocket-silo.game.test.ts` records what the cargo of a normal rocket silo, the inserters at it and a mining drill do from
the order to launch until the next rocket is ready. One silo stands for each of the 19 cells of [cases.ts](cases.ts), all in
one game run. The probe ([probe.lua](probe.lua)) makes the first rocket and the next 50 rocket parts, puts the cargo and
the hands in, lets the cells stand and orders the launch by script. Most cells get a second order 1,800 ticks after the
first. The recording is in `recordings/`, and [recordings.test.ts](recordings.test.ts) checks it offline.

Recorded in Factorio 2.1.24 (build 87808) with legendary stack inserters, a hand of 16.

A row is read before the game updates the tick's entities. Row `t` is the state before the update of tick `t`, counted
from the order, and what that update does is first seen in row `t + 1`. A series is kept as its changes.

## What the game does

| Ticks after the order | Launch | Cargo |
| --- | --- | --- |
| 0 | the order | the old cargo goes into the rocket's cargo pod at once, and the silo's cargo is empty |
| 0 to 932 | engine at 121, arms at 451, flight at 555 | hands and drills that hold items drop them into the next rocket's cargo, and inserters take no new hand for it |
| 933 | the next rocket is made of the finished parts, and crafting goes on | inserters take new hands again |
| 1,617 | the next rocket is ready | |

- **Hands that hold items are never kept waiting by the launch.** Nine waiting hands drop 144 plates in the order's tick, and
  hands that arrive after 64, 304 and 704 ticks drop as well. A hand that was half filled from a belt at the order stays
  half filled.
- **An inserter that waits with an empty hand needs something to wake it from 933 on.** At a silo that crafts, the craft that
  starts at 933 does. At a silo without ingredients nothing does before the next rocket is ready at 1,617, unless the plates
  on its belt move. An inserter freed by script at 940 or 1,300 takes a hand at once. One freed at 800 takes none.
- **`LuaEntity.can_insert` answers for new hands:** no from the order on, yes from 933. Full hands drop although it says no.
- **A drill** drops ore through the whole launch: 397 ore after 933 ticks at 0.425 ore a tick, then up to the weight limit.
- **An inserter takes cargo out** in any tick there is some, also in the middle of the launch. The old cargo is out of its reach
  from the order on.
- **Ingredients** go into their slots during the whole launch while there is room. At full slots a hand waits for the crafts.

## Against the simulator

The simulator takes a rocket silo as a chest that is always open and launches nothing.
[simulation.test.ts](simulation.test.ts) runs the cells it can run and holds the first row that differs.

- **Nine cells are equal in every row up to the order.** With the cargo taken out by hand at the order they stay equal until an
  inserter takes a new hand: the simulator does so at once, the game from 933. From there one loader loads as in the
  simulator, tick by tick.
- **`take-out` differs before the launch too.** A loader waits at a full cargo and a taker makes room: the simulator's loader drops
  in the same tick, the game's a tick later.
- **Not compared:** the cells with both lanes of a belt filled, with ingredients or with a drill, which the simulator refuses for
  a silo, and `take-only`, whose taker gets nothing in the simulator as no inserter loads that silo.

## Not recorded

A launch ordered by a space platform's request, a launch before the next 50 parts are made, better silos, and a
circuit that enables an inserter during the launch. In `freed-chest` and `freed-belt` the inserter freed at 1,700 takes no hand
as the cargo is full by then.

```bash
ROCKET_SILO_CAPTURE_DIR=.scratch/rocket-silo-run \
  npm run test:game -- tests/game/mechanics/rocket-silo/rocket-silo.game.test.ts -t 'launch'
```

`audit` in place of `launch` stops 20 ticks after the first order and only checks that every cell stands as it should.
