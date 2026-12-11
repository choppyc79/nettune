# nettune

Network tuning for OpenWrt routers, with LuCI pages under **Network → nettune**: CPU governor, packet steering (RPS/XPS/RFS), NIC interrupts, port features, connection tracking timeouts and kernel queue limits.

It started as `r6s-tune` for the NanoPi R6S. From 2.0.0 nothing in it is specific to that board: ports, CPU count and available governors are detected, and what gets set is chosen in `/etc/config/nettune`.

## What it sets

Everything is chosen on the Tuning tab and stored in `/etc/config/nettune`. The defaults only use the first three tabs.

**Packet steering**

| Setting | Default | Meaning |
|---|---|---|
| Receive steering (RPS/XPS) | Automatic | Software steering on every physical Ethernet port, except ports whose hardware RSS already has an RX queue per CPU. Can be forced on for every port, or off. |
| Receive CPUs (RPS) | all CPUs | All CPUs, the fast cores only, or a list you tick. On an R6S, "fast cores only" is the `f0` mask. |
| Transmit CPUs (XPS) | all CPUs | Same choices. The CPUs are spread over the port's TX queues, so it only matters on ports with more than one. |
| RFS flows per queue | 128 | Receive Flow Steering table size: off, or 128 to 8192 in powers of two (the kernel rounds up to one anyway). Only helps traffic that ends on the router itself. |
| OpenWrt packet steering | turned off | The built-in packet steering rewrites the masks on network events. |

**Interrupts**

| Setting | Default | Meaning |
|---|---|---|
| NIC interrupts | Automatic | Automatic runs irqbalance only when a port uses hardware RSS. The alternatives are pinning to chosen CPUs, always irqbalance, neither, or leaving it alone. |
| Interrupt CPUs | fast cores | Used when pinning: each port interrupt goes to the next CPU in the list. |

**CPU**

| Setting | Default | Meaning |
|---|---|---|
| CPU governor | `performance` | Any governor the device offers, or leave it alone. |

**Port features** (all default to "do not change"; EEE, flow control and GRO need the `ethtool` package)

| Setting | Meaning |
|---|---|
| Ports | The ports the settings below apply to; none selected means all. |
| Link speed | Advertise only this speed at full duplex, e.g. hold a 2.5G port at 1 Gb/s. Set as `speed`/`duplex` on the port's netifd device section (one is added if the port has none), so it holds across reboots and re-plugs; Restore puts the section back. With `ethtool` the list shows only speeds the ports support. |
| Energy Efficient Ethernet | On or off. Changing it re-negotiates the link. |
| Flow control (pause frames) | On or off. Changing it re-negotiates the link. |
| Receive offload (GRO) | On or off. |

**Connections** (all empty by default, which leaves the value alone)

| Setting | Meaning |
|---|---|
| UDP timeout | `net.netfilter.nf_conntrack_udp_timeout`: seconds a UDP flow seen in one direction only is remembered. |
| UDP stream timeout | `net.netfilter.nf_conntrack_udp_timeout_stream`: seconds an idle two-way UDP flow (game, call, VPN) is remembered. |
| TCP established timeout | `net.netfilter.nf_conntrack_tcp_timeout_established` |
| Connection table size | `net.netfilter.nf_conntrack_max` |

**Expert** (all empty by default)

| Setting | Meaning |
|---|---|
| Backlog queue length | `net.core.netdev_max_backlog` |
| Packets per poll round | `net.core.netdev_budget` |
| Poll round time limit | `net.core.netdev_budget_usecs` |

Each field shows the value in effect as its placeholder. Emptying one puts back the value from before nettune at the next Apply.

A port counts as hardware RSS when it has more than one RX queue and at least one MSI interrupt vector per RX queue. That is detected per port, so there is no driver list to keep.

