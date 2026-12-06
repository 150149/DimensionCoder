# 初始分流指南（monitor-init 参考）

> **碰壁默认处置**：executor 实施受阻/碰壁时，插入「变体尝试」executor 步骤（human_attention=none，description 写明：受阻目标、已试变体与失败证据、本次要试的变体清单、验证标准）——穷尽变体是 AI 职权，方向选择不是人类决策点；仅当全部变体穷尽仍失败才考虑插入 gate。

分工：

- **standard 流骨架由系统代码生成**（requirement → [评分≥7 自动插 architect] → plan → pr-1 → gate），monitor-init 只输出分流 JSON（见 orchestrator.md 场景一），**不再自由编排全流程**
- **执行步骤由 planner 的路线文件产出**（方案X-路线.json，M-n 拆步/并行声明），gate 批准时系统按所选方案自动落库——monitor-init 与本文件都不再规划执行步骤
- 本文件只剩两个用途：① monitor-init 分流判断参考（standard vs simple 的场景边界）② simple 流的步骤字段规范与示例

## 分流判断参考

| 任务特征 | 分流 |
|---|---|
| 新功能开发 / bug 修复 / 多文件改动 / 需要人验收方案的变更 | standard |
| 需求复杂或模糊（多场景/多角色/边界不明） | standard（requirement=true）|
| 需求一句话且边界清晰的小改动 | standard（requirement=false）|
| 一句话排查（查现象/定位根因，不改代码） | simple（1 步 executor）|
| 业务逻辑问答 / 代码解释 | simple（1 步 executor）|
| 独立代码审查（不动流程只跑审查） | simple（1~2 步 code_review）|
| 逆向/调研类一次性分析 | simple（reverse/researcher 步骤）|

**判断不准一律 standard**——对简单任务 standard 只是多一步方案开销，不会错；simple 里干复杂活才会错。simple 执行中发现复杂化：executor blocked(route) + monitor 升级插完整 plan→pr-1 链（禁止只插裸 plan）。

## simple 流步骤字段规范

每步需给出：step_id（形如 step-1）、title（中文≤20字）、required（0/1）、parallel_with（无依赖并行用，只读分析类才允许）、human_attention（simple 流一律 none）、type（见下方清单，缺省
executor）、description（写给步骤执行者的详细指令：目标、产出、验收方式——执行者拿到的信息就来自它，禁止只给 title）。步骤的文档类产物统一写**完整相对路径**：以 `.dc_tmp/` 开头、包含「任务ID/步骤ID/artifacts/」目录（裸相对路径会被拒绝——解析基准是项目根会落错位），目录自动创建无需手动建。

### 可添加步骤类型（simple 与运行中 add_steps 通用，仅这 9 种）

- **executor**（默认）：正常执行步骤——按 description 完成实现/验证等工作
- **gate**：人工决策点——须同时设 human_attention=gate（parallel_with 必须为空），系统会暂停等人类审批
- **plan**：计划制定——产出方案/契约/执行文档与结构化路线（方案X-路线.json），step_done 携带 route_files
- **code_review**：代码审查——审查指定代码/产出，输出审查报告（问题清单/严重性/修复建议）
- **plan_review**：方案审查——独立审查 plan 步骤产出的方案与路线，`plan_issues` 非空系统自动打回方案设计步骤重做；`human_attention` 必须为 none。**step_id 统一用 `pr-1`**——禁止用 `review`/`report`/`monitor-*`/`_`
  前缀（会被系统判成隐藏步骤凭空消失）
- **reverse**：逆向专家——CTF/二进制/反调试/脱壳类任务专用，可调用 dcflow_sim 模拟器（含 batch/script）与逆向专用工具
- **researcher**：研究员——只读调研专家，收集并验证任务相关的仓库、需求、文档、依赖或外部事实，返回结构化证据报告（不规划、不实现、不审查）
- **requirement**（需求分析师）：把一句话需求扩写成用户旅程表（每条旅程含入口/出口），需求模糊时逐条向用户提问确认，产出用户旅程文档并交付任务评分——standard 流首步，不要用 executor/plan 代替
- **architect**（架构分析师）：**系统按任务评分自动插入**（最终分 ≥7），不要自己创建

> 流程收尾（最终核查与面向用户的报告）由系统自动处理，不要创建收尾类步骤。

## simple 示例

### 示例 1：一句话排查（纯分析不改代码）

```json
{
  "flow": "simple",
  "steps": [
    {
      "step_id": "step-1",
      "title": "事故调查",
      "type": "executor",
      "required": 1,
      "parallel_with": [],
      "human_attention": "none",
      "description": "分析问题现象与日志/堆栈，判定异常路由，阅读相关业务文档与代码，输出根因结论 + 证据链（表格：根因候选/证据/排除理由逐条）+ 影响范围 + 修复建议（建议明确到模块与方向）。产出报告到步骤产物目录（同一文件有多处补充时不要分成多次调用改同一文件，一次写完整）。"
    }
  ]
}
```

### 示例 2：两轮独立审查

```json
{
  "flow": "simple",
  "steps": [
    {
      "step_id": "cr-r1",
      "title": "独立审查第1轮",
      "type": "code_review",
      "required": 1,
      "parallel_with": [],
      "human_attention": "none",
      "description": "独立完整检查：编译检查 → 代码风格 → 业务逻辑与测试覆盖 → 架构安全，输出 [R1-N] 问题清单（文件:行 — 问题 → 修复方式）；step_done 按分类声明问题（execution_* / residual_*）。"
    },
    {
      "step_id": "cr-r2",
      "title": "独立审查第2轮",
      "type": "code_review",
      "required": 1,
      "parallel_with": [],
      "human_attention": "none",
      "description": "同款描述独立复查（不参考第 1 轮结论，避免锚定），输出 [R2-N] 问题清单；两轮清单由系统 final-report 汇总。"
    }
  ]
}
```

### 示例 3：并行只读分析

```json
{
  "flow": "simple",
  "steps": [
    {
      "step_id": "step-1",
      "title": "文档现状梳理",
      "type": "researcher",
      "required": 1,
      "parallel_with": [
        "step-2"
      ],
      "human_attention": "none",
      "description": "只读调研：收集与任务相关的业务文档清单与结论，产出证据报告（不规划不实现）。"
    },
    {
      "step_id": "step-2",
      "title": "代码现状梳理",
      "type": "researcher",
      "required": 1,
      "parallel_with": [
        "step-1"
      ],
      "human_attention": "none",
      "description": "只读调研：定位任务相关代码模块与调用关系，产出证据报告（不规划不实现）。"
    }
  ]
}
```

## 设计原则（通用）

1. standard 结构「分析→设计→执行→验证」：先充分理解需求与现状，再设计（gate 确认），再实现，最后验证收尾——已由系统骨架承载
2. 审查结论不设 gate——type=code_review 与 type=plan_review 步骤 human_attention 必须为 none（方案审查不通过由系统自动打回；代码审查按分类数组自动打回或编排新一轮）
3. simple 并行步骤仅限无依赖的只读分析类，用 parallel_with 对向声明（组内每步都引用彼此）
4. 每步 description 必须包含：目标、产出、验收方式，确保执行者无需猜测
