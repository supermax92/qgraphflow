<div align="center">

<h1><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/qgraphflow-lockup-dark.svg"><img src="docs/images/brand/qgraphflow-lockup-light.svg" alt="QGraphFlow" height="64"></picture></h1>

### Turn complex code into diagrams you can explore.

Follow the path. Inspect the evidence. Share one offline file.

<sub>💡 Inspired by <a href="https://github.com/Cocoon-AI/architecture-diagram-generator">Cocoon-AI/architecture-diagram-generator</a> — thanks to the original author for the idea.</sub>

[中文](README.md) · [English](README.en.md)

[Live demo](https://supermax92.github.io/qgraphflow/) · [Getting started](#getting-started) · [Client installation](#installation-guide) · [Report an issue](https://github.com/supermax92/qgraphflow/issues) · [MIT](LICENSE)

</div>

![Jeepay multi-view interaction demo: component relationship architecture, sequence and ER diagrams](https://github.com/supermax92/qgraphflow/releases/download/showcase-v3/jeepay.en.hero.gif)

Real Jeepay source: component names stay readable with the whole diagram on screen, each card opens on its source line, and one file switches between component relationship architecture, sequence and ER diagrams. [Watch the MP4](https://github.com/supermax92/qgraphflow/releases/download/showcase-v3/jeepay.en.hero.mp4)

*Nine diagram types: component relationship architecture, flowchart, sequence, ER, deployment, class, state, use case and data flow.*

QGraphFlow turns source code, schemas, configuration and requirements into interactive software diagrams, with evidence you can inspect and an offline HTML file you can share.

**What sets it apart:** nine diagram types from one skill, an evidence kind on every relationship and the source line behind each code-backed one, automatic layout, editing in the page, and no network requests from the plugin scripts or the Viewer itself.

![Code changes marked on the diagram: the added component framed in green, the renamed call in blue, this update listed on the right](https://github.com/supermax92/qgraphflow/releases/download/showcase-v3/jeepay.en.changes.gif)

When the code changes, the diagram shows what changed: `generate --compare` checks against the previous version, marks added, changed and removed elements on the diagram and lists them under "This update", each with its source. The earlier version in this demo is fictional, made to show all three marks. [Try it online](https://supermax92.github.io/qgraphflow/jeepay/changes/en/) · [Watch the MP4](https://github.com/supermax92/qgraphflow/releases/download/showcase-v3/jeepay.en.changes.mp4)

```bash
npx skills add supermax92/qgraphflow
```

One command installs the skill for Claude Code, Codex, Cursor and Qoder; the [installation guide](#installation-guide) covers the plugin installations and the other clients.

- **Explore:** search, zoom and pan; inspect responsibilities and upstream/downstream relationships.

- **Verify:** inspect nodes and edges for source files, lines, symbols and explicitly marked uncertainty.

- **Edit:** unlock the layout, change text and move elements; reset when needed.

- **Share:** open offline HTML or export the complete diagram as SVG / PNG.

The real-source [Jeepay corpus](examples/jeepay) contains all nine views used by CI and the live demo.

## Getting started

After installation, open your application project in the client and select the `q-flow` skill. These examples use Claude Code's `/q-flow`; in Codex, use the `$q-flow` or `$qgraphflow:q-flow` entry actually provided by your client. Not installed yet? Read the [installation guide](#installation-guide) first.

### 1. Empty input: Not sure where to start

Invoke the skill without adding a request:

```text
/q-flow
```

The skill guides you to choose the part to analyze and the question the diagram should answer. Drawing starts once the necessary information is clear.

### 2. Ask about capabilities: Learn what it can draw

```text
/q-flow What types of diagrams can you draw? What questions does each type answer? I have just taken over a project; introduce your capabilities and suggest a starting point.
```

Learn what the nine diagram types are for, then decide whether to explore project structure, call order, data relationships or something else.

### 3. Vague input: Only a general goal

```text
/q-flow Help me draw this project. I want to understand it as quickly as possible.
```

You do not need to specify a diagram type first. The skill selects a suitable view based on the project and your goal, and asks follow-up questions when necessary information is missing.

### 4. Precise input: Define the scope and request drawing details

Replace the business names and steps below with flows that actually exist in your project:

```text
/q-flow Analyze the order creation flow in the current project and generate a sequence diagram in Chinese.
Cover the request entry point, pricing, stock reservation, payment authorization and order persistence.
Retain the synchronous calls, asynchronous messages, paired returns, activation bars, conditional branches, retries and failure compensation that actually exist in the source. Do not omit details for brevity.
Mark the source files and line numbers for components and calls, and save the result to docs/qgraphflow/order-sequence/.
```

State the subject, question, level of detail and output location clearly to start directly. The diagram retains only facts supported by evidence.

### 5. Refine further: Expand part of the previous diagram

After the result is generated, continue in the same conversation:

```text
/q-flow Expand the stock reservation step in the previous sequence diagram into a separate flowchart in Chinese.
Show all branches for stock validation, successful reservation, retryable failures, the retry limit and stock release. Follow the source code and add no steps absent from it.
```

Start with the overall picture, then explore one step in depth. You can also request more detail in an existing diagram or verify its relationships.

## Installation guide

You need Node.js 22 or later and a plugin-capable client with model access configured.

### Quick install

```bash
npx skills add supermax92/qgraphflow
```

Tested with `skills` 1.7.0 for Claude Code, Codex, Cursor and Qoder. It asks which clients to install to; `-a claude-code` names one, and `-g` installs for your user instead of the current project. The skill installs as `q-flow`, without the `qgraphflow:` prefix of the plugin installations below.

To install it as a plugin instead, follow the steps below. [Qoder Desktop](#qoder-desktop) users can install from the marketplace and skip step 1.

### 1. Download the plugin

Get the plugin from npmjs.com; no account, login or token is needed. Create a separate directory outside your application project:

```bash
mkdir qgraphflow-install
cd qgraphflow-install
npm install qgraphflow --ignore-scripts
cd node_modules/qgraphflow
```

You are now in the plugin root. **Downloading through npm does not automatically install the plugin in your client;** continue with step 2. The package also provides the `qgraphflow` command used in [Keep diagrams in sync with code](#keep-diagrams-in-sync-with-code).

Run the following terminal commands from **the plugin root containing `skills/`**.

### 2. Install in your client

#### Codex App / CLI

Codex CLI must be installed and available in your terminal:

```bash
codex plugin marketplace add .
codex plugin add qgraphflow@supermax92
```

Start a new session, type `$`, and select `qgraphflow:q-flow`.

#### Claude Code

```bash
claude plugin marketplace add ./
claude plugin install qgraphflow@supermax92 --scope user
```

Start a new session and enter `/q-flow` (or the fully qualified `/qgraphflow:q-flow`).

#### Qoder CLI

```bash
qodercli plugins install .
```

Start a new session and select `q-flow`.

#### Qoder Desktop

**Recommended:** Open **Settings → Plugins → Marketplace**, search for **QGraphFlow** or **代码图谱可视化**, and install the plugin. Start a new session and select `q-flow`.

For local installation, complete step 1, then open **Settings → Plugins → Custom → Import** and import the complete plugin root directory. Start a new session and select `q-flow`.

#### Cursor

Copy everything in the plugin root, including hidden files, into:

```text
~/.cursor/plugins/local/qgraphflow/
```

Confirm that `.cursor-plugin/plugin.json` exists there, reload the window, and find `q-flow` in **Customize**. Back up any previous version first; do not mix old and new files.

### 3. Start using it

Open your application project in the client, start a new session and select the skill. Describe your request using the [Getting started](#getting-started) examples. Open the generated HTML in your browser.

Building it yourself? See the [source build instructions](https://github.com/supermax92/qgraphflow/blob/main/docs/distribution.md#prepare-locally).

## Quick usage

These examples use `$qgraphflow:q-flow` in Codex. If your client shows `$q-flow`, select that entry instead. For other clients, use the skill entry described above.

**Not sure where to begin?** Invoke the skill and choose the subject and question when prompted.

```text
$qgraphflow:q-flow
```

**Already have a goal?** Say which part to draw and what you want to understand. You do not need to choose a diagram type first.

### Example 1: Understand the architecture

```text
$qgraphflow:q-flow Analyze the current project and generate an architecture diagram in Chinese, showing the responsibilities of the main modules, dependencies and system boundaries.
```

Useful when joining a project and learning its overall structure.

### Example 2: Trace a business flow

```text
$qgraphflow:q-flow Analyze order creation and generate a sequence diagram in Chinese, showing the call order for pricing, stock reservation, payment and order persistence, and mark failure branches.
```

Replace order creation and its steps with your project's actual flow. Continue in the same conversation:

```text
$qgraphflow:q-flow Expand the stock reservation step in the previous diagram into a separate flowchart in Chinese, showing success and failure handling.
```

Results go under `docs/qgraphflow/` by default. Open `index.html` to explore, edit and export; `graph.json` retains the graph data. Each view is also written as an SVG (`diagram.svg`, or `diagram-<n>-<type>.svg` for several views) that you can embed as an image in a README, pull request or wiki.

After editing in the page, **More → Save changes** in Chrome or Edge rewrites the page, `graph.json` and the SVGs in place once you pick the diagram's folder. Other browsers save `graph.json` only: put it in the folder and regenerate the page and SVGs with `npx -y qgraphflow generate docs/qgraphflow/<name>/graph.json docs/qgraphflow/<name> --layout preserve --force`.

<details>
<summary>Run the nine-view Jeepay source example</summary>

Select your Jeepay source checkout to verify the evidence:

```bash
export JEEPAY_REPO_ROOT="<local Jeepay repository root>"
node skills/q-flow/scripts/validate-graph.mjs examples/jeepay/collection.graph.json --input-only --repo-root "$JEEPAY_REPO_ROOT"
node skills/q-flow/scripts/generate-viewer.mjs examples/jeepay/collection.graph.json output/jeepay --repo-root "$JEEPAY_REPO_ROOT"
```

Open `output/jeepay/index.html`; its nine SVGs are in the same directory. See the [corpus README](examples/jeepay) for the source revision and refresh procedure.

</details>

## Keep diagrams in sync with code

A diagram generated with a repository root records where each component is defined, the line behind each code-backed relationship (a call, a foreign key) and a fingerprint of every file it points into. Validating it with `--repo-root` lets lines that only moved pass and fails when the code behind the diagram changed: a recorded line was rewritten, a call was removed, new code touches a drawn component that no relationship covers, or a name the diagram uses is gone. The error shows the old and new code and names the elements and text to update. Add this job to your CI; it needs no build, login or token, and full history (`fetch-depth: 0`) lets it compare against those fingerprints:

```yaml
name: Diagrams
on: [push, pull_request]
jobs:
  diagrams:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v7
        with:
          node-version: '22'
      - run: |
          for graph in docs/qgraphflow/*/graph.json; do
            npx -y qgraphflow validate "$graph" --input-only --repo-root . || { echo "::error file=$graph::$graph failed validation"; failed=1; }
          done
          exit ${failed:-0}
```

To see the impact on the pull request, add `--changes changes.md` to the validate line and post the file when it fails, for example `gh pr comment "$PR" --body-file changes.md` (needs `pull-requests: write`). It lists, per view, the elements each change touches, the file and line, and the old and new code. The page regenerated after `--fix` also marks those elements and lists the changes beside the key points.

When it fails, ask the skill to refresh that diagram:

```text
$qgraphflow:q-flow CI says docs/qgraphflow/order-sequence is out of date. Refresh it.
```

The skill realigns every anchor, lists each change in the graph's `meta.sourceDrift`, updates only the elements those items name and regenerates the page and SVGs with your edited positions and text kept. It does not redraw the diagram.

Add `--compare HEAD` when regenerating to see what a refresh changed: the page colors added and changed elements, lists removed ones beside the key points, and leaves `graph.json` untouched.

### Optionally verify direct Java calls

Add a `claim` to an architecture `call` or sequence `sync` edge with `source`, `code` or `test` evidence. In Jeepay, `unifiedOrder` has three parameters and passes three arguments to `pay`. The edge's `site` locates the call. The nodes' `source` anchors identify the two types.

```json
{ "claim": { "kind": "java.call", "caller": "unifiedOrder", "callerArity": 3, "method": "pay", "arity": 3 } }
```

```bash
node bin/qgraphflow.mjs validate graph.json --input-only --repo-root . --verify-calls --verbose
node bin/qgraphflow.mjs generate graph.json output/page --repo-root . --verify-calls
```

Put a full JDK 17 or 21 on `PATH`. Only requested checks with usable claims parse the local source snapshot as Java 17. The project is never built or run. `matched` means the caller, method names, arities and explicit type of a local variable in the same block agree with the target's direct declaration. This cannot establish overload resolution, injected instances or runtime behavior. `test` evidence covers test code only.

Check `counts.declared` and `assessed` in `claimVerification` first. Undeclared edges have no verdict. `conflict` indicates a contradiction, `unresolved` means insufficient evidence, `stale` indicates pending source changes and `skipped` covers a missing JDK or repository root. `--verbose` adds relative paths, lines and file digests. Results appear only in the CLI receipt. These statuses alone keep exit code 0. Invalid claims, invalid anchors and existing drift errors still fail their usual checks.

### Compare the impact of two committed revisions

```bash
qgraphflow impact --repo-root . --base main --head HEAD \
  --graph docs/qgraphflow/order/graph.json --output output/order-impact
```

The comparison starts at the unique merge base by default. Use `--comparison direct` to compare the two commits directly. Repeat `--graph` for committed repository-relative paths or omit it for file-only analysis. Staged and uncommitted changes are outside the comparison.

Read `impact.md` and `impact.json` in a new directory. Check `coverage.status` and `gaps` first. A direct hit requires a matching file fingerprint on the same side. Flowchart paths are candidates for review. Missing diagrams, unverified anchors, unmapped changes and budget limits produce partial coverage. Report creation exits 0. Usage, history and write errors exit 2. The command never refreshes diagrams, runs business tests or posts PR comments.

Add `--java` to check new Java guards. Repeat `--java-file src/Entry.java` to include other entry points. Only selected files are analyzed. Conditional throws, subsequent calls, potential callers and matching conditions have evidence IDs. Without a JDK the Git results are still available.

For human or model feedback, save `{"runId":"original report ID","items":[{"kind":"question","text":"Do other entries check this?","refs":["E1"]}]}`. Repeat the same comparison and scan scope with `--review notes.json` and a new output directory. Only the structure and references are checked. Advice cannot change facts or gates. Stale or invalid notes are rejected with exit 1 and the machine report is retained.

### Hand off a selection from the diagram

Use **Add to task** in node or edge details. You can include elements from other views and reorder them. Enter an intent, confirm edits and download `selection.json`. The draft includes the accepted graph digest, selections, context and omissions. It grants no write permissions and includes no source excerpts. If you edited the diagram, save the corresponding graph too.

### Review a coding task locally

The maintainer provides a policy such as `{"schema":"qgf.policy/1","codePaths":["src/Order.java"]}` in `policy.json`. Use exact repository paths. Only committed changes between the starting and reviewed revisions are covered. Uncommitted changes are outside this scope.

```bash
qgraphflow task prepare --repo-root . --base "$START" --graph graph.json \
  --selection selection.json --policy policy.json --out "$TASK"
qgraphflow task review --task "$TASK" --head "$HEAD" --response response-1.json
```

Only the maintainer should have write access to `$TASK`. Share `exchange/task-1.json` and approved business context with the coding assistant. Keep the private directory local. Responses use `qgf.response/1` with the original task digest, reasons and evidence IDs. `requestContext` and `requestScope` need human review. `noChange` offers no graph edit. A maintainer can run `task grant` to freeze the reviewed commit and allow one `setLabel` proposal with `propose` on a new task. The coding host must enforce filesystem permissions separately.

After reviewing a request, the maintainer may freeze the code and authorize just one label. This example targets the Jeepay `pay` node. The second response must cite the new task digest.

```bash
qgraphflow task grant --task "$TASK" --head "$HEAD" --request 1 \
  --view jeepay-flowchart --kind node --id pay --field label --freeze-code
qgraphflow task review --task "$TASK" --head "$HEAD" --response response-2.json \
  --preview "$TASK/review/preview"
```

`--preview` writes the candidate and `receipt.json` in a new directory. Bind the original graph to the starting commit or matching source fingerprints. Supported cases include a label-only proposal, reversible blank-line shifts and verified Java local receiver renames. Unresolved edits block generation. A person reviews the candidate. The original diagram stays untouched.

## What each of the nine diagram types answers

| View · PNG | Main question | Example scope |
| --- | --- | --- |
| Component relationship architecture | Which responsibility boundaries collaborate in the system? | Channels, transaction orchestration, pricing, risk, stock, payment, orders, events and fulfillment |
| Flowchart | How does each decision point branch and converge? | Stock shortage, risk rejection, compensation for payment failure and successful commit |
| Sequence | In what order does a request make calls and receive returns? | Successful checkout main flow and asynchronous OrderPaid |
| ER | How does core data relate? | Cart, orders, items, payments, stock reservations and parcels |
| Deployment | Where are runtime units placed and how are they connected? | Edge, Kubernetes, data services, payment and warehouse/logistics networks |
| Class | How do domain objects and code contracts depend on each other? | Checkout application service, Order and four ports |
| State | Which events and guards advance an order? | Payment, fulfillment, cancellation, refund and closure |
| Use case | What capabilities does each actor have? | Buyer, merchant, warehouse and customer support |
| Data flow | What transformations and stores do data assets pass through? | Cart, transaction decisions, order events, warehouse/logistics and delivery receipts |

This is a concept model demonstrating QGraphFlow, not a particular e-commerce repository. The example `graph.json` invents no source paths and marks relationship evidence as `inference`. Real project diagrams need traceable source, DDL, configuration, tests and accepted requirements.

## Develop and contribute

```bash
npm ci --prefix skills/q-flow/assets/viewer
npm run build --prefix skills/q-flow/assets/viewer
node --test tests/*.test.mjs skills/q-flow/scripts/*.test.mjs
```

Development needs Node.js 22 or later, npm, tar, zip and unzip. Include a minimal redacted graph, client/browser versions and reproduction steps in issue reports.

Reference documentation (English): [Evidence sources](skills/q-flow/references/evidence-sources.md) · [Graph data format](skills/q-flow/references/graph-schema.md) · [Guided intake](skills/q-flow/references/guided-intake.md) · [Viewer development and acceptance](skills/q-flow/references/viewer-development.md) · [Visual conventions](skills/q-flow/references/visual-contract.md)

## License and attribution

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

QGraphFlow is an independent MIT-licensed project. The scenarios in this document are conceptual examples and do not represent any real company's production architecture.
