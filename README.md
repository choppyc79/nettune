# nettune

Network tuning for OpenWrt routers, with LuCI pages under **Network → nettune**: CPU governor, packet steering (RPS/XPS/RFS), NIC interrupts, port features, connection tracking timeouts and kernel queue limits.

It started as `r6s-tune` for the NanoPi R6S. From 2.0.0 nothing in it is specific to that board: ports, CPU count and available governors are detected, and what gets set is chosen in `/etc/config/nettune`.

## What it sets

Everything is chosen on the Tuning tab and stored in `/etc/config/nettune`. The defaults only use the first three tabs, plus RFS and OpenWrt's packet steering under Expert.

**Packet steering**

| Setting | Default | Meaning |
|---|---|---|
| Packet steering | Automatic | Software steering on every physical Ethernet port, except ports whose hardware RSS already has an RX queue per CPU. Can be forced on for every port, or off. |
| Receive CPUs (RPS) | all CPUs | All CPUs, the fast cores only, or a list you tick. |
| Send CPUs (XPS) | all CPUs | Same choices. The CPUs are spread over the port's TX queues, so it only matters on ports with more than one. |

**CPU & interrupts**

| Setting | Default | Meaning |
|---|---|---|
| CPU governor | `performance` | Any governor the device offers, or leave it alone. Without CPU frequency scaling (x86 VMs, some SoCs) the setting is hidden and the governor left alone. |
| Port interrupts | Automatic | Automatic picks for the router: irqbalance when it is installed and a port uses hardware RSS; otherwise, where some cores are faster than others, each port interrupt goes to its own fast core (as sharing across the fast cores does); otherwise the router's own setup stays, irqbalance included. The summary line in syslog shows the pick, e.g. `irq=auto(pin)`. The alternatives are sharing them across chosen CPUs, a CPU for each interrupt (`list irq_map 'eth0=4,7'`: the port's first interrupt on CPU 4, its second on CPU 7), always irqbalance (offered when it is installed), or leaving them as they are. `option irq 'off'` (irqbalance off, nothing pinned) still works but is no longer offered. |
| Interrupt CPUs | fast cores | Used when sharing: each port interrupt goes to the next CPU in the list. |

