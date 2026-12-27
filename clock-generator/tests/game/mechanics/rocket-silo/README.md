# Rocket silo during a launch

`rocket-silo.game.test.ts` records what the cargo of a normal rocket silo, the inserters at it and a mining drill do from
the order to launch until the next rocket is ready. One silo stands for each of the 19 cells of [cases.ts](cases.ts), all in
one game run. The probe ([probe.lua](probe.lua)) makes the first rocket and the next 50 rocket parts, puts the cargo and
the hands in, lets the cells stand and orders the launch by script. Most cells get a second order 1,800 ticks after the
first. The recording is in `recordings/`, and [recordings.test.ts](recordings.test.ts) checks it offline.

Two more runs of the same probe record launches ordered before the next 50 parts are made (`late-parts`, 17 silos) and silos
of every quality (`better-silos`, 20 silos). [late-and-better.test.ts](late-and-better.test.ts) checks them.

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

## Better silos

With the next 50 parts made. Inserters take new hands for the cargo from the tick in which the next rocket is made.

| Silo | Arms open | Flight | Next rocket made | Arms close | Next rocket ready |
| --- | --- | --- | --- | --- | --- |
| Normal | 451 | 555 | 933 | 1,510 | 1,617 |
| Uncommon | 349 | 436 | 831 | 1,337 | 1,426 |
| Rare | 295 | 369 | 777 | 1,227 | 1,304 |
| Epic | 262 | 327 | 744 | 1,150 | 1,217 |
| Legendary | 223 | 275 | 705 | 1,043 | 1,097 |

The engine starts at 121 in every silo. The engine, the arms and the rise of the next rocket get faster with quality, as the
game's data says. From the tick the arms start to open to the next rocket it is 482 ticks in all five.

## Late parts

When the old rocket is gone (933) and the parts are not all made, the silo's lights blink for 181 ticks. Then the doors close,
which takes 256 ticks.

| Last part made | Doors | Next rocket ready | New hands from |
| --- | --- | --- | --- |
| before the old rocket is gone | stay open | at 1,617 | 933 |
| while the lights blink, seen up to 1,111 | stay open | 684 ticks after it is made | the tick it is made |
| later, seen from 1,119 on | close | 890 ticks after the last part, 2,260 at the earliest | 1,370, when the doors are closed |

- **At crafting speed 1 without productivity the doors stay open from 44 parts on,** and close with 43. At a legendary silo they
  stay open from 38 parts on, and close with 37. More speed or productivity moves that number.
- **A rocket whose last part comes while the lights blink is not made at once.** It came at 982, 1,034, 1,085 or 1,114: up to
  44 ticks after the last part at a normal silo.
- **With 0, 25 and 43 parts made at the order** the next rocket is ready at 9,890, 5,390 and 2,260.
- **Inserters load a silo without a rocket** once its doors are closed, and go on while the doors open and the next rocket rises.
- **A legendary silo** with 0 parts made is ready at 4,310. Its doors are closed at 1,142.

## Ingredients at a finished silo

A silo with a ready rocket and the next 50 parts made refuses new hands of ingredients, even with empty slots. A launch lifts
that when the 50 parts become the next rocket, at 933. An inserter that a script holds and frees again in every tick starts
then. One that waits stays in sleep until the next rocket is ready, at 1,617. All three slots were empty here, so no craft
could start in between.

## Against the simulator

The simulator takes a rocket silo as a chest that is always open and launches nothing.
[simulation.test.ts](simulation.test.ts) runs the cells it can run and holds the first row that differs.

- **Nine cells are equal in every row up to the order.** With the cargo taken out by hand at the order they stay equal until an
  inserter takes a new hand: the simulator does so at once, the game from 933. From there one loader loads as in the
  simulator, tick by tick.
- **`take-out` is equal in every row up to the order.** A loader waits at a full cargo and a taker makes room: the loader drops a
  tick later.
- **`drill-waiting` and `drill-dropping`** run too. With the cargo taken out by hand at the order, `drill-waiting` is equal in every
  row until the second order; `drill-dropping` is equal from two ticks after the
  drill's start until the script changes the cargo.
- **Not compared:** the cells with both lanes of a belt filled, or with ingredients, which the simulator refuses for
  a silo, and `take-only`, whose taker gets nothing in the simulator as no inserter loads that silo.

## Not recorded

A launch ordered by a space platform's request, a circuit that enables an inserter during the launch, and late parts at
uncommon, rare and epic silos. The simulator is not compared with the runs `late-parts` and `better-silos`. In `freed-chest`
and `freed-belt` the inserter freed at 1,700 takes no hand as the cargo is full by then.

```bash
ROCKET_SILO_CAPTURE_DIR=.scratch/rocket-silo-run \
  npm run test:game -- tests/game/mechanics/rocket-silo/rocket-silo.game.test.ts -t 'launch'
```

`late-parts` and `better-silos` are the names of the other two runs. `audit` in place of `launch` stops 20 ticks after the
first order and only checks that every silo stands as it should.
