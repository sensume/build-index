# sensume/build-index

A GitHub Action that builds the doc index of a [Sensume](https://github.com/sensume) data repository.

A Sensume data repo keeps each doc as `documents/<id>.md` plus an issue (the issue holds the doc's title, tags and
dates). Reading the list of docs through the GitHub API costs quota; this Action writes `index.json` and
`index-<n>.json` at the root of the repo instead, so anyone, signed in or not, can read the list through
`raw.githubusercontent.com` with no limit.

## Use it

Add `.github/workflows/build-index.yml` to the data repository:

```yaml
name: build-index

on:
  issues:
    types: [opened, edited, closed, reopened, deleted, labeled, unlabeled]
  label:
    types: [created, edited, deleted]
  workflow_dispatch:
  schedule:
    - cron: '17 3 * * *' # nightly, in case an event was missed

# one run at a time; a newer event waits for the running one, then rebuilds from the then-current issues
concurrency:
  group: build-index
  cancel-in-progress: false

permissions:
  contents: write
  issues: read

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: sensume/build-index@v1
```

No secret is needed: the workflow's own `github.token` is used. Run it once by hand (Actions tab, build-index, Run
workflow) to create the first index.

## Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `shard-size` | 100 | Docs per `index-<n>.json` file |
| `force` | `false` | Allow the index to shrink by more than half (the guard refuses by default, so a wrong repo or a broken answer cannot wipe a good index) |
| `token` | `github.token` | Token that can read issues and labels |
| `commit` | `true` | `false` builds the files only, without commit and push |

Only files that changed are written, so a run with no change makes no commit. Pull requests are ignored; closed
issues stay in the index marked as deleted.

## Run it yourself

Node 22.18 or newer runs the script as it is:

```
GITHUB_TOKEN=... node scripts/build-index.ts <owner/repo> <out dir> [shard size] [--force]
```

## Source

`scripts/build-index.ts` and the three files it imports (`src/cache/index-file.ts`, `src/cache/doc-meta.ts`,
`src/lib/logger.ts`) are copies from the Sensume app repository, which keeps the originals and the tests; do not edit
them here. The file format is the one the Sensume app reads.
