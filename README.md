<h1 align="center">harness-tracer</h1>

源码仓库与 Python 发行包名为 [harness-tracer](https://github.com/mmyy1217/harness-tracer)。命令行入口为 `harness-tracer`，Python 模块为 `harness_tracer`，Skill 名为 `harness-tracer`。迁移期间，旧命令 `agent-trace` 和旧导入 `agent_tracing` 仍可使用。历史数据继续从原目录读取。

<p align="center"><strong>KernelAgent DAG White-Box Tracing, Unified Strategy+Candidate Graph, Swimlane Timeline &amp; Phase Profiling</strong></p>
<p align="center">面向任意算子优化 Agent 与 Operator Harness 的轻量、可插拔白盒链路工具 · Ascend / TileLang / CUDA / Triton 通用 · 纯 Python 3.9+ 标准库零依赖</p>
<p align="center"><a href="#配合-operator-harness-使用">配合 Operator Harness 使用</a> · <a href="#独立使用任意-agent--仓库">独立使用</a> · <a href="INSTALL.md">安装指引</a> · <a href="SKILL.md">Skill 入口</a> · <a href="docs/design.md">架构设计</a> · <a href="references/schema-and-primitives.md">原语与 Schema</a></p>

<p align="center">
  <img src="docs/assets/rmsnorm-dag-preview.png" alt="算子优化白盒探索树预览" width="100%" />
</p>
<p align="center"><sub>真实算子优化白盒轨迹预览：左侧为对称树状 DAG 与正交电路走线，右侧为可拖动宽度的白盒细节抽屉（含执行流、父子代码 Diff、耗时分布与因果血缘）。</sub></p>

`harness-tracer` 帮助算子开发者和审阅者回答五个核心问题：**一次算子优化中，Agent 尝试了什么？依据是什么？结果如何？哪些结果促成了后续分叉或转向？时间花在了哪个阶段？** 既可与 **Operator Harness**（`search@1` / `search@2` / `@4 execution-control`）零侵入联动，也可在任意裸 Agent（Codex / Claude Code / Antigravity）仓库中即插即用。

---

## 体验 TileLang Harness 白盒时间线

只看实时页面或生成报告时，按 [独立安装指引](INSTALL.md#standalone-viewer-for-harness-insight) 安装 wheel 即可。用 `harness-tracer capabilities --json` 检查当前环境是否支持 `tilelang-harness/whitebox@1` 的实时和离线模式。实时预览默认展示紧凑的性能视图。需要查看单轮测量、未完成评测或详细对比时，可导出离线报告。

在 Agent 中运行 [`$harness-tracer-example`](.agents/skills/harness-tracer-example/SKILL.md)。示例会创建一个空白工作区，在本机 CPU 上优化四位整数矩阵乘法。离线页面展示循环换序、转置、尾块失败与修复、位平面归约，以及按归约深度分派后的独立复测。命令行也可以直接运行。

```bash
python3 .agents/skills/harness-tracer-example/scripts/demo.py \
  --tilelang-harness ../tilelang-harness
```

示例需要 Python 3.10+ 和支持阶段记录的 TileLang Harness 版本。输出中的 `viewer_path` 指向离线 HTML，`cpu_diagnostic_measurements` 给出四组尺寸的本机复测结果。

如果所用版本提供 `tilelang-harness trace --live` 命令，第一次评测就会记录阶段时间。已有项目可随时打开，以下示例在算子工作区运行，将 `decode` 换为项目名。

```bash
tilelang-harness trace --project decode --whitebox > whitebox.json
harness-tracer whitebox whitebox.json --output report.html
tilelang-harness trace --project decode --live
```

独立渲染只需 JSON，无需安装生产端或复制项目目录。可用 `whitebox -` 接收标准输入，`--meta PATH` 另存面板数据。若生产端已原子更新文件，使用 `harness-tracer whitebox whitebox.json --live` 跟随。仅监听本机，忽略同代重复或过期版本。报告可能包含命令、源码和输出，分享前请检查。

旧版快照只有评测结束时间时，可显式指定本地历史目录，例如
`harness-tracer whitebox whitebox.json --live --history-dir .tilelang-harness/decode`。
每次读取新快照时，查看器会匹配同一代次、运行和评测的起止记录，并标出用例检查点。
时间条表示评测的墙钟耗时。晋升记录和诊断文件修改时间单独标点，缺失的阶段或 Agent 活动保留空白。
指定该目录也会读取匹配的项目活动和通过 SHA-256 校验的本地源码快照。报告可能包含完整源码，导出前请确认分享范围。省略该参数时不会访问项目目录。

可通过 `/#dag` 直接打开演进图，或用 `/#timeline` 打开时间线。演进图默认显示已晋升版本的源码，无可用源码时回退到最近可读版本。
没有登记策略和继承关系时，蓝色虚线连接源码相似的早期版本，供 Diff 对比。虚线不写入版本谱系，也不参与性能排名。

### 实时性能明细和硬件利用率

`harness-tracer whitebox whitebox.json --live --profile-dir /path/to/profiles` 启动后打开 `/#performance/hardware`。原有的 `/#hardware` 链接仍然有效。离线报告也支持 `--profile-dir`。每个子目录放一次单 Kernel 采集的 `PipeUtilization.csv` 或 `profile.tar.gz`，可附带 `OpBasicInfo.csv`、`Memory.csv`、`L2Cache.csv` 和同目录的 `probe.json`、`summary.json`。没有流水线 CSV 时可读取 `summary.json` 的 `active_pct` 百分数。未指定目录时只使用白盒内已有的 PMU 数据，不扫描项目或触发设备采集。

实时预览的「性能分析」在图表下方提供两张表。

- 「性能明细」每个版本和 Shape 一行。加速比取同轮候选与基线耗时比中位数的倒数。没有配对数据时使用同口径参照耗时除以当前耗时。综合加速比取各 Shape 加速比的几何平均，局部试验或覆盖不足时留空。点击表头排序，悬停 MFLOP 和 MB 查看计算过程。
- 「硬件利用率」每次采集一行，独立列出 AIC 和 AIV 的流水线、主存读写带宽和 L2 命中率。点击列名排序。悬停数值查看来源、有效块数和范围，悬停版本、Shape 或 Kernel 查看采集标识、设备和源码信息。

各流水线活跃率为有效块的 `*_ratio` 均值乘 100，有块数信息时要求覆盖完整。各流水线可能同时活跃，不能求和或直接当作 MFU。缺值和纯指令时间线保留为未采集。外部记录仅凭唯一匹配的源码 SHA-256 标注版本，不参与评测或排名。实时模式也会刷新晚于评测到达的采集记录。

### 复用 Roofline 的计算量和流量说明

在坐标说明或预算表中悬停或用 Tab 聚焦带点线的 MFLOP 和 MB 数值，按 Esc 关闭说明。1 MFLOP = 1,000,000 FLOP，1 MB = 1,000,000 B。

其他任务可在白盒 Roofline 点的 `response.result.input_evidence` 中为 `ops` 和 `bytes_moved` 提供说明。下面是 M=4、N=5、K=6 的 BF16 GEMM 示例，假设 A、B 各读一次，C 写一次。

```json
{
  "inputs": {"ops": 240, "bytes_moved": 148},
  "input_evidence": {
    "ops": {
      "formula": "2MNK",
      "terms": [{"label": "GEMM", "factors": [2, 4, 5, 6]}]
    },
    "bytes_moved": {
      "kind": "estimated",
      "formula": "2 × (MK + KN + MN)",
      "terms": [
        {"label": "读 A", "factors": [4, 6, 2]},
        {"label": "读 B", "factors": [6, 5, 2]},
        {"label": "写 C", "factors": [4, 5, 2]}
      ],
      "note": "未计缓存失效造成的重复读取"
    }
  }
}
```

`formula`、`scope`、`substitution`、`note` 和 `source` 均按纯文本展示。每个分项有名称 `label` 和非负整数因子 `factors`，也可直接给出以 FLOP 或 B 为单位的整数 `value`。查看器逐项相乘再求和，只有合计与输入总量完全一致才展示拆解。公式文本不会被执行，校验只覆盖数值分项。

若导出器只保留模型的数值和来源，可将含 `terms` 的同一份 `input_evidence` 放在白盒 `case.shape` 中，用于同一用例的多个版本。查看器也兼容 `result.byte_breakdown` 或 `inputs.layer_bytes` 的分项映射。缺少依据时只做单位换算。旧版 KDA H12 记录仅在项目、来源、长度及总量符合已知模型时补充估算公式。

### 实时预览与离线分析

仅安装复盘技能时，在算子工作区用以下命令生成报告。将脚本路径替换为宿主实际安装位置。

```sh
review=.agents/skills/harness-insight/scripts/insight.py
python3 -I "$review" --project decode --live
python3 -I "$review" --project decode --whitebox | harness-tracer whitebox - --output report.html
```

实时预览时打开终端输出的本机网址，浏览器自动跟随快照，Ctrl+C 结束。离线 HTML 固定在生成时的状态。演进图按版本排列。

离线报告的「性能分析」中，四个视图共享分组和 Shape 筛选。版本演进、Roofline 和资源分解可按单次评测勾选轮次。已有确认标注时可选「仅确认轮」。历史用途已知时可以在复盘命令中重复添加 `--role EVAL_ID=confirmation`。运行名不作为用途证据。评测记录保留原始测量。候选详情中的「Roofline」直接定位到当前 C，保留可比的参照版。离线链接可在 HTML 路径后附加下表中的片段。

| 视图 | 链接片段 | 读法 |
| --- | --- | --- |
| 评测记录 | `#performance/matrix` | 每次评测一行。点击候选回到演进图。筛选用例后不重算整组排名。 |
| 版本演进 | `#performance/trend` | 分开查看不同基线代次、计时方式和评测资格。每个 C 按用例取各轮配对比或各轮延迟中位数的中位数。逐项最佳可能来自不同 C，不能替代晋升记录。 |
| Roofline | `#performance/roof` | 在双对数图、版本轨迹和逐项延迟之间切换。拖框放大，双击还原，单击锁定。密集处可从「邻近点」选择。 |
| 资源分解 | `#performance/resources` | 默认由运算量、流量与峰值推算计算和访存预算。模型下界取各项预算的最大值。BWU 和 MFU 表示相对吞吐率，不能单凭比例判定实际瓶颈。 |

页面只读取现有 JSON。它不会启动测量、采集 PMU 或填充缺失的硬件常量。独立分析只有明确绑定评测与用例时才关联到 C。含设备任务的报告可从 `#performance/roof/kernel` 打开。目录上限、校准上限、设备任务和整次调用分别展示。

**Roofline 的输入**　直接使用 Harness 已有的独立调用或 `metrics.roofline`。输入读取 `arguments` 或 `result.inputs` 中的 `ops`、`bytes_moved` 和 `duration_ms`，上限读取 `result.peak_gflops`、`result.memory_bandwidth_gbps`。自定义离线分析可以在导出副本的 `result` 中补充以下可选字段，注明来源并保留原记录。

| 信息 | 字段与读法 |
| --- | --- |
| 对照范围 | `timing_scope` 区分计时窗口。`dimensions` 可含 `layout`、`mode`、`batch`。外部数据需明确 `comparison_id`、`case` 和 `series` 才能跨行比较。`series` 含 `id`、`label`、`order`、`source` 与 `role`。可选角色为 `baseline`、`version`、`current`、`best`、`target`。逐项最佳与目标不参与版本胜率。 |
| 下界 | `budget.resources` 每项含 `name`、`time_us`，可附 `formula` 与 `source`。取时间最大值，缺项或数值无效时留空。`bidirectional_gbps` 仅作图上参考。计算强度和达成率使用同一点的计算量、流量和计时。 |
| 设备证据 | `kernel_profile.roofline` 单列设备任务，可附 `kernel_profile.samples_us`。`pmu.metrics` 每项含 `label`、`value_pct` 和 `source`，频率与最短耗时使用 `pmu.frequency_mhz`、`pmu.min_us`。多轮聚合保留各轮原始记录，汇总点不借用单轮 PMU。 |

有完整的同轮 `paired_baseline.result` 且口径一致时，默认用配对基线，冻结 C0 可另选。延迟比先对每个用例取当前和参照两版的中位耗时之比，再对可比用例取等权几何平均。已有配对比 `paired_candidate_to_baseline_ratio` 仅在 `paired_reference_id` 或配对基线的候选 ID 与参照一致时单列。两种统计均不改写冻结评测、权重和晋升结果。

### 旧目录导入兼容模式

旧项目仍可使用 `sync-harness --project-dir .tilelang-harness/decode` 和 `serve --follow-harness`。以下目录规则只适用于兼容模式。

无账本时，`harness-decode`、`live-decode` 和离线 `--whitebox` 都按相同的基线代次和源码识别 C。默认读取项目下的 `tracing/strategy-report.json`，只为明确归纳的 C 显示 N。展示编号保存在 `tracing/candidate-index.json`，迁移时请一并保留。旧报告的源码 ID 只在唯一匹配时沿用，跨代有歧义时需更新报告中的候选 ID。严格模式直接使用账本的 N/C。宿主工具区间、候选归属和硬件校准均依赖来源证据，页面保留未观测状态。

## 配合 Operator Harness 使用

在 Operator Harness 工作区（如 `tilelang-mlir-ascend` 的受管工作区）中，**`.workspace/<project>/`（`project.json`、`search/tree.json`、候选与评测证据）是唯一权威事实源**。

> **双轨隔离铁律**：在已启用 Operator Harness 的项目中，使用 Harness 受管技能 **`$harness-tracer-show`** 与 **`harness-tracer sync-harness`** 幂等派生视图；**不要**再在同工作区挂载通用 `$harness-tracer` 或手动运行 `harness-tracer init/attempt/run` 向 Harness 托管 trace 双写事件（CLI 内置了冲突保护拦截）。

候选卡片显示当前可核实的评测状态。点开「未验收测量」可查看已发布的远端批次、各 shape 的变体耗时及原始文件。正式对比与排名沿用 Harness 的验收结果。


### 1. 确认开启并取得实时链接

安装含固定版追踪包的 Operator Harness 后，在建项目或接入项目的独立追问中选择「开启」，也可以随时调用 **`$harness-tracer-show`**。一次确认会让 agent 安装或复用 Harness 配套的 CLI，校验版本、开启项目并发回本机实时链接。新项目先显示等待页面，第一次同步后出现演进图；已有项目从现存账本导入。需要解释优化取舍时使用 **`$harness-tracer-explain`**。

命令行的等价入口为：

```bash
python3 .agents/skills/harness-tracer-show/scripts/enable.py \
  --workspace . --project <project_id> --owner <owner>
```

### 2. 查看、升级或关闭

工作区按固定版本共享 CLI，每个项目单独设置开关。已启用项目接收或晋升候选后自动同步。再次查看时，以下预览命令会复用或启动服务，并输出 `live_url` 和可用的离线页面路径。

```bash
python3 .agents/skills/harness-tracer-show/scripts/preview.py --workspace . --project <project_id>
python3 .agents/skills/harness-resume/scripts/searchctl.py --workspace . --project <project_id> tracing-status
python3 .agents/skills/harness-new-project/scripts/projectctl.py \
  --workspace . --project <project_id> --owner <owner> tracing disable
```

升级受管 Harness 技能后，对要切换版本的项目重跑 enable.py。旧版 Harness 工作区若没有这个入口，可先升级受管技能，或沿用其已配置的独立 CLI。

### 3. Operator Harness 专属视图特性

| 视图模块 | 展示与还原内容 |
| --- | --- |
| **策略 + 候选复合嵌套图** | 彻底消除“策略树 vs 候选谱系”两张图的割裂：**外框 = 策略节点 `N*`**（核心假设、`mechanism_id`、`search-plan@1` 证伪/保留条件、独立 Run、Hot/Cooled 知识与漂移提醒），**内嵌子卡 = 落地候选 `C*`**（0 候选关闭分支清晰留位、1:1 直接一目了然、同策略 `>4` 多候选自动折叠、跨分支借代码显式标注 `↳ 改自 C*` 且悬浮/选中动态高亮 `code_from` 虚线）。点外框看策略与知识，点子卡看 4 页签候选详情与自动父子源码 Diff。 |
| **Run 与控制面执行时间线** | 即使共享卡占满、尚未产出 `validation.json` 回执，也能完整呈现 `tree.json` 的协调者调度窗（`queue-admit` / `run` / `develop-batch` → `accept` / `close-run`）、并行 Run 重叠、独立建模的 **资源预留 `reservations[]`** 与 **控制作业 `jobs[]`**（按 `job-observation@1` 客观区分已用卡执行 / 守卫退出未启 Worker / 环境启动失败 / 未获卡），以及显式标注时钟域（`coordinator_aligned` / `elapsed_only` / `host_local`）的验证回执。点击任意 Run 直接在时间线页打开 **Run & Control Inspector**，并区分三类候选角色（`输入` / `评测` / `产出`）。 |
| **多口径耗时汇总** | 明确分开三个 Run 分母（**总墙钟跨度** / **并发去重活跃墙钟** / **累加 Run 时长**），按资源池（Pool）独立展示控制面预留与作业明细，不与验证回执阶段耗时混算。 |
| **同口径对照矩阵** | 严格按冻结 `evaluation-plan@1` 的 `comparison_identity`（case 集合、统计量 `mean`/`median`、backend/metric、输入摘要）分表隔离，独立标注 **协调者晋升 (`tree.best`)** 与 **组内最快已校验候选**，并给出同组内相对父候选的逐 case 涨跌与抖动范围。 |

---

## 独立使用（任意 Agent / 仓库）

如果不使用 Operator Harness，直接在任意 CUDA / Ascend / Triton / TileLang 算子仓库中配合 Codex / Claude Code / Antigravity 使用：

### 1. 安装 Skill 与 CLI

- **方式 A（Agent 一句话安装）**：在你的算子仓库中向 Agent 发送：

```text
请读取 https://raw.githubusercontent.com/mmyy1217/harness-tracer/operator-harness/INSTALL.md 并按里面的步骤帮我安装 harness-tracer。
```

- **方式 B（手动安装）**：在本仓库运行 `python3 -m pip install -e .` 后运行 `harness-tracer doctor` 验证 CLI 与 Skill 挂载。

### 2. 开始追踪与常用 CLI

在算子仓库中向 Agent 发送：

```text
请使用 harness-tracer 全程追踪本次优化过程：优化当前仓库中的 <你的算子或核函数>，在保证精度验证通过的前提下尽可能提升性能，结合性能分析做多轮迭代，最后执行 sync-usage 并渲染出离线 DAG 页面。
```

> 默认以**简体中文**记录节点标题、假设与结论（原语、连边与指标键名保持英文）；如需纯英文叙述，加 `--lang en` 即可。

常用命令速览（创建 `attempt` 后自动绑定当前 actor 的 `current_attempt`，后续命令无需重复传 `--attempt`）：

```bash
# 初始化与创建尝试（--from 默认自动继承代码 code_from；回退分支用 --pivot + --code-from）
harness-tracer init "<任务标题>" --operator <算子名> --target "<硬件/后端>" --metric <主指标名>
harness-tracer attempt "基线版本" --idea "建立可复现基线并采集首轮性能"
harness-tracer attempt "<优化方向 A>" --from A1 --reason "<基于上一轮分析的优化动机>"
harness-tracer attempt "<回退后的新方向 B>" --pivot A2 --code-from A1 --reason "<上一分支无收益，回退至 A1 重新探索>"

# 记录源码快照（自动计算父子统一 Diff）与包装编译/精度/测速/Profile 命令
harness-tracer action write_kernel "<改动摘要>" --target <kernel_file> --detail "<逐点改动解读>"
harness-tracer run -- <你的编译命令>
harness-tracer run -- <你的精度验证命令>
harness-tracer run --metric-json <指标文件.json> -- <你的测速命令>

# 批量导入远端扫描/多尝试 JSONL spans（支持时钟校准、对照复测隔离与诊断口径标注）
harness-tracer ingest-spans spans.jsonl --clock-file clock.json --reference-attempts A0 --perf-evidence-quality diagnostic

# 收尾、同步本地 Token、渲染、体检与实时预览
harness-tracer update --status improved --summary "<实测结论与关键指标对比>"
harness-tracer sync-usage        # 旁路扫描本地 Codex/Claude 会话日志自动归属 Token
harness-tracer render [--all]    # 生成 .agent-tracing/traces/<id>/index.html
harness-tracer show              # 终端摘要、阶段耗时与 Token 统计
harness-tracer check [--final]   # 语义与收尾质量体检（主指标、精度事件、时间线与渲染新鲜度）
harness-tracer serve             # 实时预览 http://127.0.0.1:8765/
harness-tracer doctor [--repair] # 检查 Skill 挂载、版本与 events.jsonl 完整性
```

30 秒本地 Demo 体验：

```bash
python3 examples/demo_trace.py
```

---

## 视图与交互设计

底层事件统一追加到带文件锁的 `events.jsonl`，实时物化为结构化 DAG 与阶段耗时模型，由模块化前端 [harness_tracer/viewer/](harness_tracer/viewer/) 打包输出**零外部 CDN 依赖的单文件离线 HTML**：

| 视图层级 | 呈现内容 | 交互与用途 |
| --- | --- | --- |
| **全局 DAG / 复合探索图** | 默认 50/50 分屏；独立 trace 展示对称 Attempt 树 + 正交 PCB 走线（实线 = `code_from`/`absorbed`，虚线 = `motivated_by`/`pivoted_from`）；Operator Harness trace 自动展示 **策略 `N*` + 候选 `C*` 复合嵌套图**。 | 滚轮定点缩放、拖拽平移、双击聚焦；支持高亮最优路径、收起失败/关闭叶分支、按 `actor` 筛选、切换代码继承/思路参考边。 |
| **可拖动白盒抽屉** | 拖动左侧分隔条自由调节宽度，包含 **执行流 / 代码变更（自动父子 Diff）/ 耗时分布 / 因果血缘** 四页签；支持策略契约、Run 控制面作业表与知识漂移告警面板。 | 审阅单次尝试的假设、源码行级改动、循环编译/验证轮次、批量 case 折叠汇总表、证据质量（`exclusive` / `diagnostic` / `insufficient` / `blocked`）与阻塞超时原因。 |
| **NLE 时间线流水图** | 切入时自动全屏展示；独立 trace 按 Attempt 分行，Operator Harness trace 按 **Run** 分行并叠画预留/作业/已对齐回执；支持 **`省略长时段 (...)`**、**红线时间截面 (Playhead) 拖动** 与 **触控板双指捏合 / `Ctrl+滚轮` 围绕截面无级缩放**。 | 直观回放并行任务重叠、设备等锁/占卡重试、多版本交替对测与长耗时阻塞点。 |
| **阶段耗时与 Token 汇总** | 实测阶段耗时与推断 `unattributed` 间隔严格分离展示；自动扣除同 actor 内嵌套重叠与 >5 分钟长暂停；支持 Harness 调度/控制面独立口径统计与各节点 Token 消耗条。 | 精准定位时间究竟花在等待设备、改代码、编译、评测还是性能剖析，并识别高消耗分支。 |

---

## 可扩展原子操作与连边语义

内置 14 个面向 Kernel 优化的原子操作原语，按 6 大视觉分类组织；支持通过 `register-primitive` 或 `ingest` 动态扩展新原语与自定义控制流块。

| 视觉分类 | 内置原子操作 | 默认计时阶段 |
| --- | --- | --- |
| **代码与构建** (`code_build`) | `write_kernel`、`compile` | `edit`、`compile` |
| **验证与诊断** (`verify_diagnose`) | `eval_accuracy`、`eval_perf`、`run_simulator`、`run_profiler`、`wait_device` | `eval`、`simulate`、`profile`、`wait_device` |
| **线索与知识输入** (`knowledge_input`) | `use_skill`、`web_search`、`cite_knowledge`、`analyze` | `analysis` |
| **知识产出与沉淀** (`knowledge_output`) | `produce_hot_knowledge`、`suggest_cool_knowledge` | `analysis` |
| **决策与控制** (`control`) | `decision` | `analysis` |

| 连边类型 | 视觉样式 | 含义与建立依据 |
| --- | --- | --- |
| `code_from` | 蓝色实线（复合图中为跨分支/选中蓝虚线） | 代码直接基于父节点/父候选修改（`--from` / `--code-from` / Git 父提交 / Harness `parent_candidate`）。 |
| `absorbed` | 绿色实线 | 融合/吸收了另一条分支的优化（`--absorb`）。 |
| `motivated_by` | 蓝色虚线（无 `code_from` 时） | 思路/诊断受该节点启发但未复用代码（`--from` + `--no-code-from` 或跨分支参考）。 |
| `pivoted_from` | 红色虚线（无 `code_from` 时） | 因该节点失败/退化触发转向（`--pivot`）；若与 `code_from` 并存则标注 `code_from + pivoted_from`。 |

---

## 外部 Harness 接入与可信度原则

- **零负担 Token 消耗统计**：裸跑本地 Agent 时执行 `harness-tracer sync-usage` 即可旁路扫描本地会话日志（JSONL）并幂等归属 Token；自有 Harness 可通过 `harness-tracer usage` 或 `ingest` 直接上报精确 Token 与费用。
- **零耦合标准导入**：支持 `harness-tracer sync-harness`（原生对接 Operator Harness）、`harness-tracer ingest-spans`（批量时间跨度与对照复测导入）与 `harness-tracer ingest`（`agent-tracing/ingest@1` 或自定义 `--adapter`，参考 [现场探测指南](references/workspace-onboarding.md) 与 [适配器示例](examples/adapters/harness_adapter_example.py)）。
- **可信度与防篡改原则**：
  - 未解决的精度/编译失败、诊断口径（`diagnostic` / `insufficient`）或受阻结果不会被提升为已验证最优方案；
  - 大型产物仅记录相对路径与 SHA-256 摘要，不复制原始大文件；详见 [原语、结构体与 Schema 规范](references/schema-and-primitives.md)。
