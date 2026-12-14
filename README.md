<div align="center">

<h1><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/qgraphflow-lockup-dark.svg"><img src="docs/images/brand/qgraphflow-lockup-light.svg" alt="QGraphFlow" height="64"></picture></h1>

### 把复杂代码，变成可以探索的图。

跟随路径，查看证据，用一个离线文件分享。

<sub>💡 灵感来自 <a href="https://github.com/Cocoon-AI/architecture-diagram-generator">Cocoon-AI/architecture-diagram-generator</a>，感谢原作者的启发。</sub>

[中文](README.md) · [English](README.en.md)

[在线演示](https://supermax92.github.io/qgraphflow/) · [快速入门](#快速入门) · [客户端安装](#安装指南) · [反馈问题](https://github.com/supermax92/qgraphflow/issues) · [MIT](LICENSE)

</div>

![Jeepay 多视图交互演示：组件关系架构图、时序图与 ER 图](https://github.com/supermax92/qgraphflow/releases/download/showcase-v3/jeepay.zh-CN.hero.gif)

以 Jeepay 真实源码为例：整图缩小后仍能读出组件名，点开卡片就是对应的源码行，同一个文件里切换组件关系、时序与 ER 图。[观看 MP4](https://github.com/supermax92/qgraphflow/releases/download/showcase-v3/jeepay.zh-CN.hero.mp4)

*支持九类图：【组件关系架构图、流程图、时序图、ER 图、部署图、类图、状态图、用例图、数据流图】*

QGraphFlow 从源码、数据结构、配置和需求生成交互式软件图，让关系有据可查，并将结果交付为可分享的离线 HTML。

**差异在哪：** 一个技能覆盖九类图，每条关系都标明证据类别，有代码支撑的关系还记录对应的源码行，自动布局，能直接在页面里编辑，插件脚本和 Viewer 本身不发任何网络请求。

![代码改动标到图上：新增组件带绿框，改名的调用带蓝框，右侧列出本次更新](https://github.com/supermax92/qgraphflow/releases/download/showcase-v3/jeepay.zh-CN.changes.gif)

代码变了，图上直接标出变了什么：`generate --compare` 对比上一版，把新增、改动和删除的元素标在图上，并列在右侧"本次更新"里，每一项都能点开看源码出处。演示里的上一版是虚构的，用来展示三种标记。[在线体验](https://supermax92.github.io/qgraphflow/jeepay/changes/zh-CN/) · [观看 MP4](https://github.com/supermax92/qgraphflow/releases/download/showcase-v3/jeepay.zh-CN.changes.mp4)

```bash
npx skills add supermax92/qgraphflow
```

一条命令即可为 Claude Code、Codex、Cursor 和 Qoder 装好技能；以插件方式安装和其他客户端见[安装指南](#安装指南)。

- **探索：** 搜索定位、缩放和平移画布，查看组件职责与上下游关系。

- **核验：** 从节点或连线查看详情，核对源码文件、行号、符号和明确标注的不确定性。

- **编辑：** 解锁后修改文字、移动元素；不满意时一键重置。

- **分享：** 打开离线 HTML，或将完整图导出为 SVG / PNG。

基于真实源码的 [Jeepay 语料](examples/jeepay)包含 CI 和在线演示用到的全部九个视图。

## 快速入门

安装后，在客户端打开你的业务项目，选择 `q-flow` 技能。以下以 Claude Code 的 `/q-flow` 为例；Codex 中使用客户端实际提供的 `$q-flow` 或 `$qgraphflow:q-flow` 入口。还未安装？先看[安装指南](#安装指南)。

### 1. 空白输入：不知道从哪里开始

只调用技能，不附加需求：

```text
/q-flow
```

技能会引导你选择要分析的部分，以及希望图回答的问题；必要信息明确后开始绘图。

### 2. 询问能力：先了解能画什么

```text
/q-flow 你能绘制哪些类型的图？每类图适合回答什么问题？我刚接手一个项目，请先介绍能力并建议一个起点。
```

先了解九类图的用途，再决定看项目结构、调用顺序、数据关系还是其他内容。

### 3. 模糊输入：只有一个大致目标

```text
/q-flow 帮我画一下这个项目，我想尽快看懂它。
```

不用先指定图类型。技能会根据项目和你的目标确定合适的视图，缺少必要信息时再追问。

### 4. 精准输入：明确范围并要求绘制细节

将下面的业务名称和步骤替换成项目中实际存在的流程：

```text
/q-flow 分析当前项目的订单创建流程，生成中文时序图。
覆盖请求入口、价格计算、库存预占、支付授权和订单落库。
保留源码中实际存在的同步调用、异步消息、成对返回、激活条、条件分支、重试和失败补偿，不要为了简洁省略细节。
标明组件与调用的源码文件和行号，将结果保存到 docs/qgraphflow/order-sequence/。
```

把对象、问题、详细程度和输出位置说清楚，就能直接开始；图中只保留有证据支持的事实。

### 5. 继续细化：展开上一张图的局部

在生成结果后，于同一对话中继续：

```text
/q-flow 展开上一张时序图中的库存预占步骤，单独生成中文流程图。
完整展示库存校验、预占成功、可重试失败、重试上限和释放库存的分支，以源码为准，不添加代码中没有的步骤。
```

先看整体，再深入一个步骤；也可以继续要求补充已有图的细节或核验其中的关系。

## 安装指南

准备 Node.js 22 及以上版本，以及已配置好模型访问、支持插件功能的客户端。

### 快速安装

```bash
npx skills add supermax92/qgraphflow
```

已用 `skills` 1.7.0 在 Claude Code、Codex、Cursor 和 Qoder 上实测。命令会询问装到哪些客户端；`-a claude-code` 可直接指定，`-g` 改为装到当前用户而不是当前项目。这样装上的技能名是 `q-flow`，不带下文插件安装方式里的 `qgraphflow:` 前缀。

如需以插件方式安装，按以下步骤操作。[Qoder Desktop](#qoder-desktop) 可直接从插件商城安装，跳过第 1 步。

### 1. 下载插件

从 npmjs.com 获取插件，无需账号、登录或令牌。在业务项目之外创建独立目录：

```bash
mkdir qgraphflow-install
cd qgraphflow-install
npm install qgraphflow --ignore-scripts
cd node_modules/qgraphflow
```

此时已进入插件根目录。**npm 下载不会自动完成客户端安装**，请继续第 2 步。这个包还提供 `qgraphflow` 命令，[让图和代码保持同步](#让图和代码保持同步)一节会用到。

以下终端命令均在**包含 `skills/` 的插件根目录**执行。

### 2. 选择客户端安装

#### Codex App / CLI

终端需已安装 Codex CLI：

```bash
codex plugin marketplace add .
codex plugin add qgraphflow@supermax92
```

新建会话，输入 `$`，选择 `qgraphflow:q-flow`。

#### Claude Code

```bash
claude plugin marketplace add ./
claude plugin install qgraphflow@supermax92 --scope user
```

新建会话，输入 `/q-flow`（或完整名称 `/qgraphflow:q-flow`）。

#### Qoder CLI

```bash
qodercli plugins install .
```

新建会话，选择 `q-flow`。

#### Qoder Desktop

**推荐：**打开 **Settings → Plugins → Marketplace**，搜索 **QGraphFlow** 或 **代码图谱可视化**，安装插件。新建会话，选择 `q-flow`。

如需本地安装，先完成第 1 步，再打开 **Settings → Plugins → Custom → Import**，导入完整的插件根目录。新建会话，选择 `q-flow`。

#### Cursor

将插件根目录中的全部内容（含隐藏文件）复制到：

```text
~/.cursor/plugins/local/qgraphflow/
```

确认其中存在 `.cursor-plugin/plugin.json`，重新加载窗口，在 **Customize** 中找到 `q-flow`。若已有旧版本，先备份，勿混合新旧文件。

### 3. 开始使用

在客户端打开你的业务项目，新建会话并选择技能，按[快速入门](#快速入门)中的示例描述需求。生成后，用浏览器打开输出的 HTML。

需要自行构建？参见[源码构建说明](https://github.com/supermax92/qgraphflow/blob/main/docs/distribution.md#prepare-locally)。

## 快速使用

以下以 Codex 的 `$qgraphflow:q-flow` 入口为例；如果客户端显示 `$q-flow`，请选择它实际提供的入口。其他客户端使用上方对应的技能入口。

**不知道从哪里开始？** 直接调用，按提示选择要分析的部分和想了解的问题。

```text
$qgraphflow:q-flow
```

**目标已经明确？** 一句话说明“画哪个部分＋想看什么”，无需先选择图类型。

### 示例一：看懂项目架构

```text
$qgraphflow:q-flow 分析当前项目，生成中文架构图，展示主要模块的职责、依赖关系和系统边界。
```

适合初次接触项目，先了解整体结构。

### 示例二：追踪业务调用

```text
$qgraphflow:q-flow 分析订单创建流程，生成中文时序图，展示价格计算、库存预占、支付和订单落库的调用顺序，并标明失败分支。
```

将“订单创建”及相关步骤替换成项目中的实际业务流程。看完后，在同一对话中继续追问：

```text
$qgraphflow:q-flow 展开上一张图中的库存预占步骤，单独生成中文流程图，展示成功与失败的处理流程。
```

结果默认保存在 `docs/qgraphflow/` 下：打开 `index.html` 即可交互查看、编辑和导出，`graph.json` 保留图数据。每个视图还会写出一份 SVG（`diagram.svg`，多视图时为 `diagram-<n>-<type>.svg`），可以直接作为图片嵌进 README、PR 或 Wiki。

在页面里编辑后，用 Chrome 或 Edge 执行「更多 → 保存修改」并选一次图所在的文件夹，即可原地重写页面、`graph.json` 和 SVG。其他浏览器只能保存 `graph.json`：把它放回该文件夹，再用 `npx -y qgraphflow generate docs/qgraphflow/<name>/graph.json docs/qgraphflow/<name> --layout preserve --force` 重新生成页面和 SVG。

<details>
<summary>运行基于 Jeepay 源码的九视图示例</summary>

指定本机的 Jeepay 源码目录来核验证据：

```bash
export JEEPAY_REPO_ROOT="<local Jeepay repository root>"
node skills/q-flow/scripts/validate-graph.mjs examples/jeepay/collection.graph.json --input-only --repo-root "$JEEPAY_REPO_ROOT"
node skills/q-flow/scripts/generate-viewer.mjs examples/jeepay/collection.graph.json output/jeepay --repo-root "$JEEPAY_REPO_ROOT"
```

打开 `output/jeepay/index.html`，九个 SVG 在同一目录。源码版本和刷新步骤见[语料 README](examples/jeepay)。

</details>

## 让图和代码保持同步

带仓库根目录生成的图会记下每个组件定义在哪里、每条有代码支撑的关系所在的那一行（调用、外键等），以及它指向的每个文件的内容指纹。用 `--repo-root` 校验时，只是挪了位置的行会自动对上、照常通过；只有图背后的代码真的变了才会失败：记录的那一行被改写、某个调用被删掉、新代码碰到了图里画的组件却没有对应的关系，或者图里用到的名字已经不存在。错误里会给出改动前后的代码，并指出要更新的元素和文字。把下面这个任务加进 CI，不需要构建、登录或令牌；拉取完整历史（`fetch-depth: 0`）才能和这些指纹比对：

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

想在 PR 里直接看到受影响的地方，就在 validate 那一行加上 `--changes changes.md`，失败时把这个文件贴成评论，例如 `gh pr comment "$PR" --body-file changes.md`（需要 `pull-requests: write` 权限）。它按视图列出每处改动碰到的元素、文件和行号，以及改动前后的代码。执行 `--fix` 后重新生成的页面也会标出这些元素，并在要点旁列出这些改动。

失败后，让技能刷新这张图：

```text
$qgraphflow:q-flow CI 提示 docs/qgraphflow/order-sequence 的图过时了，刷新一下。
```

技能会把所有锚点对齐到当前代码，把每处改动列进图的 `meta.sourceDrift`，只更新这些条目指出的元素，再保留你调整过的位置和文字，重新生成页面和 SVG；不会重画整张图。

重新生成时加上 `--compare HEAD`，就能看出这次刷新改了什么：页面把新增和改动的元素着色，在要点旁列出删掉的元素，`graph.json` 不受影响。

### 可选核验 Java 直接调用

在架构图的 `call` 边或时序图的 `sync` 边上，若 `evidence` 是 `source`、`code` 或 `test`，可以添加下面的 `claim`。例如 Jeepay 的 `unifiedOrder` 有三个形参，调用 `pay` 时传入三个实参。调用位置取自边的 `site`，两端类型取自节点的 `source`。

```json
{ "claim": { "kind": "java.call", "caller": "unifiedOrder", "callerArity": 3, "method": "pay", "arity": 3 } }
```

```bash
node bin/qgraphflow.mjs validate graph.json --input-only --repo-root . --verify-calls --verbose
node bin/qgraphflow.mjs generate graph.json output/page --repo-root . --verify-calls
```

把完整的 JDK 17 或 21 放在 `PATH` 中。只有开启核验且有可查声明时，才会在本机按 Java 17 语法解析源码快照。不会构建或运行被画项目。`matched` 表示调用方、方法名和参数个数、同一语句块内显式声明的局部变量类型与目标直接声明一致。它无法确认重载选择、依赖注入实例或运行时链路。`test` 仅证明测试代码中的调用。

在命令返回的 `claimVerification` 里先看 `counts.declared` 和 `assessed`。未声明的边不参与判定。`conflict` 表示有明确矛盾，`unresolved` 表示信息不足，`stale` 表示有待处理的源码变化，缺少 JDK 或仓库根目录时为 `skipped`。`--verbose` 提供相对路径、行号和文件摘要。报告只出现在命令回执中，单凭这些状态不会改变成功退出码 0。非法声明、无效锚点和原有漂移错误仍按原规则失败。

### 对比两个已提交版本的业务影响

```bash
qgraphflow impact --repo-root . --base main --head HEAD \
  --graph docs/qgraphflow/order/graph.json --output output/order-impact
```

默认从唯一共同祖先比较到 head。指定 `--comparison direct` 可以直接比较两个版本。`--graph` 是仓库内已提交的相对路径，可重复指定。省略时只报告文件变化。暂存区和未提交修改不参与分析。

在新目录查看 `impact.md` 与 `impact.json`。先核对 `coverage.status` 和 `gaps`。只有锚点指纹与该侧文件匹配，才能确认区间相交。流程图路径是待核实的候选。缺图、基线不明、未映射或预算耗尽时会标明部分覆盖。成功写出报告退出 0，参数、版本或写入错误退出 2。命令不会刷新原图、代跑业务测试或发布 PR 评论。

需要进一步核对 Java 条件时加 `--java`，用重复的 `--java-file src/Entry.java` 纳入额外入口。只分析选定文件。新增的直接抛异常条件、后续调用、可能的调用方和已有同类检查均附证据编号。缺少 JDK 时保留 Git 结果。

可把人工或模型意见另存为 `{"runId":"原报告的 runId","items":[{"kind":"question","text":"其他入口也会检查吗？","refs":["E1"]}]}`。使用相同版本、图和范围，指定 `--review notes.json` 和新的输出目录。程序只校验结构和引用，意见不改变事实或门禁。过期或无效意见会被拒绝，保留机器报告并退出 1。

### 从图里交接任务

在节点或连线的详情里选择「加入任务」，可跨视图加入多个元素并调整顺序。填写任务目标，确认编辑后下载 `selection.json`。草稿包含已确认整图的摘要、选区、可读上下文和省略说明，不附加源码正文或写入权限。若修改过图，请同时保存对应的图，确保交接时版本一致。

### 在本地复核编程任务

维护者将策略写入 `policy.json`，例如 `{"schema":"qgf.policy/1","codePaths":["src/Order.java"]}`。只允许精确仓库路径。`--base` 是交接前的提交，`--head` 是收到修改后的提交。复核范围仅含两次提交间的差异，未提交的内容不在范围内。

```bash
qgraphflow task prepare --repo-root . --base "$START" --graph graph.json \
  --selection selection.json --policy policy.json --out "$TASK"
qgraphflow task review --task "$TASK" --head "$HEAD" --response response-1.json
```

把 `$TASK` 放在仅维护者可写的位置。只向编程助手交接 `exchange/task-1.json` 与已允许的业务上下文，不交接 private 目录。回复使用 `qgf.response/1`、原任务摘要、理由和证据编号。`requestContext` 与 `requestScope` 需要人工处理，`noChange` 表示未提议改图。只有维护者明确执行 `task grant` 且冻结代码后，新任务才允许用 `propose` 提议一处 `setLabel`。本地复核不能替代编程宿主的写权限隔离。

复核申请并确认只允许修改指定标签后，维护者可以冻结代码并授权。以下演示 Jeepay 的 `pay` 节点，第二轮回复必须引用新任务摘要。

```bash
qgraphflow task grant --task "$TASK" --head "$HEAD" --request 1 \
  --view jeepay-flowchart --kind node --id pay --field label --freeze-code
qgraphflow task review --task "$TASK" --head "$HEAD" --response response-2.json \
  --preview "$TASK/review/preview"
```

`--preview` 在新目录中生成候选图和 `receipt.json`。原图必须与起点提交或源码指纹对应。支持纯标签提案、可逆空行平移、可核实的 Java 局部接收者改名。其他未处理漂移会阻止生成。候选等待人工评审，正式图保持原样。

## 九类图各自回答什么

| 视图 · PNG | 主要问题 | 本示例范围 |
| --- | --- | --- |
| 组件关系架构图 | 系统由哪些责任边界协作？ | 渠道、交易编排、价格、风控、库存、支付、订单、事件与履约 |
| 流程图 | 每个决策点如何分支和收敛？ | 缺货、风控拒绝、支付失败补偿与成功提交 |
| 时序图 | 一次请求按什么顺序调用和返回？ | 成功结算主链及异步 OrderPaid |
| ER 图 | 核心数据如何关联？ | 购物车、订单、明细、支付、库存预占和包裹 |
| 部署图 | 运行单元放在哪里、怎样连接？ | 边缘、Kubernetes、数据服务、支付和仓配网络 |
| 类图 | 领域对象和代码契约怎样依赖？ | Checkout 应用服务、Order 与四个端口 |
| 状态图 | 订单受哪些事件和守卫条件推进？ | 支付、履约、取消、退款和关闭 |
| 用例图 | 每类参与者拥有哪些能力？ | 买家、商家、仓库与客服 |
| 数据流图 | 数据资产经过哪些变换和存储？ | 购物车、交易决策、订单事件、仓配和物流回执 |

这是用于展示 QGraphFlow 能力的概念模型，不对应某个电商仓库。`graph.json` 不伪造源码路径，关系证据统一标记为 `inference`；对真实项目绘图时，应改用源码、DDL、配置、测试和已接受需求中的可追溯证据。

## 开发与参与

```bash
npm ci --prefix skills/q-flow/assets/viewer
npm run build --prefix skills/q-flow/assets/viewer
node --test tests/*.test.mjs skills/q-flow/scripts/*.test.mjs
```

开发需要 Node.js 22 及以上版本、npm、tar、zip 和 unzip。反馈问题时，请附最小脱敏图数据、客户端和浏览器版本，以及复现步骤。

参考文档（英文）：[证据来源](skills/q-flow/references/evidence-sources.md) · [图数据格式](skills/q-flow/references/graph-schema.md) · [需求引导](skills/q-flow/references/guided-intake.md) · [Viewer 开发与验收](skills/q-flow/references/viewer-development.md) · [图形表达约定](skills/q-flow/references/visual-contract.md)

## 许可证与归属

[MIT](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)

QGraphFlow 是采用 MIT 许可证的独立项目。本文场景为概念示例，不代表任何真实公司的生产架构。
