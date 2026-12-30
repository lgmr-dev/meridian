# Dependency licenses

`make license-check` runs `tools/check_dependency_licenses.py` against
`docs/security/dependency-license-allowlist.json`. GPL, AGPL, LGPL, SSPL,
unknown and missing licenses fail.

When package metadata gives a wrong license, add a package override with a
reason, and only after owner approval. Do not add a broad license expression to
make a failure pass.
