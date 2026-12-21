# Local dev and VM test Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Local lint/build/VM-test tooling for nettune, reused by CI on dev pushes and as required feed checks on PRs to main.

**Architecture:** POSIX sh scripts under `test/` and git hooks under `.githooks/`; workflows call the same scripts. VM = OpenWrt x86-64 combined image in QEMU (TCG locally under WSL, KVM on GitHub), driven over ssh.

**Tech Stack:** POSIX sh (dash-clean, shellcheck -s dash), QEMU, OpenWrt SDK 24.10.4 (ipk) / 25.12.6 (apk), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-21-local-dev-vm-design.md`

## Global Constraints
- Scripts: `#!/bin/sh`, no bashisms, pass `shellcheck -s dash`, LF endings.
- Releases: 24.10 -> 24.10.4 ipk, 25.12 -> 25.12.6 apk (one table, `test/releases`).
- Commit subject prefixes: `nettune:`, `luci-app-nettune:`, `ci:`, `docs:` (plus `Revert "<prefixed subject>"`); body must have `Signed-off-by:`.
- Git identity: `Ash Clarke <clarkeaj@hotmail.co.uk>`.
- VM ports: ssh 127.0.0.1:2222, LuCI 127.0.0.1:8080; LAN eth0 192.168.1.1, WAN eth1 via QEMU NAT.
- No change to nettune/luci-app-nettune code. Merge method unchanged. dev stays unprotected.

## Review Focus
- VM never boots / ssh never answers: vm.sh gives up after 300 s, kills QEMU, exits 1 (trap on EXIT always kills unless -k).
- Port 2222/8080 already taken (a kept VM): vm.sh exits 1 with "port in use" before booting.
- Partial/corrupt cached image or SDK: verify against the release's sha256sums, re-download on mismatch.
- CRLF from a Windows editor: lint.sh fails naming the file.
- Revert and merge commits: msgcheck accepts `Revert "nettune: ..."`; CI skips merge commits (`--no-merges`).

---

### Task 1: Commit message check + hooks + setup

**Files:**
- Create: `test/msgcheck.sh`, `.githooks/commit-msg`, `.githooks/pre-push`, `test/setup.sh`

**Interfaces:**
- Produces: `test/msgcheck.sh <msgfile>` exit 0/1, prints `msgcheck: <reason>` on fail. `.githooks/pre-push` runs `test/lint.sh origin/main` (Task 2). `test/setup.sh` apt-installs `qemu-system-x86 qemu-utils shellcheck nodejs gawk zstd rsync python3 build-essential` and runs `git config core.hooksPath .githooks` + identity.

- [ ] Step 1: Write cases in `test/msgcheck.t` (one dir per case not needed: a heredoc loop) — must PASS: `nettune: x\n\nSigned-off-by: A <a@b>`, `Revert "ci: x"\n\nSigned-off-by: A <a@b>`; must FAIL: `fix stuff\n\nSigned-off-by: A <a@b>` (prefix), `nettune: x` (no sign-off), `nettune:x\n\nSigned-off-by: A <a@b>` (no space).
- [ ] Step 2: `sh test/msgcheck.t` -> fails (script missing).
- [ ] Step 3: Implement `test/msgcheck.sh` (ignore `#` comment lines; subject regex `^(Revert ")?(nettune|luci-app-nettune|ci|docs): `). `.githooks/commit-msg`: `git interpret-trailers --in-place --if-exists doNothing --trailer "Signed-off-by: $(git var GIT_COMMITTER_IDENT | sed 's/>.*/>/')" "$1"` then exec msgcheck.
- [ ] Step 4: `sh test/msgcheck.t` -> all PASS; `git commit --allow-empty -m "bad"` rejected; `git commit --allow-empty -m "docs: hook test"` accepted with sign-off, then `git reset -q HEAD~1`.
- [ ] Step 5: Commit `ci: commit message check and git hooks`.

### Task 2: test/lint.sh, lint.yml calls it, commits job

**Files:**
- Create: `test/lint.sh`
- Modify: `.github/workflows/lint.yml`

**Interfaces:**
- Consumes: `test/msgcheck.sh`.
- Produces: `test/lint.sh [base-ref]` — the current lint.yml checks verbatim (sh -n list, shellcheck lines with their -e sets, JSON, LuCI view wrap + `node --check`, version format, legacy copy cmp), plus: CRLF scan of tracked text files, `shellcheck -s dash test/*.sh .githooks/*`; with base-ref also the "Version bumped" check against that ref. Exit 1 on first failure, naming the file.

- [ ] Step 1: Run on a clean tree -> expect fail (script missing).
- [ ] Step 2: Implement; move the bodies out of lint.yml. lint.yml steps become `sh test/lint.sh` (push) / `sh test/lint.sh FETCH_HEAD` after fetching base (PR). Job gets `name: lint`.
- [ ] Step 3: Add job `commits` (`if: github.event_name == 'pull_request'`, checkout `fetch-depth: 0`): for each `git rev-list --no-merges origin/$GITHUB_BASE_REF..HEAD`, `git log -1 --format=%B` to a file, run msgcheck, `::error::` with short sha on fail.
- [ ] Step 4: Verify: `sh test/lint.sh` passes on dev; `printf 'x\r\n' >> README.md` -> fails naming README.md, then `git checkout README.md`; break `net/nettune/files/version` to `3.1` -> fails, restore. `python3 -c 'import yaml,sys;yaml.safe_load(open(sys.argv[1]))' .github/workflows/lint.yml`.
- [ ] Step 5: Commit `ci: run lint from test/lint.sh, add commits check`.

