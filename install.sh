#!/bin/sh
# install.sh [remove] - put nettune and its LuCI app on a running router without building a package

URL=https://raw.githubusercontent.com/choppyc79/nettune/main
KEEP=/etc/sysupgrade.conf
INIT=/etc/init.d/nettune
# installed with nettune when missing; left in place on remove
PKGS="irqbalance ethtool luci-app-irqbalance"
N=net/nettune/files
L=applications/luci-app-nettune
# repo file and where it goes; version goes last, so a failed run never claims the new version
SRC="$N/nettune.config /etc/config/nettune
$N/lib.sh /usr/share/nettune/lib.sh
$N/nettune.init /etc/init.d/nettune
$N/nettune.hotplug-net /etc/hotplug.d/net/99-nettune
$N/nettune.hotplug-iface /etc/hotplug.d/iface/10-nettune
$N/nettune-status /usr/sbin/nettune-status
$N/nettune.keep /lib/upgrade/keep.d/nettune
$L/root/usr/libexec/rpcd/luci.nettune /usr/libexec/rpcd/luci.nettune
$L/htdocs/luci-static/resources/view/nettune/tuning.js /www/luci-static/resources/view/nettune/tuning.js
$L/htdocs/luci-static/resources/view/nettune/overview.js /www/luci-static/resources/view/nettune/overview.js
$L/htdocs/luci-static/resources/view/nettune/advanced.js /www/luci-static/resources/view/nettune/advanced.js
$L/htdocs/luci-static/resources/view/status/include/90_nettune.js /www/luci-static/resources/view/status/include/90_nettune.js
$L/htdocs/luci-static/resources/nettune/update.js /www/luci-static/resources/nettune/update.js
$L/root/usr/share/luci/menu.d/luci-app-nettune.json /usr/share/luci/menu.d/luci-app-nettune.json
$L/root/usr/share/rpcd/acl.d/luci-app-nettune.json /usr/share/rpcd/acl.d/luci-app-nettune.json
$N/version /usr/share/nettune/version"
# not downloaded, but must survive a sysupgrade too
EXTRA="/etc/rc.d/S99nettune /etc/nettune.state"
# r6s-tune, the name before 2.0.0, and nettune files dropped since
OLDINIT=/etc/init.d/r6s-tune
OLD="/usr/libexec/nettune-call
/etc/hotplug.d/iface/99-nettune
/www/luci-static/resources/view/nettune/software.js
$OLDINIT /usr/sbin/r6s-status /usr/libexec/r6s-tune-call /usr/share/r6s-tune/version
/www/luci-static/resources/view/r6s-tune.js
/www/luci-static/resources/view/r6s-tune/overview.js
/www/luci-static/resources/view/r6s-tune/advanced.js
/usr/share/luci/menu.d/luci-app-r6s-tune.json
/usr/share/rpcd/acl.d/luci-app-r6s-tune.json"

VER=/usr/share/nettune/version
old=$(cat "$VER" /usr/share/r6s-tune/version 2>/dev/null | head -n1)

keep() { grep -qxF "$1" "$KEEP" 2>/dev/null || echo "$1" >>"$KEEP"; }
# package $1 is installed: the opkg or apk database lists it
has() { [ -f "/usr/lib/opkg/info/$1.control" ] || grep -qsx "P:$1" /lib/apk/db/installed; }

# put the pre-tune settings back before the script goes
[ "$1" = remove ] && for i in "$INIT" "$OLDINIT"; do
	[ -x "$i" ] && { "$i" stop; "$i" disable; }
done

