# Checking configuration repositories in CI

Run the checker on every pull request of a cluster configuration repository. Check out all
clusters that belong together, so that paths between them and shared issues are recognised,
and the module schemas of the packages the clusters run.

```sh
git clone <checker repository> checker
(cd checker && npm ci && npm run build)

# The cluster under review and its siblings, side by side; the directory names are the
# cluster names.
git clone <clients repository> clients
git clone <internal repository> internal
git clone <opendata repository> opendata

# Schemas: either from the installed RPMs (/usr/share/smartmet/config-schema, the default) or
# from module checkouts.
node checker/packages/cli/dist/main.js --fail-on error --min-level warning clients internal opendata
```

- The exit status is 1 when there are findings at `--fail-on` level or worse that are not
  accepted in the cluster's `.smartmet-config-check.json`. Start with `--fail-on error`; move
  to `--fail-on warning` once the existing warnings are fixed or accepted.
- `--format json` gives the findings for annotations or other tools.
- `--settings settings.json` gives the environment the servers run with (`env`), host lists
  and install roots; keep it in an internal repository.
- No secrets are printed, so the output can go to CI logs.
- `--live` needs network access to the servers and is meant for scheduled runs, not pull
  requests.
