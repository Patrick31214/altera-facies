#!/usr/bin/env python3
"""Prints the UDID of the best available simulator for a device family.

Usage: select-simulator.py iphone|ipad
Picks the newest iOS runtime, then the newest model of that family (Pro
models first), so CI keeps working as Xcode ships new devices.
"""
import json
import re
import subprocess
import sys

family = (sys.argv[1] if len(sys.argv) > 1 else "iphone").lower()
data = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "--json"]))

def runtime_version(key: str):
    m = re.search(r"iOS-(\d+)-(\d+)", key)
    return (int(m.group(1)), int(m.group(2))) if m else None

candidates = []
for runtime, devices in data.get("devices", {}).items():
    version = runtime_version(runtime)
    if not version:
        continue
    for d in devices:
        name = d.get("name", "")
        if not d.get("isAvailable", True):
            continue
        if family == "iphone" and not name.startswith("iPhone"):
            continue
        if family == "ipad" and not name.startswith("iPad"):
            continue
        # iPhone: generation number ("iPhone 16 Pro" -> 16). iPad: prefer the
        # Pro line, then the newest chip/generation in the name.
        numbers = [int(n) for n in re.findall(r"\d+", name)] or [0]
        pro = 1 if "Pro" in name else 0
        if family == "ipad":
            line = 2 if name.startswith("iPad Pro") else (1 if name.startswith("iPad Air") else 0)
            candidates.append((version, line, numbers[-1], name, d["udid"]))
        else:
            candidates.append((version, numbers[0], pro, name, d["udid"]))

if not candidates:
    sys.exit(f"No available {family} simulator")
candidates.sort()
best = candidates[-1]
print(best[4])
print(f"Selected {best[3]} (iOS {best[0][0]}.{best[0][1]})", file=sys.stderr)
