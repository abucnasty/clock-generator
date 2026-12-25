# Rocket silos and platform requests

`rocket-silo-requests.game.test.ts` records rocket silos that a space platform's request launches, and silos set to
"Automatic requests from space platforms". The probe ([probe.lua](probe.lua)) creates the platforms over Nauvis and their
requests by script, makes the first rocket and the next 50 rocket parts, and reads every silo of [cases.ts](cases.ts) every
tick. Two game runs are kept in `recordings/`, and [recordings.test.ts](recordings.test.ts) checks them offline: `requests`,
and `delivery` with silos that logistic robots fill.

Recorded in Factorio 2.1.24 (build 87808) with normal silos and legendary stack inserters, a hand of 16.

A row is read before the game updates the tick's entities, so what the update of tick `t` does is first seen in row `t + 1`.

## A launch by request

- **The steps are those of a launch by script** ([Rocket silo during a launch](../rocket-silo/README.md)), from the engine
  after 121 ticks to the next ready rocket after 1,617. Inserters take no new hand for the cargo before 933.
- **The launch starts within 4 ticks** of the last item, of the request, or of the next rocket being ready with its cargo
  already full. A full silo started 1 tick after the request when one platform asked, 2 ticks after it beside 9 or 29 platforms
  that asked in vain for one other item, and 2 to 4 ticks after it when platforms asked for several items. What sets the wait
  within that range is not known.
- **A request that stands for one tick can be missed.** It was served when no other platform asked, and missed twice when others
  did. One of 10 ticks beside 29 others was served.
- **Ten full silos start in the same tick** for a request of ten rockets. For a request of one rocket, one of four starts.
- **Without a request nothing starts.** Inserters go on loading, and the full rocket starts when the request returns. Half a
  rocket does not start for a request of a full one.
- **A full hand that waits at the full cargo sleeps through a launch by request.** It drops 934 ticks after the start, when the
  silo crafts again. It is not refused: freed again by script 200 ticks into the launch, it drops at once. After an order by
  script, a waiting hand drops in the next tick.

## Automatic requests from space platforms

- **The cargo takes nothing from inserters or a mining drill,** also when they are stopped and freed again. In the tick after the
  switch is turned off, the same inserters and the same drill load the same silo.
- **Except for the item the silo itself is asking robots for.** While it does, a hand that already holds that item drops it, and
  a drill that mines it fills the rocket. Another item stays out, and an empty inserter takes none. This lasts as long as the
  silo wants the item, whether robots are on their way or not.
- **Without robots the silo asks for nothing,** even if a platform wants the item.
- **Turning the switch on moves the cargo into the silo's trash slots.** When the platform's request stops, a partly
  filled rocket is emptied the same way.
- **Ingredients still go into their slots.**

## Not recorded

A request set by a circuit, several items in one rocket, a custom minimum payload, several platforms asking for one item,
silos of better quality, and a launch by request before the next 50 parts are made. Launches by script with late parts and with
better silos are in [Rocket silo during a launch](../rocket-silo/README.md).

```bash
ROCKET_SILO_REQUESTS_CAPTURE_DIR=.scratch/rocket-silo-requests \
  npm run test:game -- tests/game/mechanics/rocket-silo-requests/rocket-silo-requests.game.test.ts -t 'requests: delivery$'
```

`requests: requests$` runs the other one. `audit-` before either name checks only that every silo stands as it should.
