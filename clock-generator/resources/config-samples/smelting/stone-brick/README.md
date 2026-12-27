# Stone bricks

| Build | Credit | Source | Issues | Recorded in the game |
|---|---|---|---|---|
| `stone-brick-120-drill-direct-insert` | abucnasty (Sidecar export and blueprint) | abucnasty's build, given 2026-11-04, and its own export as the config: one electric furnace (legendary, two legendary productivity modules, 8 legendary beacons: 91.875, productivity 50) fed by one electric mining drill dropping into it (no modules, 6 beacons: speed bonus 15.3075; mining productivity 80010 in abucnasty's game, 79990 in the harness's), one stack inserter onto one lane of a moving belt that drains into a void chest. 40 a second a copy, 120 over three; one furnace makes up to 43.07. The export has no output filter and an empty second lane | none recorded | Scaffold: yes (2026-11-04). In the game (turbo belts, cache off): the recommended clock, batched swings with 6 output swings in a row, 144 ticks, moves 96 bricks in every one of 24 periods checked (40 a second, 100%), no difference between the game and the simulator, no wakeups |
| `stone-brick-half-drill-belt` | none recorded | Hand-written config and scaffold for one copy | none recorded | In two Factorio 2.1.24 runs, the selected Coordinated Sources clock made 24 net bricks in each period of 2,880 ticks. The two losses each recovered in 3,505 ticks. The output block left the furnace with five fewer bricks in stock ([game results](../../../../tests/game/builds/README.md#the-drill-to-belt-stone-brick-sample-from-the-backpressure-start)). |

The hand-written `stone-brick-half-drill-belt` sample makes 0.5 stone bricks per second. Its scaffold uses a normal,
unmirrored big mining drill on a dry stone patch that lasts for the whole run. The drill faces north and places stone on
the right lane of tile 2 of a six-tile eastbound turbo belt. The belt runs straight to a dead end, with no turns,
splitters or loaders. The pickup stands south of tile 6 and takes from the lane it can reach. The drill supplies all
stone on the belt. The left lane starts and stays empty.
