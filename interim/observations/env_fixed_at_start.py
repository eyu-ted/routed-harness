"""Observation O2: a running process keeps the environment it started with.

Backs the scenario "The key that changed at one". Uses a made-up variable name and
made-up values; no real key is involved. Run with any Python 3:

    python interim/observations/env_fixed_at_start.py

A child process (standing in for one pi-runner process) starts with DEMO_KEY=key-v3
and prints the key it would send every 0.4 s. While it runs, the parent "rotates"
the key to key-v4 (in its own environment and in a stand-in secret file). The
child keeps sending key-v3. Only a restarted child picks up key-v4.
"""

import os
import pathlib
import subprocess
import sys
import tempfile
import time

CHILD = (
    "import os, time\n"
    "for i in range(4):\n"
    "    print(f'  pid {os.getpid()} sends key: {os.environ[\"DEMO_KEY\"]}', flush=True)\n"
    "    time.sleep(0.4)\n"
)

secret_file = pathlib.Path(tempfile.gettempdir()) / "demo_secret_store.txt"
secret_file.write_text("key-v3")


def start_runner():
    env = dict(os.environ, DEMO_KEY=secret_file.read_text())
    return subprocess.Popen([sys.executable, "-c", CHILD], env=env)


print("runner started with the key from the secret store (key-v3):", flush=True)
runner = start_runner()
time.sleep(0.6)
secret_file.write_text("key-v4")
os.environ["DEMO_KEY"] = "key-v4"
print("  -- key rotated: secret store and parent environment now say key-v4 --", flush=True)
runner.wait()

print("runner restarted:", flush=True)
start_runner().wait()
secret_file.unlink()
