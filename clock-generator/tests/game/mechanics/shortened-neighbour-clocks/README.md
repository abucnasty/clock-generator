# Clocks chosen after their enable windows are shortened

The generator now compares
[more clocks after it shortens enable windows](../../../../docs/clock-candidates.md#after-the-enable-windows-are-shortened). Seven recorded
builds select another clock since then. Each test here runs one of these clocks in the game. There are no recordings of them yet.

| Test | Build | Copies in the game |
| --- | --- | --- |
| `processing-unit` | processing units with a circuit export, one run for the build as it is and with backed-up belts | the whole build |
| `military-science` | military science with grenades, with losses | all 5 |
| `military-science-scaffold` | the same build without losses, each copy and each row of output inserters | all 5 |
| `logistic-science` | logistic science with direct insertion | 1 of 6 |
| `rocket-fuel` | rocket fuel with hands of 15 jelly, with three losses | the whole build |
| `rocket-fuel-nutrients` | the same build, with the nutrients cut alone | the whole build |
| `ore-voider` | the ore voider with six beacons | the whole build |
| `lithium-plate` | lithium plates through a rocket silo | the whole build |

The probes, the losses and the limits are those of the same builds in [the game tests of whole builds](../../builds/README.md).

```bash
SHORTENED_CLOCKS_CAPTURE_DIR=.scratch/shortened-clocks npm run test:game -- tests/game/mechanics/shortened-neighbour-clocks/ore-voider.game.test.ts
```

A test keeps its run in one file and stops before the game when the record selects another clock. No run is repeated in the same folder.