Automatic steering leaves RPS off on such a port only when it has at least one RX queue per CPU, where the hardware already reaches every core. With fewer queues than CPUs, for example a 4-queue `r8125` port on the 8-core R6S, the port gets RPS and RFS as well, so the chosen receive CPUs still apply. XPS is set on every port unless steering is off.

Fast cores are the CPUs within 10% of the best `cpu_capacity` (or top frequency where the kernel reports no capacity). On a router whose cores are all the same, that is every CPU.

Physical Ethernet ports are the network devices that have a driver and no device type, which leaves out wireless, DSA switch ports, bridges and VLANs.

The first Apply saves what it finds. Restore puts back only what Apply changed: governor, packet steering, irqbalance, pinned interrupts, kernel limits, port features and link speed, and it resets the queues.

## Pages

**Overview** shows at a glance whether the tuning is applied and starts at boot, the governor, OpenWrt packet steering, irqbalance and firewall flow offloading. Below that, a ports table (driver, link, queues, steering mode, RPS, XPS and interrupt CPUs) and a CPU table (type, top speed, governor, and which CPUs do receive steering and NIC interrupts).

| Control | Runs |
|---|---|
| Apply / Re-apply | `/etc/init.d/nettune start` |
| Restore | `/etc/init.d/nettune stop` |
| Enable / Disable at boot | `/etc/init.d/nettune enable` / `disable` |
| Refresh | re-reads the status |

Restore only lasts past a reboot if start at boot is disabled as well.

**Tuning** edits `/etc/config/nettune`. Save & Apply re-applies straight away while the tuning is applied; otherwise the settings are used at the next Apply or boot.

At boot, with start at boot enabled, the tuning is applied as soon as the first network interface comes up (`/etc/hotplug.d/iface/99-nettune`) rather than when the rc.d queue reaches `S99nettune`, which on some builds is a minute or more later. Restore turns that off until the next boot.

While the tuning is applied it is also re-applied whenever a network device appears (`/etc/hotplug.d/net/99-nettune`). That covers ports plugged in later, and platform hotplug scripts that reset the settings on those events: the rockchip target's `40-net-smp-affinity` re-sets the interrupt CPUs of the ports every time, for example when `pppoe-wan` or an `ifb` device is created after boot.

**Software** lists the packages nettune uses, with an Install or Remove button for each, using the router's own package manager: `apk` on OpenWrt 25.12 and later, `opkg` before that. All three are installed with nettune, and nettune turns irqbalance on and off as the Tuning tab needs. Any of them can be removed: nettune still works, and the settings that need a removed package do nothing.

| Package | Used for |
|---|---|
| `irqbalance` | The Automatic and irqbalance choices for NIC interrupts. |
| `ethtool` | The Port features tab. |
| `luci-app-irqbalance` | A LuCI page for irqbalance's own settings. |

Install refreshes the package lists first, so the router needs internet access. Removing `irqbalance` removes `luci-app-irqbalance` too, since that needs it. If the tuning is applied it is re-applied after either, so it matches what is installed.

**Advanced** has the update settings and the output of `/usr/sbin/nettune-status`, which also works over SSH.

Syslog (`logread -e nettune`) gets one line per port and one summary line on `start`, one `re-applied` line on Save & Apply, a hotplug re-apply or a boot that finds it already applied, one line on `stop`, and one line when nettune is installed, updated or removed.

## Updating

When a nettune page opens, the browser asks the router for the version on `main`, once per login session; nothing runs on the router in the background. If `main` is newer, a notice at the top of the Overview tab offers the update, and **Update...** asks for confirmation before anything is installed. The Advanced tab shows the same, with **Check now** and the **Check for updates automatically** setting (`option update_check`, on by default) to turn the automatic check off.

Update downloads `install.sh` from `main`, syntax-checks it and runs it, then reloads the page. It replaces the scripts and LuCI files. Your settings and the tuning in effect are not touched: press Re-apply afterwards to run the new script.

With automatic checks off, nothing contacts GitHub until you press Check now. Nothing contacts the package feeds except the install below and the Install button on the Software tab.

