"""Harbor agents for the routed-harness runs.

Two agents, both built on Harbor's own `Pi` agent (harbor 0.28.0):

* ``PiKeys``  - stock Pi, no plugin. Used for the baselines A (strong pinned)
  and B (cheap pinned). Two changes from Harbor's `Pi`:
  1. the provider keys are read from the host environment and passed to the
     single `pi --print` command, because Harbor passes no key for
     `google/...` or `nvidia/...`;
  2. install: instead of downloading nvm + Node + Pi in every trial (over our
     link that ran past Harbor's 360 s setup limit), it unpacks a prebuilt
     tarball (`.cache/pi-runtime-*.tgz`, made by docker/pi-runtime/build.sh
     from the same `npm install -g --ignore-scripts` of Pi 1.8.0) to ~/.nvm.
     Without the tarball it falls back to Harbor's own install.
  3. Gemini pacing: `harbor/gemini-proxy.mjs` runs in the task container next
     to Pi, and ~/.pi/agent/models.json points the google provider at it.
     Pi 1.8.0 treats Gemini's per-minute 429 ("Quota exceeded for metric")
     as permanent and ends the session; the proxy keeps under 15 requests/min
     and resends after a per-minute 429. Same for all three configurations.
* ``PiRoute`` - the same, plus the pi-route plugin installed into the task
  container and model `pi-route/auto`. Used for the Best configuration.

Keys never go into a job config file or the command line: the run script loads
`.env` into the Harbor process, and the keys reach only the `pi --print` exec.
Harbor redacts `*_API_KEY` values in its debug log.
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import tempfile
from pathlib import Path
from typing import Any, override

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment

REPO = Path(__file__).resolve().parents[1]
PLUGIN_DIR = REPO / "plugin"
# What the plugin needs at run time; tests and lock files stay on the host.
PLUGIN_FILES = (
    "package.json",
    "policy.yaml",
    "prices.yaml",
    "models.json",
    "src",
    "node_modules",
)
REMOTE_PLUGIN_DIR = "/installed-agent/pi-route"
KEY_NAMES = ("GEMINI_API_KEY", "NVIDIA_API_KEY")
RUNTIME_DIR = REPO / ".cache"
REMOTE_RUNTIME = "/tmp/pi-runtime.tgz"
ROUTED_MODEL = "pi-route/auto"
PROXY_FILE = Path(__file__).resolve().parent / "gemini-proxy.mjs"
REMOTE_PROXY = "/installed-agent/gemini-proxy.mjs"
# Ports chosen to be unlikely in a task repo: 8787/8788 (used until 11 Dec 21:00 UTC) are hermes-webui's own server
# and test ports, so the proxy blocked that task's tests (held-out B-hermes, verifier: "Test server on port 8788 did
# not start"). See docs/platform-notes.md.
PROXY_PORT = 47187
# Pi's google provider default is https://generativelanguage.googleapis.com/v1beta; the proxy forwards the path.
PROXY_BASE_URL = f"http://127.0.0.1:{PROXY_PORT}/v1beta"
# A second copy of the same proxy in front of NVIDIA (held-out B, 11 Dec 2026: 429s, a 2 h 45 min hang, a DNS failure).
# Pi's nvidia provider default is https://integrate.api.nvidia.com/v1.
NV_PROXY_PORT = 47188
NV_UPSTREAM = "https://integrate.api.nvidia.com"
NV_PROXY_BASE_URL = f"http://127.0.0.1:{NV_PROXY_PORT}/v1"
NV_PROXY_RPM = 35  # NVIDIA's free tier is about 40 requests per minute (docs/platform-notes.md)
NVM_PREFIX = ". ~/.nvm/nvm.sh; "
SHELL_PREFIX = "unset " + " ".join(KEY_NAMES)


def _is_pi_run(command: str) -> bool:
    return "pi --print" in command


class PiKeys(Pi):
    """Stock Harbor `Pi` that also hands the provider keys to `pi --print`."""

    def _runtime_tarball(self) -> Path | None:
        version = self._version or "1.8.0"
        found = sorted(RUNTIME_DIR.glob(f"pi-runtime-node*-pi{version}.tgz"))
        return found[-1] if found else None

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        tarball = self._runtime_tarball()
        if tarball is None or self.mcp_servers:
            self.logger.info("pi runtime tarball not found; using Harbor's network install")
            await super().install(environment)
            return
        await environment.upload_file(tarball, REMOTE_RUNTIME)
        await self.exec_as_root(environment, command=f"chmod 644 {REMOTE_RUNTIME}")
        result = await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                f'tar -xzf {REMOTE_RUNTIME} -C "$HOME" && '
                ". ~/.nvm/nvm.sh && node -v && pi --version"
            ),
        )
        await self.exec_as_root(environment, command=f"rm -f {REMOTE_RUNTIME}")
        reported = (result.stdout or "").strip().splitlines()
        if self._version and (not reported or reported[-1].strip() != self._version):
            raise RuntimeError(f"pi runtime tarball gave Pi {reported[-1:]} not {self._version}")

    def _models_json(self) -> dict[str, Any]:
        """~/.pi/agent/models.json for this agent: only the two proxy baseUrls (models and auth unchanged)."""
        return {"providers": {"google": {"baseUrl": PROXY_BASE_URL}, "nvidia": {"baseUrl": NV_PROXY_BASE_URL}}}

    @override
    async def configure(self, environment: BaseEnvironment) -> None:
        await super().configure(environment)
        await environment.exec(command="mkdir -p /installed-agent", user="root")
        await environment.upload_file(PROXY_FILE, REMOTE_PROXY)
        await self.exec_as_root(environment, command=f"chmod 644 {REMOTE_PROXY}")
        with tempfile.TemporaryDirectory(prefix="pi-models-") as tmp:
            local = Path(tmp) / "models.json"
            local.write_text(json.dumps(self._models_json(), indent=2), encoding="utf-8")
            await environment.upload_file(local, "/tmp/pi-models.json")
        await self.exec_as_root(environment, command="chmod 644 /tmp/pi-models.json")
        await self.exec_as_agent(
            environment,
            command="mkdir -p ~/.pi/agent && cp /tmp/pi-models.json ~/.pi/agent/models.json && cat ~/.pi/agent/models.json",
        )
        # The agent's bash tool must not see the keys: in practice job A-practice the model ran `env` and the
        # keys went into the session (and to the provider). Pi runs shellCommandPrefix before every bash-tool
        # command; Pi itself and delegate children keep the keys in their own process environment.
        prefix = json.dumps(SHELL_PREFIX)
        await self.exec_as_agent(
            environment,
            command=(
                ". ~/.nvm/nvm.sh; node -e '"
                'const fs=require("fs"),f=process.env.HOME+"/.pi/agent/settings.json";'
                "let s={};try{s=JSON.parse(fs.readFileSync(f,\"utf8\"))}catch{}"
                f"s.shellCommandPrefix={prefix};"
                'fs.writeFileSync(f,JSON.stringify(s,null,2));console.log(JSON.stringify(s))'
                "'"
            ),
        )

    def _proxy_start(self) -> str:
        return self._one_proxy(PROXY_PORT, "gemini-proxy.jsonl", "") + self._one_proxy(
            NV_PROXY_PORT, "nvidia-proxy.jsonl", f"GEMINI_PROXY_UPSTREAM={NV_UPSTREAM} GEMINI_PROXY_RPM={NV_PROXY_RPM} "
        )

    def _one_proxy(self, port: int, log_name: str, extra_env: str) -> str:
        log = shlex.quote((self.environment_logs_dir / log_name).as_posix())
        return (
            # restart loop: if the proxy ever exits, it is back within a second (each exit is logged)
            f"(export {extra_env}GEMINI_PROXY_PORT={port} GEMINI_PROXY_LOG={log}; nohup bash -c "
            f"'while true; do node {REMOTE_PROXY}; echo \"{{\\\"event\\\":\\\"exited\\\",\\\"code\\\":$?}}\" >> \"$GEMINI_PROXY_LOG\"; sleep 0.5; done' "
            f">/dev/null 2>&1 &); "
            f"for i in $(seq 1 50); do (exec 3<>/dev/tcp/127.0.0.1/{port}) 2>/dev/null && break; sleep 0.1; done; "
        )

    def _run_env(self, environment: BaseEnvironment) -> dict[str, str]:
        env: dict[str, str] = {}
        for name in KEY_NAMES:
            value = os.environ.get(name)
            if not value:
                raise RuntimeError(
                    f"{name} is not set in the Harbor process; run through scripts/run.sh "
                    "so .env is loaded"
                )
            env[name] = value
        return env

    @override
    async def exec_as_agent(
        self,
        environment: BaseEnvironment,
        command: str,
        env: dict[str, str] | None = None,
        cwd: str | None = None,
        timeout_sec: int | None = None,
    ) -> Any:
        if _is_pi_run(command):
            env = {**(env or {}), **self._run_env(environment)}
            if NVM_PREFIX not in command:
                raise RuntimeError("unexpected pi run command shape; cannot start the Gemini proxy")
            command = command.replace(NVM_PREFIX, NVM_PREFIX + self._proxy_start(), 1)
        return await super().exec_as_agent(
            environment, command, env=env, cwd=cwd, timeout_sec=timeout_sec
        )


class PiRoute(PiKeys):
    """Stock Pi with the pi-route plugin installed; model must be pi-route/auto."""

    TRACE_SUBDIR = "pi-route"

    @override
    def _run_env(self, environment: BaseEnvironment) -> dict[str, str]:
        env = super()._run_env(environment)
        env["PI_ROUTE_TRACE_DIR"] = (self.environment_logs_dir / self.TRACE_SUBDIR).as_posix()
        env["PI_ROUTE_TASK_ID"] = str(environment.environment_name)
        return env

    @override
    def _models_json(self) -> dict[str, Any]:
        # plugin/models.json turns on reasoning effort for Nemotron (docs/platform-notes.md T19/T20).
        merged = json.loads((PLUGIN_DIR / "models.json").read_text(encoding="utf-8"))
        merged.setdefault("providers", {}).setdefault("google", {})["baseUrl"] = PROXY_BASE_URL
        merged["providers"].setdefault("nvidia", {})["baseUrl"] = NV_PROXY_BASE_URL
        return merged

    @override
    async def configure(self, environment: BaseEnvironment) -> None:
        if self.model_name != ROUTED_MODEL:
            raise ValueError(f"PiRoute needs model {ROUTED_MODEL!r}, got {self.model_name!r}")
        await super().configure(environment)

        with tempfile.TemporaryDirectory(prefix="pi-route-stage-") as tmp:
            stage = Path(tmp) / "pi-route"
            stage.mkdir()
            for name in PLUGIN_FILES:
                src = PLUGIN_DIR / name
                if not src.exists():
                    raise FileNotFoundError(
                        f"{src} is missing (run `npm ci` in plugin/ inside the dev container)"
                    )
                if src.is_dir():
                    shutil.copytree(src, stage / name)
                else:
                    shutil.copy2(src, stage / name)
            await environment.exec(
                command=f"rm -rf {REMOTE_PLUGIN_DIR} && mkdir -p {REMOTE_PLUGIN_DIR}",
                user="root",
            )
            await environment.upload_dir(stage, REMOTE_PLUGIN_DIR)

        plugin = shlex.quote(REMOTE_PLUGIN_DIR)
        if environment.default_user is not None:
            owner = shlex.quote(str(environment.default_user))
            await self.exec_as_root(environment, command=f"chown -R {owner} {plugin}")

        # `pi install <dir>` registers the local package in ~/.pi/agent/settings.json.
        # ~/.pi/agent/models.json (plugin overrides + proxy) was written by PiKeys.configure.
        await self.exec_as_agent(
            environment,
            command=f". ~/.nvm/nvm.sh; pi install {plugin} && cat ~/.pi/agent/settings.json",
        )