echo "$SRC" | while read -r s d; do
	case "$d" in
		/etc/init.d/*|/usr/libexec/*|/usr/sbin/*) m=755 ;;
		*)                                        m=644 ;;
	esac

	if [ "$1" = remove ]; then
		rm -f "$d"
		[ -f "$KEEP" ] && sed -i "\\|^$d\$|d" "$KEEP"
		case "${d%/*}" in */nettune) rmdir "${d%/*}" 2>/dev/null ;; esac
		continue
	fi

	keep "$d"
	# never overwrite the user's settings
	case "$d" in /etc/config/*) [ -f "$d" ] && continue ;; esac

	# download beside the target and rename, so a file in use is never half-written
	mkdir -p "${d%/*}"
	if wget -qO "$d.tmp" "$URL/$s" && [ -s "$d.tmp" ]; then
		chmod "$m" "$d.tmp" && mv "$d.tmp" "$d"
	else
		rm -f "$d.tmp"
		echo "failed: $URL/$s" >&2
		exit 1
	fi
done || exit 1

if [ "$1" = remove ]; then
	rm -f /etc/nettune.state /var/run/nettune.applied /var/run/nettune.restored
	# only the lines install added, never the user's own
	for d in $EXTRA; do [ -f "$KEEP" ] && sed -i "\\|^$d\$|d" "$KEEP"; done
	logger -t nettune "removed${old:+ $old}"
else
	for d in $EXTRA; do keep "$d"; done
	new=$(cat "$VER")
	case "$old" in
		'')     logger -t nettune "installed $new" ;;
		"$new") logger -t nettune "reinstalled $new" ;;
		*)      logger -t nettune "updated $old -> $new" ;;
	esac

	# missing PKGS: only on a first install or from before 2.3.0, so a package removed since
	# stays removed
	case "$old" in ''|1.*|2.[0-2].*) ;; *) PKGS= ;; esac
	# apk (OpenWrt 25.12 on) or opkg, under LuCI's package lock;
	# nettune works without them, so a failure is logged and reported but the install goes on
	need=
	for p in $PKGS; do has "$p" || need="$need $p"; done
	[ -n "$need" ] && {
		flock 9
		if [ -x /usr/bin/apk ]; then
			apk update; for p in $need; do apk add "$p"; done
		else
			opkg update; for p in $need; do opkg install "$p"; done
		fi
	} 9>/tmp/ipkg.lock >/dev/null 2>&1
	for p in $need; do
		if has "$p"; then
			logger -t nettune "installed package $p"
		else
			logger -t nettune "installing package $p failed"
			echo "failed: package $p, install it with apk or opkg" >&2
		fi
	done

	# before 2.2.0: a list of RSS drivers, and saved sysctl values as sc_ variables
	uci -q delete nettune.main.rss_drivers && uci commit nettune
	[ -f /etc/nettune.state ] && sed -i "s/^sc_\(.*\)='\(.*\)'$/#sysctl net.core.\1 \2/" /etc/nettune.state

	# take over from r6s-tune: same saved state and boot setting; re-applied if it was live
	if [ -x "$OLDINIT" ]; then
		[ -f /etc/r6s-tune.state ] && [ ! -f /etc/nettune.state ] && {
			# r6s-tune always changed all three
			printf 'm_gov=1\nm_ps=1\nm_irq=1\n' >>/etc/r6s-tune.state
			mv /etc/r6s-tune.state /etc/nettune.state
		}
		"$OLDINIT" enabled && "$INIT" enable
		"$OLDINIT" disable
		[ -f /etc/nettune.state ] &&
			[ "$(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor 2>/dev/null)" = performance ] &&
			"$INIT" start
	fi
fi

for d in $OLD; do
	rm -f "$d"
	[ -f "$KEEP" ] && sed -i "\\|^$d\$|d" "$KEEP"
	case "${d%/*}" in */r6s-tune) rmdir "${d%/*}" 2>/dev/null ;; esac
done
rm -f /etc/r6s-tune.state
[ -f "$KEEP" ] && sed -i '/r6s-tune/d' "$KEEP"

rm -f /tmp/luci-indexcache.*
rm -rf /tmp/luci-modulecache/
# LuCI puts this file's time in its JS URLs, so browsers fetch the new files, not their cached ones
for d in /lib/apk/db/installed /usr/lib/opkg/status; do [ -f "$d" ] && touch "$d"; done
/etc/init.d/rpcd reload