## Install on a running router

```sh
wget -qO- https://raw.githubusercontent.com/choppyc79/nettune/main/install.sh | sh
```

Then reload the LuCI page (Ctrl+F5 if the menu entry does not show).

The script copies the files into place, adds them to `/etc/sysupgrade.conf` so they survive a sysupgrade, clears the LuCI cache and reloads rpcd. An existing `/etc/config/nettune` is never overwritten.

On a first install, or an update from before 2.3.0, it also installs `irqbalance`, `ethtool` and `luci-app-irqbalance` if they are missing, refreshing the package lists first, so the router needs internet access. If that fails nettune is still installed: the failure is printed and logged, and the Software tab can install them later. Later updates leave them alone, so one removed on the Software tab stays removed. Remove leaves all three installed.

It does not start or enable `nettune`: use Apply and the boot button on the Overview tab.

**Coming from r6s-tune:** the same command takes over. It keeps the saved pre-tune state and the boot setting, re-applies if the tuning was live, and removes the `r6s-tune` files.

To remove (runs `stop` and `disable` first, so the pre-tune settings are put back):

```sh
wget -qO- https://raw.githubusercontent.com/choppyc79/nettune/main/install.sh | sh -s remove
```

## Build into firmware

Buildroot, as a feed (needs the `luci` feed, the Makefile includes `feeds/luci/luci.mk`):

```sh
echo 'src-git nettune https://github.com/choppyc79/nettune.git' >>feeds.conf.default
./scripts/feeds update nettune
./scripts/feeds install luci-app-nettune
```

Then select **LuCI → Applications → luci-app-nettune** in `make menuconfig`. Select `irqbalance`, `ethtool` and `luci-app-irqbalance` as well. The package does not depend on them, so they can still be removed on the Software tab.

Installed as a package, the init script is enabled by the standard package postinst, so it runs at boot unless you disable it. `/etc/config/nettune` is a conffile. The Update button still works there: it writes the newer files over the packaged ones.

Image Builder: add `irqbalance ethtool luci-app-irqbalance` to `PACKAGES`, copy `luci-app-nettune/htdocs/*` to `files/www/` and `luci-app-nettune/root/*` to `files/`. Add an `/etc/rc.d/S99nettune` symlink to `../init.d/nettune` if it should run at first boot.

## Layout

```
install.sh                                  installer for a running router, also run by Update
luci-app-nettune/
  Makefile                                  luci.mk package, version read from the version file
  htdocs/luci-static/resources/view/nettune/
    overview.js                             Overview tab
    tuning.js                               Tuning tab
    software.js                             Software tab
    advanced.js                             Advanced tab
  htdocs/luci-static/resources/nettune/update.js   update check, notice and install, shared by the tabs
  root/etc/config/nettune                   settings
  root/etc/init.d/nettune                   init script (procd, reloads on config change)
  root/etc/hotplug.d/iface/99-nettune       applies at the first ifup after boot
  root/etc/hotplug.d/net/99-nettune         re-applies when a network device appears
  root/usr/sbin/nettune-status              text status
  root/usr/libexec/nettune-call             JSON backend: status, check, update, packages, install, remove
  root/usr/share/nettune/lib.sh             shared shell functions: ports, CPUs, interrupts, sysctls
  root/usr/share/nettune/version            version, compared by the updater
  root/lib/upgrade/keep.d/nettune           keeps the saved state across sysupgrade
  root/usr/share/luci/menu.d/luci-app-nettune.json
  root/usr/share/rpcd/acl.d/luci-app-nettune.json
```

## Releasing

Work is done on `dev` and merged to `main` by pull request.

Routers only see an update when `luci-app-nettune/root/usr/share/nettune/version` on `main` goes up, so bump it in any pull request that changes `luci-app-nettune/` or `install.sh`. The `lint` check fails the pull request if you forget.

## Licence

GPL-2.0-only, the same licence as OpenWrt. See `LICENSE`.
