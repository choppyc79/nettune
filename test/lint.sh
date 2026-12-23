#!/bin/sh
# test/lint.sh [base-ref] - the checks CI runs; with base-ref also the version bump against it
cd "$(dirname "$0")/.." || exit 1
V=net/nettune/files/version
die() { echo "lint: $*"; exit 1; }
sc() { shellcheck -s dash "$@" || die "shellcheck $*"; }

for f in $(git ls-files | grep -vE '\.(pem|pub)$'); do
	grep -q "$(printf '\r')" "$f" && die "CRLF line endings: $f"
done

for f in install.sh net/nettune/files/nettune.init net/nettune/files/nettune.hotplug-net \
	net/nettune/files/nettune.hotplug-iface applications/luci-app-nettune/root/usr/libexec/rpcd/luci.nettune \
	net/nettune/files/nettune-status net/nettune/files/lib.sh test/*.sh test/msgcheck.t .githooks/*; do
	sh -n "$f" || die "syntax: $f"
done
sc install.sh
sc -e SC3043,SC2012,SC2086,SC2034 net/nettune/files/lib.sh
sc -e SC1091,SC3043,SC2046 applications/luci-app-nettune/root/usr/libexec/rpcd/luci.nettune
sc -e SC1091,SC2015,SC2012 net/nettune/files/nettune-status
# rc.common sources the init script; splitting and the state file are on purpose
sc -e SC1090,SC1091,SC2013,SC2034,SC2046,SC2086 net/nettune/files/nettune.init
sc net/nettune/files/nettune.hotplug-net net/nettune/files/nettune.hotplug-iface
sc -x test/*.sh test/msgcheck.t .githooks/*

for f in $(git ls-files '*.json'); do
	python3 -m json.tool "$f" /dev/null || die "JSON: $f"
done

# translations, where gettext is installed
if command -v msgfmt >/dev/null; then
	for f in $(git ls-files '*.po'); do
		msgfmt -c -o /dev/null "$f" || die "translation: $f"
	done
fi

# views end in a top-level return, so wrap them before the syntax check
t=$(mktemp).js && trap 'rm -f "$t"' EXIT
for f in $(git ls-files '*/resources/view/*.js'); do
	{ echo '(function(){'; cat "$f"; echo '})'; } >"$t"
	node --check "$t" || die "JS: $f"
done

grep -qxE '[0-9]+\.[0-9]+\.[0-9]+' "$V" || die "$V is not x.y.z"
# read by the 2.x updater on routers; remove once they have moved to 3.x
cmp -s "$V" luci-app-nettune/root/usr/share/nettune/version || die "legacy version copy differs from $V"

if [ -n "$1" ]; then
	# routers only update when the version on main goes up
	git diff --quiet "$1" -- net applications install.sh && { echo 'lint: ok'; exit 0; }
	old=$(git show "$1:$V" 2>/dev/null || echo 0.0.0)
	new=$(cat "$V")
	[ "$(printf '%s\n' "$old" "$new" | sort -V | tail -n1)" = "$old" ] && die "$V is $new, $1 has $old: bump it"
fi
echo 'lint: ok'
