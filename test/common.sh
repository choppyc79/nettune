# test/common.sh - sourced by build.sh and vm.sh
# shellcheck shell=dash disable=SC2034,SC3043
# series -> release and package format; keep in step with repo.yml's matrix
NT_CACHE=${NT_CACHE:-$HOME/.cache/nettune}
REPO=$(cd "$(dirname "$0")/.." && pwd)

die() { echo "${0##*/}: $*" >&2; exit 1; }

# $1=series -> sets REL FMT BASE
release() {
	case "$1" in
		24.10) REL=24.10.4 FMT=ipk ;;
		25.12) REL=25.12.6 FMT=apk ;;
		*) die "unknown series '$1' (24.10 or 25.12)" ;;
	esac
	BASE=https://downloads.openwrt.org/releases/$REL/targets/x86/64
}

# $1=file name pattern in the release's sha256sums -> prints the cached, verified path
fetch() {
	local sums line f
	mkdir -p "$NT_CACHE/dl" && sums=$NT_CACHE/dl/sha256sums-$REL
	[ -s "$sums" ] || curl -sfL "$BASE/sha256sums" -o "$sums" || die "cannot fetch $BASE/sha256sums"
	line=$(grep -E " \*$1\$" "$sums" | head -n1) && [ -n "$line" ] || die "$1 not in $REL sha256sums"
	f=${line#* \*}
	if ! (cd "$NT_CACHE/dl" && echo "$line" | sha256sum -c --status 2>/dev/null); then
		echo "downloading $f" >&2
		curl -sfL "$BASE/$f" -o "$NT_CACHE/dl/$f" || die "download failed: $f"
		(cd "$NT_CACHE/dl" && echo "$line" | sha256sum -c --status) || die "checksum mismatch: $f"
	fi
	echo "$NT_CACHE/dl/$f"
}
