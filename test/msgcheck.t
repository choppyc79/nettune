#!/bin/sh
# cases for test/msgcheck.sh: P = must pass, F = must fail
cd "$(dirname "$0")/.." || exit 1
t=$(mktemp) && trap 'rm -f "$t"' EXIT
n=0
c() {
	printf '%b' "$2" >"$t"
	if sh test/msgcheck.sh "$t" >/dev/null 2>&1; then r=P; else r=F; fi
	if [ "$r" = "$1" ]; then echo "ok   $3"; else echo "FAIL $3"; n=$((n + 1)); fi
}
c P 'nettune: x\n\nSigned-off-by: A <a@b>\n' prefixed
c P 'luci-app-nettune: x\n\nSigned-off-by: A <a@b>\n' luci
c P 'Revert "ci: x"\n\nSigned-off-by: A <a@b>\n' revert
c P '# comment\nnettune: x\n\nSigned-off-by: A <a@b>\n' comment
c F 'fix stuff\n\nSigned-off-by: A <a@b>\n' no-prefix
c F 'nettune: x\n' no-signoff
c F 'nettune:x\n\nSigned-off-by: A <a@b>\n' no-space
c F 'nettune: x\n\n# Signed-off-by: A <a@b>\n' commented-signoff
exit "$n"
