# Local dev and VM test — design

## Intent
Catch lint, install and apply bugs on the local PC before anything reaches dev, and run the same test on GitHub.

## Workflow
local (WSL) -> push dev (lint, build, vmtest) -> PR dev->main (feed checks, required on main) -> merge -> Pages publish.
Merge method unchanged; dev is fast-forwarded to main after each merge.

## Approaches
- A. QEMU in Ubuntu 24.04 WSL (chosen): one script for local and CI; slow locally (no nested KVM on Win10), fast on GitHub runners.
- B. Hyper-V: fast but PowerShell-driven and separate from CI, so local and CI tests drift.
- C. OpenWrt Docker rootfs: no procd boot, hotplug or NICs; cannot test what nettune does.

## Local setup
- Clone dev to C:\Users\Clark\nettune, work from WSL at /mnt/c/Users/Clark/nettune.
- git identity: Ash Clarke <clarkeaj@hotmail.co.uk>.
- commit-msg hook: adds Signed-off-by, rejects subjects without a prefix (nettune:, luci-app-nettune:, ci:, docs:).
- pre-push hook: runs test/lint.sh.
- test/setup.sh: apt installs qemu-system-x86, shellcheck, nodejs, gawk, zstd.

## Scripts
- test/lint.sh: the checks in lint.yml; lint.yml calls it so they cannot drift.
- test/build.sh: fetches 24.10.4 and 25.12.6 x86-64 SDKs once (cached outside the repo), builds both packages as repo.yml does.
- test/vm.sh <24.10|25.12> <pkgdir>: boots a fresh x86-64 image, 2 vCPUs; LAN eth0 with ssh localhost:2222, LuCI localhost:8080; WAN eth1 for internet so deps install.
  Installs packages (opkg / apk --allow-untrusted), checks: service enabled and applied, RPS/XPS masks set on ports in use, logread -e nettune has no errors, LuCI rpcd calls answer. Non-zero exit on failure; -k keeps the VM up.

## CI
- Push to dev: lint, build (both formats), vmtest.
- PR dev->main: lint, commits (prefix + Signed-off-by on PR commits), version bump, signed SDK build, vmtest on the built packages. repo.yml gains a pull_request trigger; deploy stays main-push only.
- Required status checks on main: lint, commits, build, vmtest. dev stays unprotected.

## Non-goals
- No rebase-merge switch, no per-port tests, no change to nettune itself.

## Limits
- The VM uses emulated igb NICs (multi-queue, a queue per CPU), so RSS, XPS and both steering modes are exercised; real drivers (r8125, mt7530, ...) and boards stay with the R6S and forum testers.