### Task 3: test/build.sh

**Files:**
- Create: `test/releases`, `test/build.sh`

**Interfaces:**
- Produces: `test/releases` lines `<series> <release> <fmt>` (`24.10 24.10.4 ipk`, `25.12 25.12.6 apk`). `test/build.sh <series>` -> packages in `$NT_CACHE/out/<fmt>/` (`NT_CACHE` default `$HOME/.cache/nettune`, SDK cached in `$NT_CACHE/sdk-<release>`), prints that dir. Unsigned (SDK random key).

- [ ] Step 1: `sh test/build.sh 99.0` -> expect "unknown series" exit 1 (after impl); first run before impl fails (missing).
- [ ] Step 2: Implement: SDK fetch/verify with sha256sums, feeds edit and `src-link nettune <repo>` exactly as repo.yml, compile both, copy `*.<fmt>` to out dir.
- [ ] Step 3: Verify `sh test/build.sh 25.12` -> `ls $NT_CACHE/out/apk` shows `nettune-*.apk` and `luci-app-nettune-*.apk`; same for 24.10/ipk. Second run skips download.
- [ ] Step 4: Commit `ci: local SDK build script`.

### Task 4: test/vm.sh

**Files:**
- Create: `test/vm.sh`

**Interfaces:**
- Consumes: `test/releases`; a package dir from Task 3 or the CI artifact.
- Produces: `test/vm.sh [-k] <series> <pkgdir>` exit 0 all checks pass / 1. Image cached in `$NT_CACHE/img`; overlay disk per run (qemu-img -b) so the cached image stays clean. KVM used when `/dev/kvm` writable.

- [ ] Step 1: Run against an empty pkgdir -> expect fail "no packages" (after impl).
- [ ] Step 2: Implement: port-in-use check; QEMU `-smp 2 -m 256`, `-netdev user,id=lan,net=192.168.1.0/24,host=192.168.1.2,hostfwd=tcp:127.0.0.1:2222-192.168.1.1:22,hostfwd=tcp:127.0.0.1:8080-192.168.1.1:80` + `-netdev user,id=wan`, both `virtio-net-pci`; wait for ssh (root, no password, 300 s cap); push packages with `ssh ... 'cat >/tmp/p/<name>'`; `opkg update && opkg install /tmp/p/*.ipk` or `apk update && apk add --allow-untrusted /tmp/p/*.apk`.
- [ ] Step 3: Checks over ssh, each printing `ok`/`FAIL <what>`: `/etc/init.d/nettune enabled`; `/etc/init.d/nettune restart`, then `/var/run/nettune.applied` exists; `logread -e nettune` has a `started:` line and no `error|fail` line; `rps_cpus` on `eth0` and `eth1` rx-0 is non-zero; `ubus call luci.nettune status` returns JSON (`jsonfilter -e '@'` ok); `wget -qO- http://127.0.0.1/cgi-bin/luci/` from host via 8080 returns 200/403 (LuCI up).
- [ ] Step 4: Verify locally: `sh test/vm.sh 25.12 $(sh test/build.sh 25.12)` and 24.10 -> all `ok`, exit 0. Start one with `-k`, run a second -> "port in use". Truncate cached image -> re-downloaded.
- [ ] Step 5: Commit `ci: QEMU install test script`.

### Task 5: repo.yml — PR trigger and vmtest job

**Files:**
- Modify: `.github/workflows/repo.yml`

**Interfaces:**
- Consumes: `test/vm.sh`, build artifacts named `ipk`/`apk`.
- Produces: job names `build ipk`, `build apk`, `vmtest ipk`, `vmtest apk`.

- [ ] Step 1: Add `pull_request: branches: [main]` (no paths filter, so required checks always report). `name: build ${{ matrix.fmt }}`; add `series` to matrix (24.10 / 25.12).
- [ ] Step 2: Add `vmtest` (needs build, same matrix, ubuntu-24.04): enable KVM (`echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666"' | sudo tee /etc/udev/rules.d/99-kvm.rules && sudo udevadm control --reload && sudo udevadm trigger --name-match=kvm`), apt install qemu, download artifact `${{ matrix.fmt }}`, `sh test/vm.sh ${{ matrix.series }} pkgs`. deploy stays `if: github.ref == 'refs/heads/main'` + push only (`github.event_name == 'push'`).
- [ ] Step 3: Verify YAML parses; push dev -> lint, build ipk/apk, vmtest ipk/apk green in Actions.
- [ ] Step 4: Commit `ci: install test in QEMU, build on PRs to main`.

### Task 6: Required checks on main + README

**Files:**
- Modify: `README.md` (short "Development" section: setup.sh, lint, build, vm.sh, flow local -> dev -> PR -> main)

- [ ] Step 1: Add README section; commit `docs: development workflow`.
- [ ] Step 2: In GitHub settings (main ruleset/protection) require: `lint`, `commits`, `build ipk`, `build apk`, `vmtest ipk`, `vmtest apk`. Done by Ash or with his go-ahead in the browser.
- [ ] Step 3: Verify: open a test PR dev->main, all six checks listed as required and green; close it unmerged unless Ash asks to merge.
