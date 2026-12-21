#!/bin/sh
# test/setup.sh - one-off setup for Ubuntu (WSL): tools, git hooks, identity
cd "$(dirname "$0")/.." || exit 1
sudo apt-get update -qq
sudo apt-get install -y -qq qemu-system-x86 qemu-utils shellcheck nodejs gawk zstd rsync \
	python3 python3-yaml build-essential file unzip wget curl
git config core.hooksPath .githooks
git config user.name 'Ash Clarke'
git config user.email 'clarkeaj@hotmail.co.uk'
echo 'setup done'
