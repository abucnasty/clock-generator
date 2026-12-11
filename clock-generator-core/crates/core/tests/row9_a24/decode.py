"""Decode the sealed W and F packets for the offline A24 engine test."""
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import sys

sys.dont_write_bytecode = True
PACKETS = {
    "W": ("2026-11-drill-one-tick-window-recording", 2400,
          {"M1": 70, "C1": 150, "M2": 70, "M3": 70, "M4": 170, "M5": 70}),
    "F": ("2026-11-drill-stop-force-bonus-recording", 1200,
          {"PR": 114, "BR": 114, "NR": 70, "PL": 214}),
}


def verify(data, expected, description, log):
    digest = hashlib.sha256(data).hexdigest()
    assert digest == expected, (description, digest, expected)
    log.append(f"{digest}  {description}")


def decode(root, packet, count, stops, output, log):
    packet_manifest = root / "scratch/packet-sha256.txt"
    packet_digest = {
        "W": "94832df5d77a4cc94778d6ff46d935eb4ed29a562211e606d3dc52206490bd64",
        "F": "cebdbace8de42cc1045b1966d65b787b9a7f850589b9d14348240a0ee579e36d",
    }
    verify(packet_manifest.read_bytes(), packet_digest[packet], str(packet_manifest), log)
    sealed = dict(line.split()[::-1] for line in packet_manifest.read_text().splitlines() if line)
    for key in ("scratch/layout.json", "scripts/probe.lua", "scripts/analyze.py"):
        original = next(path for path in sealed if path.endswith(f"/{root.name}/{key}"))
        verify((root / key).read_bytes(), sealed[original], str(root / key), log)
    result = root / "result"
    hashes = {line.split(maxsplit=1)[1]: line.split()[0] for line in
              (result / "evidence-sha256.txt").read_text().splitlines() if not line.startswith("-")}
    for filename in ("checks.json", "window-table.tsv"):
        verify((result / filename).read_bytes(), hashes[filename], str(result / filename), log)

    spec = importlib.util.spec_from_file_location(f"analyze_{packet}", root / "scripts/analyze.py")
    native = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(native)
    layout = json.loads((root / "scratch/layout.json").read_text())
    archived_checks = json.loads((result / "checks.json").read_text())
    for capture, row_count in (("smoke", 256), ("full", count)):
        filename = f"{capture}-observer.json.zst"
        verify((result / filename).read_bytes(), hashes[filename], str(result / filename), log)
        raw = subprocess.check_output(["zstd", "-dc", result / filename])
        verify(raw, hashes[f"{capture}/observer.jsonl (uncompressed)"], f"{packet}/{capture} decoded bytes", log)
        path = output / f"{packet}-{capture}-observer.jsonl"
        path.write_bytes(raw)
        try:
            obs = native.load_observer(str(path), layout)
        finally:
            path.unlink()
        header = obs["header"]
        rows = obs["rows"]
        assert header["version"] == "2.1.24"
        assert [entry["name"] for entry in header["cells"]] == list(stops)
        assert [entry["name"] for entry in layout["cells"]] == list(stops)
        assert [row["t"] for row in rows] == list(range(row_count))
        assert [row["g"] for row in rows] == list(range(rows[0]["g"], rows[0]["g"] + row_count))
        assert all(len(row["c"]) == len(stops) for row in rows)
        recording = json.loads((root / f"native-{capture}/recording.json").read_text())
        checked = native.analyze(obs, layout, row_count, recording)
        for key in ("integrity", "setup", "conservation", "controls", "window_summary",
                    "convention", "replay"):
            assert checked[key] == archived_checks[capture][key], (packet, capture, key)
        assert checked["evidence_verdict"] == "PASS" and obs["offset"] == 0
        assert all(check.get("stats_agree", True) for check in checked["conservation"]["cells"].values())
        log.append(f"{packet}/{capture} PASS {row_count} contiguous rows, cell IDs, setup, "
                   "stops, conservation, effective gates and archived rule replay")
        if capture == "full":
            assert native.window_tsv(checked) == (result / "window-table.tsv").read_text()
            log.append(f"{packet}/full window-table.tsv reproduced byte for byte")
        for name, stop in stops.items():
            cell = native.Cell(obs, name, layout)
            assert cell.stop == stop and checked["replay"][name]["start_row"] == 4
            assert checked["replay"][name]["misses"] == 0
            assert all(cell.d(3, bar) == 0 for bar in ("p", "b"))
            assert cell.s(3, "count") == cell.hold[3] == 0
            if cell.spec["sink"] == "landfill":
                assert cell.s(3, "product") == 0
            if packet == "F":
                bonuses = {"PR": (11, 3, 3), "PL": (11, 3, 3),
                           "BR": (11, 3, 3), "NR": (0, 0, 0)}[name]
                for row in (0, 124, row_count - 1):
                    assert tuple(cell.rows[row]["f"][field] for field in ("bulk", "isb", "belt")) == bonuses
                if name in ("PR", "PL"):
                    assert cell.info["mp3_level"] == 8000
                    assert cell.info["force_log"]["recipe_enabled_before"] is True
                    assert all(cell.info["technologies"][tech] is True for tech in layout["technologies"])
                if name == "BR":
                    assert all(cell.info["technologies"][tech] is False for tech in layout["technologies"])
            requests = dict(cell.events("gate"))
            for t, event in requests.items():
                if t < layout["schedule"]["free_end_request"]:
                    continue
                want = event[1]
                assert cell.d(t, "req") == want
                for lag, field in ((1, "din"), (2, "dout"), (2, "sig")):
                    assert cell.d(t + lag - 1, field) != want
                    assert cell.d(t + lag, field) == want
                assert (cell.d(t + 2, "dis") == 0) != bool(want)
                assert (cell.d(t + 3, "dis") == 0) == bool(want)
            enabled = cell.d(0, "dis") == 0
            scheduled = []
            unshifted_disabled = shifted_disabled = 0
            for t, row in enumerate(cell.rows):
                if t - 3 in requests:
                    enabled = requests[t - 3][1] == 1
                scheduled.append(enabled)
                if t >= 3:
                    assert enabled == (cell.d(t, "dis") == 0), (packet, name, t)
                    physical = cell.dropped[t] > 0 or cell.moved[t]
                    unshifted_disabled += physical and not scheduled[t - 1]
                    shifted_disabled += physical and not scheduled[t]
                # The analyzer carries forward entity sections and decodes events only on their own row.
                assert cell.hold[t] >= 0 and cell.dropped[t] >= 0
            log.append(f"{packet}/{capture}/{name} stop={stop}, windows={header['windows']}, "
                       f"effective width={cell.spec['window']}, disabled action rows="
                       f"{unshifted_disabled}/{shifted_disabled} (row t/row t+1)")
            if capture == "full":
                trace = [{
                    "stone": cell.s(t, "count"), "hold": cell.hold[t],
                    "progress": cell.d(t, "p"), "bonus": cell.d(t, "b"),
                    "status": cell.status_name(cell.d(t, "status")), "flag": cell.d(t, "dis") == 0,
                    "gate": cell.d(t, "gate"), "request": cell.d(t, "req"),
                    "decider_in": cell.d(t, "din"), "decider_out": cell.d(t, "dout"),
                    "signal": cell.d(t, "sig"), "enabled": scheduled[t],
                    "mined": cell.mined[t], "dropped": cell.dropped[t], "bar_move": cell.moved[t],
                    "removed": cell.removed[t], "consumed": cell.consumed[t],
                    "craft": cell.consumed[t] // 50, "finished": cell.s(t, "finished"),
                    "product": cell.s(t, "product"), "events": row["ev"], "force": row.get("f"),
                } for t, row in enumerate(cell.rows)]
                payload = {"packet": packet, "spec": cell.spec, "header": cell.info,
                           "prototypes": header["prototypes"], "layout": layout,
                           "stop": stop, "rows": trace}
                (output / f"{name}-game.json").write_text(json.dumps(payload) + "\n")


    with tempfile.TemporaryDirectory(dir=output, prefix="native-check-") as directory:
        rebuilt = Path(directory) / "rebuilt"
        native.native(["--packet", str(root / "scratch"), "--smoke", str(root / "native-smoke"),
                       "--full", str(root / "native-full"), "--out", str(rebuilt)])
        for filename in ("checks.json", "window-table.tsv"):
            assert (rebuilt / filename).read_bytes() == (result / filename).read_bytes(), (packet, filename)
    log.append(f"{packet} native analyzer rebuilt checks.json and window-table.tsv byte for byte")


def main():
    archive, output = map(Path, sys.argv[1:])
    log = []
    try:
        for packet, (directory, rows, stops) in PACKETS.items():
            decode(archive / directory, packet, rows, stops, output, log)
    finally:
        (output / "packet-check.txt").write_text("\n".join(log) + "\n")


if __name__ == "__main__":
    main()
