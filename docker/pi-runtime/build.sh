#!/usr/bin/env bash
# Pack Node + Pi from the dev image into a tarball that unpacks to ~/.nvm, the layout Harbor's Pi
# agent expects (it runs `. ~/.nvm/nvm.sh; pi ...`). Runs INSIDE pi-route-dev as root:
#   docker run --rm --user root -v "$PWD/.cache:/out" -v "$PWD/docker/pi-runtime:/build:ro" pi-route-dev bash /build/build.sh
# Why: Harbor installs nvm + Node + Pi from the internet in every trial; on our link that took over
# the 360 s setup limit (docs/platform-notes.md). Same Pi 1.8.0 package, installed by the same
# `npm install -g --ignore-scripts` command, just copied instead of downloaded per trial.
set -euo pipefail
V=v$(node -v | tr -d v)
PI_V=$(pi --version | tail -1)
R=/tmp/rt/.nvm
D=$R/versions/node/$V
rm -rf /tmp/rt && mkdir -p "$D/bin" "$D/lib"
cp -a /usr/local/bin/node "$D/bin/"
cp -a /usr/local/lib/node_modules "$D/lib/"
rm -rf "$D/lib/node_modules/corepack"
ln -s ../lib/node_modules/npm/bin/npm-cli.js "$D/bin/npm"
ln -s ../lib/node_modules/npm/bin/npx-cli.js "$D/bin/npx"
ln -s "$(readlink /usr/local/bin/pi)" "$D/bin/pi"
cat > "$R/nvm.sh" <<NVM
# Stand-in for nvm.sh (pi-route runtime tarball): puts Node $V and Pi $PI_V on PATH.
export NVM_DIR="\${NVM_DIR:-\$HOME/.nvm}"
export PATH="\$NVM_DIR/versions/node/$V/bin:\$PATH"
nvm() { return 0; }
NVM
out=/out/pi-runtime-node${V#v}-pi${PI_V}.tgz
tar -C /tmp/rt -czf "$out" .nvm
HOME=/tmp/rt bash -c '. ~/.nvm/nvm.sh; echo "check: node $(node -v), pi $(pi --version | tail -1)"'
ls -la "$out"