**Ports** (link speed and flow control default to Automatic, EEE to the firmware's own setting; EEE and flow control need the `ethtool` package)

| Setting | Meaning |
|---|---|
| Ports | The ports the settings below apply to; none selected means all. |
| Link speed | Automatic (`keep`) leaves it to auto-negotiation, which runs each port at the fastest speed both ends support, and undoes a fixed speed nettune set earlier; a speed set by hand in `/etc/config/network` is left alone. A fixed speed advertises only that speed at full duplex, e.g. hold a 2.5G port at 1 Gb/s. Set as `speed`/`duplex` on the port's netifd device section (one is added if the port has none), so it holds across reboots and re-plugs; Restore puts the section back. The link stays down if the other end does not support it, so only use it for a link that is unstable at its full speed. With `ethtool` the list shows only speeds the ports support, and a port that cannot do the chosen speed is skipped. |
| Energy Efficient Ethernet | Default (`keep`) leaves it as the firmware has it, usually on. Turn it off if a link keeps dropping, which some 2.5G ports are known for. Changing it re-negotiates the link. |
| Flow control (pause frames) | Automatic turns it off when a traffic shaper runs on any interface, whatever set it up (SQM, qosify, a `tc` script): any queue discipline other than the kernel's own defaults, such as `cake`, `htb` or `hfsc`. It is checked at Apply and about 10 seconds after an interface or settings change, so the link re-negotiates once when a shaper is first found. It then stays off, also across reboots, until an Apply finds no shaper. EEE, flow control and link speed are each set once per Apply or boot: a driver that does not keep one is not asked again on network events, as each try would drop the link. If one is lost after a network restart or a cable re-plug (Intel `igb` turns receiving pause back on), press Apply. Or default, on, off. Changing it re-negotiates the link. |
| Receive offload (GRO) | Default, on or off. Joins incoming packets to save CPU. Needs `ethtool`. |

**Connections** (all empty by default, which leaves the value alone)

| Setting | Meaning |
|---|---|
| UDP timeout | `net.netfilter.nf_conntrack_udp_timeout`: seconds a UDP flow seen in one direction only is remembered. |
| UDP stream timeout | `net.netfilter.nf_conntrack_udp_timeout_stream`: seconds an idle two-way UDP flow (game, call, VPN) is remembered. |
| TCP timeout | `net.netfilter.nf_conntrack_tcp_timeout_established` |
| Connection table size | `net.netfilter.nf_conntrack_max` |

**Expert**

| Setting | Default | Meaning |
|---|---|---|
| Receive flow steering (RFS) | Light (128) | Flows per RX queue: off, 128, 1024 or 8192. Another value set with uci is kept and shown. Only helps traffic that ends on the router itself. |
| OpenWrt's own packet steering | turned off | It rewrites the masks on network events. With "Default" and OpenWrt's steering on, nettune puts its own back each time, with a log line. |
| Backlog queue length | empty | `net.core.netdev_max_backlog` |
| Packets per poll round | empty | `net.core.netdev_budget` |
| Poll round time limit | empty | `net.core.netdev_budget_usecs` |

Each Connections and kernel limit field shows the value in effect beside it and only takes values in a sane range. Emptying one puts back the value from before nettune at the next Apply.

A port counts as hardware RSS when it has more than one RX queue and at least one MSI interrupt vector per RX queue. That is detected per port, so there is no driver list to keep.

Automatic steering leaves RPS off on such a port only when it has at least one RX queue per CPU, where the hardware already reaches every core. With fewer queues than CPUs, for example a 4-queue `r8125` port on an 8-core router, the port gets RPS and RFS as well, so the chosen receive CPUs still apply. XPS is set on every port unless steering is off.

Fast cores are the CPUs within 10% of the best `cpu_capacity` (or top frequency where the kernel reports no capacity). On a router whose cores are all the same, that is every CPU.

Physical Ethernet ports are the network devices that have a driver and no device type, which leaves out wireless, DSA switch ports, bridges and VLANs.

On a router with a DSA switch, the only such port is usually the switch's CPU link (often `eth0`): packet steering and interrupts there cover all switch ports, but the switch ports themselves (`lan1`, `wan`, ...) get no port features or link speed. Select ports on the Ports tab rather than leaving it at all ports: the CPU link is a fixed link, so the kernel refuses a different speed there and EEE or flow control usually has no effect.

The first Apply saves what it finds. Restore puts back only what Apply changed: governor (per CPU), packet steering, irqbalance, pinned interrupts (to their own CPUs), kernel limits including `rps_sock_flow_entries`, port features (flow control RX and TX each) and link speed, and it resets the queues; where OpenWrt's packet steering runs, it then re-applies its own masks. Setting one of these back to "Default" puts its old value back at the next Apply or Save & Apply, without a Restore. Restart re-applies in place, without the restore in between.

Kernel limits are written once per Apply. Anything that re-runs `/etc/init.d/sysctl` afterwards, such as a package installing a `sysctl.d` file, puts OpenWrt's values back until the next Apply or Save & Apply.

## Pages

**Overview** shows at a glance whether the tuning is applied and starts at boot, the governor, packet steering (nettune's while applied, otherwise OpenWrt's own), irqbalance and firewall flow offloading, with the controls below. It warns when SQM runs together with flow offloading, as offloaded flows skip some or all of SQM's shaping. The state at the top refreshes every 10 seconds, and the live values every 5 seconds: uptime, load and connections against the limit under **Router & services**, speed, load and dropped packets per CPU under **CPU cores**, and link drops and whether each port is as nettune set it under **Port queues & IRQs**. A port that is not as set, dropped packets or a nearly full connection table show as a warning above the tabs.

| Control | Runs |
|---|---|
| Apply / Re-apply | `/etc/init.d/nettune start` |
| Turn off & restore | `/etc/init.d/nettune stop` |
| Enable / Disable at boot | `/etc/init.d/nettune enable` / `disable` |
| Refresh | re-reads the status |

The **Settings** tab lists every setting as on the Tuning tab, with what it is set to beside what is in use now; a port setting is green where it is as nettune set it and amber where it is not. `/usr/sbin/nettune-status` prints the same areas as text over SSH, with the raw option and kernel names.

Restore only lasts past a reboot if start at boot is disabled as well.

**Tuning** edits `/etc/config/nettune`. Save & Apply re-applies straight away while the tuning is applied, when a setting the tuning uses has changed; otherwise the settings are used at the next Apply or boot. A notice with an Apply button shows when the tuning is not applied, or when saved settings are not in use yet. Beside a setting it shows what is in use now, refreshed every 10 seconds.

At boot, with start at boot enabled, the tuning is applied as soon as the `lan` interface comes up (`/etc/hotplug.d/iface/10-nettune`, ahead of the other iface scripts): `br-lan`, or its single port on routers without a bridge, or the first interface up where there is no `lan`. `S99nettune`, which on some builds is a minute or more later, is only the fall-back: it applies if the hotplug script has not, and otherwise does nothing. Restore turns that off until the next boot. Once applied, every later `ifup` re-applies as well if anything has changed: drivers such as `r8169`/`r8125` and `stmmac` only get their interrupts when the port opens, so a port brought up after `lan` (often the WAN) is pinned only then.

While the tuning is applied it is also checked whenever a physical port appears (`/etc/hotplug.d/net/99-nettune`), and, while NIC interrupts are pinned or chosen per interrupt, whenever any network device appears. That covers ports plugged in later, and platform hotplug scripts that reset the settings on those events. When everything is still as nettune set it, nothing is re-applied or logged, so a PPPoE connection that keeps reconnecting does not fill the log.

**Interrupts and the board script.** Some targets set the interrupt CPUs themselves, e.g. rockchip's `/etc/hotplug.d/net/40-net-smp-affinity`, which runs again for every new network device (`pppoe-wan`, an `ifb`). While nettune sets them (shared across chosen CPUs or per interrupt) that script is masked with a bind mount, so the system skips it and it reads as empty. The file is not changed: Restore, another Port interrupts choice or a reboot puts it back, and after a reboot nettune masks it again when it applies.

**Optional packages.** nettune uses these when they are installed and turns irqbalance on and off as the Tuning tab needs. Install or remove them with the router's package manager (`apk` on OpenWrt 25.12 and later, `opkg` before that). Without them nettune still works, and the settings that need them do nothing.

| Package | Used for |
|---|---|
| `irqbalance` | The Automatic and irqbalance choices for Port interrupts. |
| `ethtool` | EEE, flow control, GRO and the list of speeds a port supports. |
| `luci-app-irqbalance` | A LuCI page for irqbalance's own settings. |

Syslog (`logread -e nettune`) gets one line per port and one summary line on `start`, one `re-applied` line on Save & Apply or when a hotplug event had to put something back, one line on `stop`, and one line when nettune is installed, updated or removed.

## Updating

Once per login the router compares its version with the one on `main` (on the Status overview LuCI opens after login, or the first nettune page), and a notice says when a newer one is out. The answer is kept for the login session, so GitHub is not asked again on every page; a failed check (no internet yet) is retried after 5 minutes.

The **Updates & logs** tab shows the installed and latest versions, with **Check now** and **Update**. Update upgrades `nettune` and `luci-app-nettune` together the way they were installed: with `apk` or `opkg` from the package feed (lists refreshed first), or by re-running `install.sh`. It runs in the background, shows its output, and logs the result to syslog. Reload the page when it is done to load the new LuCI files.

Turn the automatic check on or off with the button on the Updates & logs tab (`option update_check`); it takes effect straight away. With it off, nothing contacts GitHub unless you press Check now.

**Show support info** on the Updates & logs tab puts `nettune-status` (device, OpenWrt version, settings) and the nettune log lines in one block with a Copy button, for a forum post or issue.

## Package repository

Built packages are published at `https://choppyc79.github.io/nettune/`, rebuilt on every change to `main`. Both packages are architecture-independent, so this works on any target.

OpenWrt 25.12 and later (apk):

```sh
wget -O /etc/apk/keys/nettune.pem https://choppyc79.github.io/nettune/keys/nettune-apk.pem
echo https://choppyc79.github.io/nettune/apk/packages.adb >>/etc/apk/repositories.d/customfeeds.list
apk update && apk add luci-app-nettune
```

OpenWrt 24.10 and older (opkg):

```sh
wget -O /tmp/nettune.pub https://choppyc79.github.io/nettune/keys/nettune-usign.pub && opkg-key add /tmp/nettune.pub
echo 'src/gz nettune https://choppyc79.github.io/nettune/ipk' >>/etc/opkg/customfeeds.conf
opkg update && opkg install luci-app-nettune
```

Updates then come with `apk upgrade` / `opkg upgrade luci-app-nettune nettune`. Settings survive a sysupgrade, but the packages are not in the official feeds, so attended sysupgrade cannot build them in: reinstall them after the upgrade, or build them into your own image.

**Coming from install.sh:** the files already exist, so stop the files being kept over the packaged ones and let the package take them:

```sh
sed -i '/nettune/d' /etc/sysupgrade.conf
apk add --force-overwrite luci-app-nettune        # or: opkg install --force-overwrite luci-app-nettune
```

Your `/etc/config/nettune` is kept.

## Install on a running router

```sh
wget -qO- https://raw.githubusercontent.com/choppyc79/nettune/main/install.sh | sh
```

Then reload the LuCI page (Ctrl+F5 if the menu entry does not show).

The script copies the files into place, adds them to `/etc/sysupgrade.conf` so they survive a sysupgrade, clears the LuCI cache and reloads rpcd. An existing `/etc/config/nettune` is never overwritten.

On a first install, or an update from before 2.3.0, it also installs `irqbalance`, `ethtool` and `luci-app-irqbalance` if they are missing, refreshing the package lists first, so the router needs internet access. If that fails nettune is still installed: the failure is printed and logged, and you can install them later with the package manager. Later updates leave them alone, so one you removed stays removed. Remove leaves all three installed.

It does not start or enable `nettune`: use Apply and the boot button on the Overview tab.

**Coming from r6s-tune:** the same command takes over. It keeps the saved pre-tune state and the boot setting, re-applies if the tuning was live, and removes the `r6s-tune` files.

To remove (runs `stop` and `disable` first, so the pre-tune settings are put back):

```sh
wget -qO- https://raw.githubusercontent.com/choppyc79/nettune/main/install.sh | sh -s remove
```

## Build into firmware

The repository is an OpenWrt feed laid out like the upstream ones: `net/nettune` (the service, as in openwrt/packages) and `applications/luci-app-nettune` (the LuCI app, as in openwrt/luci). Buildroot or SDK, with the `luci` feed:

```sh
echo 'src-git nettune https://github.com/choppyc79/nettune.git' >>feeds.conf.default
./scripts/feeds update nettune
./scripts/feeds install luci-app-nettune
```

Then select **LuCI → Applications → luci-app-nettune** in `make menuconfig`, which pulls in `nettune`. Select `irqbalance`, `ethtool` and `luci-app-irqbalance` as well if you want them; neither package depends on them.

Installed as packages, the standard package postinst enables the init script and starts it at once, so the tuning is applied on install and at every boot unless you disable it. A package upgrade restores and re-applies; a manual Apply without start at boot enabled is left restored after an upgrade. `/etc/config/nettune` is a conffile and `/etc/nettune.state` is kept by `/lib/upgrade/keep.d/nettune`, so both survive a sysupgrade.

Image Builder: build the two packages with the SDK as above and add `nettune luci-app-nettune` (plus `irqbalance ethtool luci-app-irqbalance` if wanted) to `PACKAGES`.

## Layout

```
install.sh                                  installer for a running router
net/nettune/                                package nettune (service)
  Makefile
  files/nettune.config                      /etc/config/nettune, settings
  files/nettune.init                        /etc/init.d/nettune, procd, reloads on config change
  files/nettune.hotplug-iface               /etc/hotplug.d/iface/10-nettune, applies when lan comes up after boot, re-applies on later ifups if anything changed
  files/nettune.hotplug-net                 /etc/hotplug.d/net/99-nettune, re-applies if anything changed when a port (or, while pinning, any device) appears
  files/nettune-status                      /usr/sbin/nettune-status, text status
  files/lib.sh                              /usr/share/nettune/lib.sh, ports, CPUs, interrupts, sysctls
  files/version                             /usr/share/nettune/version
  files/nettune.keep                        /lib/upgrade/keep.d/nettune, keeps the saved state across sysupgrade
applications/luci-app-nettune/              package luci-app-nettune (LuCI app)
  Makefile                                  luci.mk package
  htdocs/luci-static/resources/view/nettune/
    overview.js                             Overview tab (state, controls, diagnostics)
    tuning.js                               Tuning tab
    advanced.js                             Updates & logs tab (version, update, update check, support info, log)
  htdocs/luci-static/resources/view/status/include/90_nettune.js   update notice on Status > Overview
  htdocs/luci-static/resources/nettune/update.js   update notice, and what is in use now for Overview and Tuning
  root/usr/libexec/rpcd/luci.nettune        ubus luci.nettune: status, report, log, check, update, update_status, service (start/stop/enable/disable of nettune only, update check on/off)
  root/usr/share/luci/menu.d/luci-app-nettune.json
  root/usr/share/rpcd/acl.d/luci-app-nettune.json
keys/                                       public signing keys of the package repository
test/                                       lint, SDK build and QEMU install test, used locally and by CI
.githooks/                                  commit-msg (sign-off, prefix) and pre-push (lint) hooks
ROADMAP.md                                  planned features and known gaps
```

## Development

On Ubuntu (WSL is fine), once per clone:

```
sh test/setup.sh                 # qemu, shellcheck, node, SDK tools; git hooks and identity
```

Then:

```
sh test/lint.sh                  # what the lint check runs; the pre-push hook runs it too
sh test/build.sh 25.12           # build both packages with the 25.12 SDK (apk); 24.10 for ipk
sh test/vm.sh 25.12 "$(sh test/build.sh 25.12)"   # boot OpenWrt in QEMU, install, check
sh test/vm.sh -k 25.12 <dir>     # same, then leave it up: ssh -p 2222 root@127.0.0.1, LuCI http://127.0.0.1:8080
```

Downloads are cached in `~/.cache/nettune`. Without KVM (WSL on Windows 10) the VM runs emulated and boots in about a minute.

Commit subjects start with the package or area (`nettune:`, `luci-app-nettune:`, `ci:`, `docs:`) and carry a `Signed-off-by` line; the commit-msg hook adds the sign-off.

**Raise pull requests against `dev`, not `main`** (GitHub picks `main` by default, so change the base branch), and start your branch from the latest `dev`. See `CONTRIBUTING.md`.

Maintainer flow: commit locally, push to `dev` (lint, build, VM test run), then open a pull request from `dev` to `main`. `lint`, `commits`, `build ipk`, `build apk`, `vmtest ipk` and `vmtest apk` must pass before it can merge, and only `main` publishes the package repository. Pull requests to `dev` get `lint` and `commits`; the build and VM test run once they are merged.

## Releasing

Work is done on `dev`, including pull requests from contributors, and merged to `main` by a pull request from `dev`.

Routers only see an update when `net/nettune/files/version` on `main` goes up, so bump it in any pull request to `main` that changes `net/`, `applications/` or `install.sh`. Pull requests to `dev` can leave it alone. Copy it to `luci-app-nettune/root/usr/share/nettune/version` too: routers on 2.x read that path, and `lint` fails if the two differ. The `lint` check fails a pull request to `main` if you forget.

## Licence

GPL-2.0-only, the same licence as OpenWrt. See `LICENSE`.
