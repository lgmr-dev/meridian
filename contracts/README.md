# Meridian plug-in contracts

The files in this directory are under the Apache License 2.0 (`LICENSE`).
They define how the Meridian host and a plug-in work together. A plug-in is a
separate process that serves HTTP on the loopback interface.

- `plugin-runtime/v1/openapi.json`: the handshake, the ready line, the
  manifest, health, `plugin.json` and problems.
- `tax/v1/openapi.json`: the tax operations and the typed presentation that the
  host shows.
- `market-data/v1/openapi.json`: the market-data operations and the table
  envelope.

## Status and revision

Each family has `v1/contract.json` with its status and its revision id. The
three families are `frozen`. The host accepts a plug-in when these conditions
are true:

- The major version of its `contract_version` is equal to the host major
  version, and the minor version is at least the host minimum.
- A plug-in on the host minimum minor version also has the frozen revision id.
  So a release on an earlier draft text does not load.

The revision id is the SHA-256 (lowercase hex) of the contract text with LF
line ends:

- `plugin-runtime`: the hash of `plugin-runtime/v1/openapi.json`.
- `tax` and `market-data`: the hash of `plugin-runtime/v1/openapi.json`
  followed by `<family>/v1/openapi.json`, because a plug-in implements both
  files.

The status is not in the hashed text. A frozen contract keeps the revision id
of its last draft text. The examples in `examples/` are not part of the hashed
text.

## Host rules outside the schema keywords

A JSON Schema keyword cannot express some host rules. The `description` fields
of the schemas state them.

For the `sharadar` provider only, the host also needs these relations:

- Each observation identity has the exact keys of its table, with `provider`
  `sharadar` and the source `SHARADAR/<table>`:

  | Table        | Keys                                       |
  | ------------ | ------------------------------------------ |
  | `TICKERS`    | `provider`, `table`, `ticker`              |
  | `SF1`        | `provider`, `table`, `ticker`, `dimension` |
  | `SEP`, `SFP` | `provider`, `table`, `ticker`, `start`     |

- A `prices` table with rows has a `SEP` or `SFP` primary identity and a
  `TICKERS` observation of the same ticker, and no other observation.
- A `validate` answer with `valid` true or with a `name` has a `TICKERS`
  observation of the requested ticker.
- An `info` answer with `marketCap` or `sharesOutstanding` has an `SF1`
  observation of the requested ticker.

## Problems in the host log

The `Problem` description says that the host keeps the text of a problem in
its server log. The host logs only the operation, the plug-in id, the code and
the HTTP status. It does not log `title` or `detail`, because a plug-in can put
private data, such as an account id or a name, in that text. A plug-in that
needs a log of the cause writes it to its own log, without private data.

## Trust

A plug-in runs with the rights of the user. The bearer token and the loopback
interface control the session. They are not a sandbox. The owner confirms
each registry entry on a terminal before the host starts it.

The host passes the proxy and CA variables of its environment to a
market-data plug-in that it starts. A proxy value with credentials stops the
start.

## Artifact

A release asset is `<id>-<version>-<target>.tar.gz`. The targets are
`aarch64-apple-darwin` and `x86_64-unknown-linux-gnu`. The archive members are
relative to the version directory:

- `plugin.json` (schema `PluginJson` of the runtime contract).
- The OpenAPI files that the plug-in implements.
- The payload, for example a PyInstaller one-folder build.
- `SHA256SUMS`.

`SHA256SUMS` lists each file and each link of the version directory, except
itself, in byte order of the path. A file line is the lowercase SHA-256, two
spaces and the relative path. A link line is `link:`, the link target, two
spaces and the relative path. A link must stay inside the version directory.
The file ends with a newline. The registry stores the SHA-256 of
`SHA256SUMS` as `inventory_sha256`.

## Registry entry hash

`entry_sha256` is the SHA-256 of the canonical JSON of the registry entry
without `confirmed`. The canonical JSON sorts the keys and uses the separators
`,` and `:` with no spaces. It escapes each character that is not ASCII.
