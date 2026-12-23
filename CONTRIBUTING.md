# Contributing

Raise pull requests against `dev`, not `main`. GitHub picks `main` by default, so change the base branch when you open one. `main` only takes releases, merged from `dev`.

1. Fork the repo with all its branches and start yours from the latest `dev`.
2. Start commit subjects with the package or area (`nettune:`, `luci-app-nettune:`, `ci:`, `docs:`) and sign them off (`git commit -s`).
3. Run `sh test/lint.sh` before you push. The README's Development section covers setup, building and the VM test.
4. Open the pull request with `dev` as the base.
