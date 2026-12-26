# The clock of the productivity module chain after its second tightening

The productivity module chain with the clock the generator selects after its second tightening, one copy, in two games. Neither is
recorded yet.

- [long-run.game.test.ts](long-run.game.test.ts): 410 window cycles from the staged start, every tick of the clock, the hands, the chests
  and the machines. It is the case `checked steps clock` of the [long run](../../builds/README.md).
- [losses.game.test.ts](losses.game.test.ts): steady state, then the coal cut, the output blocked and the iron foundries stopped, each until
  the build has recovered. It is the case `productivity-module-80-chest-chain` of the missing recordings.

```bash
CHEST_CHAIN_CAPTURE_DIR=.scratch/chest-chain-clock npm run test:game -- tests/game/mechanics/chest-chain-clock/long-run.game.test.ts
CHEST_CHAIN_CAPTURE_DIR=.scratch/chest-chain-clock npm run test:game -- tests/game/mechanics/chest-chain-clock/losses.game.test.ts
```

Each keeps its recording in one file, `long-run.json.zst` or `losses.json.zst`, and fails without the folder or without the game. Neither
is repeated in the same folder. Both stop before the game when the generator makes another clock than the one named in
[productivity-module-80-chest-chain-long-run.ts](../../builds/productivity-module-80-chest-chain-long-run.ts).
