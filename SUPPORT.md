# Support

One maintainer supports Meridian with best effort. There is no response time.

## Channels

Open an issue with one of the two forms. Use synthetic data only. For a
vulnerability, follow the [security policy](SECURITY.md).

## Scope

| Platform | Supported |
| --- | --- |
| macOS ARM64 | The desktop build and the browser mode |
| Linux x64 | The browser mode (`make dev`) |
| Windows | No |

The scope is the public core with the built-in yfinance provider, built from
source. These items are not in scope:

- published installers, until they have trusted signatures and provenance
- plug-ins that this organization does not publish
- the compatibility of a draft contract
- personal financial or tax advice

## Versions and releases

Only `main` gets fixes until the first public stable release. After that, the
latest stable release gets them too. There are no backports.

Releases have no calendar. A merged version-bump pull request is the intent to
release. A confirmed critical or actively exploited vulnerability in the latest
stable release gets a patch release when verification passes.
