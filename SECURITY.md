# Security policy

Report a vulnerability with the [private vulnerability report
form](https://github.com/lgmr-dev/meridian/security/advisories/new). Do not use
a public issue.

Include the affected commit, the steps to reproduce and the impact. Say if
credentials, personal data, persisted financial state, tax output or release
artifacts can be affected. Use generated synthetic data only.

Do not attach statements, exports, screenshots, local paths, tokens, browser
profiles or copied production records. If a credential can be exposed, name
its provider and scope, not its value.

## Targets

These times are targets, not guarantees. There is no bounty.

- 7 days: we acknowledge the report.
- 14 days: we send an assessment, or a status with the next update date.
- 90 days: we publish a fix or a mitigation.

The advisory is published with the fixed release. Before the first public
stable release, it is published with the fix on `main` and names the fixed
commit. When there is no fix after 90 days, the advisory gives the mitigation,
or the affected versions and the next update date.

## Supported versions

| Version | Security fixes |
| --- | --- |
| `main` | Yes. Until the first public stable release, only `main` gets fixes. |
| Latest stable release | In the next verified stable release |
| Older releases and prereleases | No. Upgrade to the fixed stable release. |

[`docs/security/public-repository.md`](docs/security/public-repository.md)
describes the runtime trust boundary.
