# The clock of the productivity module chain after its second tightening

The productivity module chain with the clock the generator selects after its second tightening, in two games. Each ran
once in Factorio 2.1.24, on one copy of the six. [recordings.test.ts](recordings.test.ts) reads both recordings without the game.

- [long-run.game.test.ts](long-run.game.test.ts): 410 window cycles from the staged start, every tick of the clock, the hands, the chests
  and the machines. It is the case `checked steps clock` of the [long run](../../builds/README.md).
- [losses.game.test.ts](losses.game.test.ts): steady state, then the coal cut, the output blocked and the iron foundries stopped, each until
  the build has recovered. It is the case `productivity-module-80-chest-chain` of the missing recordings.

What the two runs show:

- **Long run:** the build fills in the first 720 ticks. After that it puts out 16 modules in every 72 ticks, 6,400 of 6,400.
- **Losses:** the build is steady at tick 7,436, recovers from each of the three losses, from the last at tick 27,073. In the last minute before the
  first loss and in the last minute after the last one, no 72 ticks are short of their 16 modules.

What they do not show: another start, other losses, or more than one copy.

```bash
CHEST_CHAIN_CAPTURE_DIR=.scratch/chest-chain-clock npm run test:game -- tests/game/mechanics/chest-chain-clock/long-run.game.test.ts
CHEST_CHAIN_CAPTURE_DIR=.scratch/chest-chain-clock npm run test:game -- tests/game/mechanics/chest-chain-clock/losses.game.test.ts
```

Each keeps its recording in one file, `long-run.json.zst` or `losses.json.zst`, and fails without the folder or without the game. Neither
is repeated in the same folder. Both stop before the game when the generator makes another clock than the one named in
[productivity-module-80-chest-chain-long-run.ts](../../builds/productivity-module-80-chest-chain-long-run.ts).
