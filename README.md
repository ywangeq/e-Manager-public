# e-Manager · 企业数字员工管理平台

**e-Manager 是一套企业数字员工平台。** 给岗位配好模型、Skill 和可以调用的业务 API，就能从飞书、桌面或业务系统把工作交给它。每项工作都有任务记录：谁发起、哪个员工接手、交付了什么文件、模型用了多少 Token，都能按任务追查。

[查平台 API](#e-manager-的-api-能做什么) · [看 API 资源与红绿差距对照](#e-manager-和-openagentcore-能做什么) · [看监控界面](#从员工的工作量查到模型用量) · [看 5 分钟演示](#产品演示) · [本地安装](#安装与二次开发) · [试用文本摘要 Skill 示例](examples/README.md)

- **把做法留给团队。** 比如把“从材料中提取结论、待办和负责人”做成一个摘要 Skill。审核后，多个岗位都能挂载同一版本，交付格式也有了共同依据。
- **用自己的模型，接已有的系统。** Center 可以本地运行。按需配置模型供应商，把业务 API 注册成工具。员工执行每次操作时，仍要满足工具的授权条件和当前用户在目标系统中的权限。
- **多人分工也能跟进交付。** 在 Group Studio 围绕一个目标安排数字员工分工、复核和确认产物。日常交办和后台自动任务都进入共享 Runtime，管理员可以按员工追查每项任务的状态。

## 从员工的工作量查到模型用量

**零次聊天，这个员工也可能忙了一周。** 下图里的库存巡检员有 **0 个聊天会话、42 项非会话任务**。展开员工就能看到任务来自哪个渠道，点「只看失败任务」可以继续排查。同一页还显示哪些任务有 Token 记录，哪些明确未调用模型，哪些缺少用量或无法判断。

![员工活动演示，按日对照聊天会话和全部任务，按员工查看自动任务与用量覆盖](docs/images/employee-activity-demo.png)

**哪一天模型用得最多？用在哪个岗位？** 在「模型调用」按供应商筛选，点趋势图上的日期就能看当天的员工排行。再点员工名，可以带着相同条件查看任务。下图中，库存巡检员的 39 项有模型记录的任务里，有 38 项上报用量，共记录 **38.6k Token**。

<details>
<summary>查看模型调用截图 · 每日 Token、输入缓存与员工排行</summary>

![模型调用演示，展示输入和输出 Token、缓存统计、每日趋势及三位员工的用量排行](docs/images/provider-usage-demo.png)

</details>

两张截图均来自 **1.3 源码预览**的监控组件，使用同一组合成演示数据。新安装会随本机任务积累统计。体验这些界面请从源码启动 Center，下载区提供 **1.2 安装包**。[本次源码更新说明](docs/source-update-2026-12-03.md)

## 安装与二次开发

[下载 1.2](https://github.com/ywangeq/e-Manager-public/releases/tag/v1.2.0)：Center 本地启动包、Group Studio 3.x 桌面包（macOS Apple Silicon），以及免费文本摘要 Skill 示例。

本次公开发行 **1.2 对应 Group Studio `3.0.0-beta.96`**。后续开发版本不会自动改变这次发行包；每次发布会单独记录对应版本、源码快照和文件校验值，见 [发行版本对应表](docs/release-versions.md)。

1.2 更新了飞书连接入口与官方 CLI 执行链、个人自动化、任务显示与恢复、登录进度和模型请求监控。账号关联不等于取得全部业务权限；飞书能力仍需用户身份、员工/Skill 配置及目标系统授权。企业认证和真实业务执行需要按自身环境联调。

**Center 源码在本仓库。** 前端位于 `src/`，服务端位于 `server/`，Group Studio 位于 `desktop-channel-mvp/`。源码采用独立发布历史。

Center ZIP 需要 **Node.js 24.13+ 和 pnpm 11**。解压后在该目录执行：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm local:install
pnpm start
```

打开 `http://127.0.0.1:14878`，账号 `admin@localhost`，首次密码见本地 `data/local/first-login.txt`。从源码运行时，在启动前执行 `pnpm build`。先启动 Center，再打开 Group Studio；桌面包不自动启动 Center。

**模型 API Key 由用户自行准备。** 仓库和安装包不附带模型密钥，也不提供共享模型额度。启动 Center 后，使用 AI 功能前需配置自己的模型服务地址、模型名称与 API Key；模型调用费用由所用服务商收取。仅启动界面和本地登录不需要模型密钥。请在本机配置凭证，不要提交到 Git 或上传到 Issue。

用户可以配置模型、制作员工和 Skill，或修改源码接入自己的系统。企业认证、组织权限、专有 API 和新增渠道可能需要开发适配，详见 [二次开发说明](docs/secondary-development.md) 和 [本地安装说明](docs/current-state.md)。

桌面包尚未签名或公证，Windows 包未提供。已验证本地登录、基础权限与空目录，完整模型执行和企业接入需按自己的环境联调。

## 产品演示

产品演示 · 5 分 12 秒 · 1.2 更新

https://github.com/user-attachments/assets/98960b7e-163d-4559-9891-6ba46e070ee5

演示展示管理中心、个人驾驶舱、系统连接、运维监控与 Group 协作；新增 beta.96 的飞书连接、个人自动化、登录状态、任务恢复和模型请求监控片段。影片中的员工、账号、任务和数据为合成演示；流程关系以示意形式呈现，语音唤醒属于未来概念。实际可用能力以交付版本与部署配置为准。

## e-Manager 的 API 能做什么

以材料初审为例，管理员可以先导入员工和 Skill，绑定模型及允许使用的业务工具；业务系统通过 Webhook 交办任务，员工收材料、调用工具、交付报告；负责人可以验收结果，把出错的样本送入评审。下面按一项工作从配置到交付的顺序列出 **Center 已实现的接口**。示例里的 `{employeeId}` 等字段由调用方替换。管理、用户和系统对系统接口各有自己的身份与权限要求。

| 能力 | 能通过接口完成什么 | 代表接口 |
| --- | --- | --- |
| 组织身份与使用权 | 查当前用户、部门和人员，申请某位员工的使用权，批准或驳回申请 | `GET /api/me` · `POST /api/digital-employee-access-requests` |
| 员工配置与生命周期 | 导入员工包，配置职责、归属部门、模型和运行参数，检查启用条件并调整生命周期状态 | `POST /api/system-imports/external-digital-employees` · `PUT /api/digital-employees/{employeeId}/lifecycle` |
| Skill 导入、审核与分发 | 提交技能包或更新，跟踪导入作业，审核版本，申请挂载到员工或分发给业务系统 | `POST /api/system-imports/skill-manifests` · `POST /api/control-plane/skill-mount-requests` |
| 子系统与业务工具 | 登记子系统、握手确认接入、查询可申请能力；把业务 OpenAPI 提交为工具草案，经审核发布，按操作检查调用权限 | `POST /api/control-plane/subsystems` · `POST /api/tool-assets` · `POST /api/control-plane/invocation-checks` |
| 模型、凭据与 Worker | 配置模型供应商连接、路由和凭据，给员工分配模型，配置执行 Worker 的并发和队列 | `GET /api/model-provider-connections` · `PUT /api/system-workers/{workerId}` |
| 聊天、飞书与外部事件 | 给指定员工发消息，按员工注册飞书渠道；业务系统可通过已绑定的 Webhook 或受控能力接口提交任务 | `POST /api/digital-employees/{employeeId}/chat` · `POST /api/triggers/webhooks/{bindingId}` |
| 企业定时与自动化 | 配置执行时间和时区，启用、暂停、立即运行或紧急停止计划；查询某次运行与交付物。个人本机规则由设备触发 | `GET /api/digital-employees/{employeeId}/runtime-schedules` · `POST /api/digital-employees/{employeeId}/runtime-schedules/{scheduleId}/run-now` |
| 会话、队列与人工介入 | 查看会话历史和自己的任务，调整排队顺序，读取任务事件、取消执行、提交反馈；遇到参数或授权请求时可继续交互 | `GET /api/me/runtime-tasks` · `PATCH /api/me/runtime-tasks/queue` |
| 材料、工作区与交付 | 提交桌面授权材料，读取最终结果，下载指定产物，也能将产物保存为后续任务可用的材料 | `POST /api/digital-employees/{employeeId}/desktop-material-intakes` · `GET /api/digital-employees/{employeeId}/runtime-tasks/{taskId}/artifacts/{artifactId}/content` |
| 多员工协作与验收 | 创建团队目标、采用分工计划，让员工咨询同伴、提交交付物；负责人可以接受或驳回指定版本的交付 | `POST /api/group-studio/goals` · `POST /api/group-studio/runs/{runId}/acceptance` |
| 质量评审与回归 | 回传质量事件，记录归因和整改；审核员工或 Skill，将脱敏样本纳入测评集或暂缓收录 | `POST /api/control-plane/quality-events` · `POST /api/quality-reviews/evaluation-dataset` |
| 运维与问题诊断 | 按员工追任务、按模型查 Token 与请求质量，区分失败、超时和失联，从异常候选查看问题档案 | `GET /api/ops/model-token-usage` · `GET /api/ops/incident-candidates` |
| 设备、远程资源与桌面分发 | 登记并探测远程或集群资源，绑定给指定员工；Desktop 可以查询发行版本和下载相应安装包 | `GET /api/runtime-infrastructure` · `GET /api/desktop-releases/latest` |

### 与 OpenAgentCore 的覆盖关系

- 🟢 **任务执行**　员工配置、会话与任务、文件与产物、Skill、模型与凭据、定时执行和运维查询都有对应 API。
- 🟢 **企业治理**　组织审批、工具挂载、质量评审和交付验收都有专门接口。
- 🟢 **切换员工和模型**　用户在桌面选择数字员工，API 通过 `employeeId` 指定员工。管理员可为同一员工更换模型。
- 🔴 **服务端沙盒**　已有 Desktop 本地沙盒，尚缺通用服务端沙盒、环境模板、实例分配和容量观测。
- 🔴 **SDK 直连**　e-Manager 使用自己的员工与任务 HTTP 接口，现有 OpenAI Agents SDK 客户端需要适配。[SDK 兼容范围](https://openagentcore.dev/zh/contracts/agents-api/)
- 🔴 **按会话选择执行引擎**　e-Manager 由 Center 统一驱动执行。OpenAgentCore 允许应用选择 Codex、Claude Code 等 Harness。[执行架构](https://openagentcore.dev/zh/docs/architecture)

本表对应公开仓源码。企业身份、业务凭据和外部系统需要按部署环境配置；安装包与源码的版本差异见[发行版本对应表](docs/release-versions.md)。

## e-Manager 和 OpenAgentCore 能做什么

以 OpenAgentCore 的 API 资源为索引。🟢 **已覆盖**表示 e-Manager 能完成标注的操作；🔴 **有缺口**表示仍缺少标注的接口或执行能力。颜色只评价该项操作。SDK 协议兼容性单列在第一行，Session、Turn 和 Runtime Task 各有自己的生命周期。[OpenAgentCore 资源与兼容范围](https://openagentcore.dev/zh/contracts/agents-api/)

### Agents API 资源对照

| API 资源 | OpenAgentCore 的接口语义 | e-Manager 的接口或对象 | 差距判断（e-Manager） |
| --- | --- | --- | --- |
| **SDK / Authentication** | 项目 API Key 调用 `/v1`，面向固定版本 OpenAI Agents SDK | 企业用户会话调用 `/api`；外部系统按绑定调用 Webhook 或 `POST /api/triggers/capability-runs` | 🟢 已有用户和系统接入；🔴 现有 Agents SDK 客户端需适配 |
| **Agents · 切换数字员工** | 应用管理 Agent 配置，创建会话时选择使用哪位 Agent | Desktop 的「切换数字员工」可直接选择有使用权的员工，回到该员工自己的对话；API 用 `POST /api/digital-employees/{employeeId}/chat` 指定接单员工。[桌面选择器](desktop-channel-mvp/src/components/EmployeeSwitcherSheet.jsx) | 🟢 用户可换员工，调用方可按 ID 选员工；各员工沿用自己的 Skill 和工具权限 |
| **Model Assignments · 选择模型** | 创建会话时配置模型，已有会话允许更新部分模型设置 | 有配置权限的人可通过 `GET/PUT /api/digital-employees/{employeeId}/model-assignments` 设置员工默认模型，也可为指定任务定义绑定模型。[模型分配接口](server/digital-employee-model-binding-routes.mjs) | 🟢 可以保留同一位员工并更换其模型配置 |
| **Sessions** | 创建和管理执行会话，读取会话元数据及历史 | 员工 `chat` 接口承接对话；`conversations/{sessionId}/display-history` 按权限返回历史 | 🟢 多轮会话与历史读取；会话跟随员工及渠道身份 |
| **Session Events** | 提交消息、取消或函数结果，实时订阅事件 | `runtime-tasks/{taskId}/events` 支持 JSON、SSE 与 `afterSeq` 游标；通过 `cancel` 取消任务 | 🟢 进度订阅、取消及断线续读（在事件保留期内） |
| **Turns / Items** | 查询轮次和轮次内条目；部分原生 Item 类型可见 | Runtime Task 记录执行状态、工具活动、结果与回执；按任务 ID 查询 | 🟢 可追查一次任务的执行过程；任务与对方的 Turn/Item 并非一一对应 |
| **Files / Artifacts** | Files 接收用户数据；Artifact 可列举、读取、下载和删除。通用 File 内容下载受限 | `desktop-material-intakes` 接收授权材料；任务 Artifact 提供元数据、内容下载和转存为可复用材料的接口 | 🟢 材料输入、产物下载与跨任务复用 |
| **Skills / Skill Versions** | 对 Skill 和版本执行创建、查询、更新与内容读取等操作 | `system-imports/skill-manifests`、`skill-updates` 接收技能包与更新；经审核后挂载或分发 | 🟢 技能包、版本更新、审核、挂载与分发 |
| **Tools / Harness · 选择执行引擎** | 可选择由 Codex、Claude Code 等 Harness 驱动模型和工具循环；工具能力随 Harness 而变 | Center 的共享 Runtime 驱动执行；通过 `/api/tool-assets` 登记工具并逐次核验操作权限 | 🟢 已有受管工具执行；🔴 未提供由外部调用方为会话指定 Codex 或 Claude Code 作为底层执行引擎的接口 |
| **Vaults / Credentials** | 项目可创建命名 Vault，并管理其中的 Bearer 或 MCP OAuth 凭据 | `provider-credentials` 管模型凭据，`tool-credential-challenges` 处理当前用户的工具凭据请求 | 🟢 已有模型和工具凭据管理；🔴 尚无供应用创建、枚举的通用项目 Vault API |
| **Environments / Templates / Environment Files** | 申请或挂载独立托管环境、管理模板、上传和列举环境文件；挂起与恢复取决于后端 | Desktop 沙盒可在授权工作区运行脚本；`/api/runtime-infrastructure` 登记和探测远程资源 | 🟢 已有本机隔离执行；🔴 尚无通用服务端沙盒实例、模板和按会话分配的 API |
| **Automations / Invocations** | 管理计划并触发、查询单次调用 | `runtime-schedules` 可配置、激活、暂停、立即执行、急停和查询运行产物；个人规则由设备触发 | 🟢 定时触发、手动运行、运行历史与产物读取 |
| **Subagents** | 只读查询子 Agent 的 Turns 和 Items，公开接口对子级实时进度有限制 | Group Studio 提供目标、分工计划、员工咨询、等待与交付验收；协作记录归属具体员工和任务 | 🟢 分工、咨询和验收有对应能力；Group Run 与子 Agent 执行树的对象结构不同 |
| **Session Traces** | 固定版本的公开 traces 列表返回 `unsupported_operation` | Runtime 按任务提供工具活动、模型用量、安全回执和诊断记录 | 🟢 可追查任务证据；此处覆盖的是脱敏活动与回执 |

### 管理与机器接口

OpenAgentCore 将管理员接口放在 `/core/v1`，节点与 Runtime 的机器接口放在 `/api/v1`。这些接口和面向业务应用的 Agents API 使用不同凭据。[命名空间说明](https://openagentcore.dev/zh/docs/api/) · [运维能力](https://openagentcore.dev/zh/docs/web/)

| 能力 | OpenAgentCore | e-Manager | 差距判断（e-Manager） |
| --- | --- | --- | --- |
| **Runtime Metrics / Sandbox Nodes** | 节点、执行槽位、等待分配、沙盒状态、CPU 与内存 | `/api/ops/model-token-usage`、`model-request-quality`、`incident-candidates` 支持从员工定位到任务或请求 | 🟢 员工、任务与模型可观测；🔴 缺托管沙盒实例生命周期及节点容量观测 |
| **Machine Connections** | 节点和 Runtime daemon 注册、鉴权并连回 Core | Desktop 设备会话与绑定任务关联，通过 `sandbox-dispatch/claim` 领取已授权操作，返回执行结果 | 🟢 设备绑定与受管派发；🔴 尚无托管计算节点注册后加入通用沙盒池的链路 |
| **组织、分发与质量治理** | 以项目和密钥划分调用范围，业务审核与质量规则由接入应用负责 | `/api/control-plane`、`/api/quality-reviews` 和 Group 验收接口贯通部门授权、工具绑定、技能审核、交付验收与质量回流 | 🟢 企业岗位、行为授权和质量评审已有专门接口 |

实现参见[会话与任务](server/digital-employee-chat-routes.mjs)、[工具资产](server/tool-registry/tool-asset-routes.mjs)、[桌面沙盒](server/agent-runtime/managed-sandbox-exec-tool-executor.mjs)、[定时执行](server/digital-employee-schedule-routes.mjs)、[协作](server/group-studio-routes.mjs)和[运维诊断](server/ops-incident-routes.mjs)。

**值得借鉴的三项能力。** 对第三方，把提交任务、续查进度和取回文件整理成一份 SDK 风格的调用示例。对无人值守任务，用“关掉电脑后仍能收到报告”验证服务端沙盒。对运维，把设备等待、算力分配和实际执行分别计时，让慢任务有据可查。

## 各模块能为企业做什么

e-Manager 把员工、技能、系统接入和任务运行放在一起管理。企业可以复用同一套连接和权限机制，让不同岗位的数字员工使用已有业务系统。

| 模块 | 主要作用 | 对企业的帮助 |
| --- | --- | --- |
| Center 管理中心 | 管理组织、用户、员工配置与使用权限 | 集中管理谁能使用哪些员工、由谁负责，减少分散配置 |
| 员工与 Skill 管理 | 导入、审核、版本管理、技能挂载和质量反馈 | 把验证过的能力沉淀为可复用资产，更新时能检查版本和影响范围 |
| 子系统连接与工具 | 注册 API 和允许操作，连接企业已有系统 | 接入能力可供不同员工复用，减少每个业务场景重复开发；操作仍遵循目标系统权限 |
| 共享 Runtime | 统一承接任务、模型与工具调用，记录执行状态和结果 | 桌面、消息、事件和定时入口复用同一执行机制，便于跟踪问题和维护 |
| 个人桌面工作台 | 员工切换、对话、材料提交和任务跟进 | 为员工提供日常使用入口；后续计划集成到 Group Studio |
| Group Studio | 围绕目标组织分工、复核和交付确认 | 把多员工协作放在同一任务中，便于查看进展与确认产物 |
| 渠道与任务入口 | 接入桌面、飞书、外部事件和定时任务 | 让业务在已有入口发起任务，减少在多个应用之间来回操作 |
| 运维与监控 | 查看使用情况、任务状态、异常和执行耗时，支持受控诊断 | 帮助管理员了解平台使用情况，定位任务失败和性能瓶颈，为改进提供依据 |

## 平台架构

下面是逻辑架构，Center 内的模块不代表需要分别部署的微服务。Group Studio、渠道和自动任务共用执行底座；业务系统保留自己的数据与权限。

```mermaid
flowchart TB
    subgraph Entry[使用与任务入口]
        Desktop[Group Studio / 个人桌面工作台]
        Feishu[飞书等消息渠道]
        Events[外部事件 / 定时任务]
    end

    subgraph Center[Center 管理与执行]
        Admission[渠道适配：认证、准入、幂等]
        Governance[员工与 Skill 管理：导入、审核、版本、授权]
        Group[Group 目标、分工与交付确认]
        Runtime[共享 Agent Runtime / Tool Loop]
        Provider[模型 Provider 适配]
        Tools[工具注册、参数校验与逐次执行授权]
        Records[任务、会话、产物与执行回执]
        Ops[运维监控：使用情况、状态、异常、耗时]
    end

    subgraph External[外部能力与执行边界]
        Models[用户配置的模型服务]
        Systems[业务子系统 API：沿用目标系统 RBAC]
        Device[Desktop Device Tool：本地设备执行]
    end

    Desktop --> Admission
    Feishu --> Admission
    Events --> Admission
    Admission --> Runtime
    Admission -->|Group 任务| Group
    Group --> Runtime
    Governance -. 已审核资产与配置 .-> Runtime
    Governance -. 允许使用的工具 .-> Tools
    Runtime <--> Provider
    Provider <--> Models
    Runtime <--> Tools
    Tools <--> Systems
    Tools <--> Device
    Runtime --> Records
    Records -->|安全摘要与指标| Ops

    classDef entry fill:#eef2ff,stroke:#6366f1,color:#1e293b
    classDef core fill:#ecfdf5,stroke:#10b981,color:#1e293b
    classDef boundary fill:#fff7ed,stroke:#f59e0b,color:#1e293b
    class Desktop,Feishu,Events entry
    class Admission,Governance,Group,Runtime,Provider,Tools,Records,Ops core
    class Models,Systems,Device boundary
```

入口通过认证不等于获得所有工具操作权限：每次工具执行仍需校验操作和授权。运维读取安全摘要与指标；个人桌面工作台集成到 Group Studio 是后续计划。实际执行需要自行配置模型、经审核资产及目标系统权限。

### 子系统如何协作

企业原有系统继续负责自己的数据和业务权限。Center 管理员工、技能和系统连接；数字员工通过受控工具访问已接入系统，将查询结果或操作结果带回任务。

例如，一个员工可以查询业务系统中的记录，再整理成报告；涉及修改数据时，需具备对应工具能力和目标系统授权。Group Studio 可以组织多名员工分工，任务记录与运维视图帮助管理员追踪执行情况。能否完成具体业务，取决于系统接口、已审核资产及实际部署配置。

监控范围以已接入的事件和运行记录为准，并不自动覆盖所有子系统内部指标。诊断执行也需要配置相应员工、技能和授权。

## 企业部署与接入边界

Center 与桌面端需要配套部署。本项目不是下载后即可接入任意企业内网系统的成品：现有企业认证实现绑定 Fortress，业务系统也有各自的接口与授权边界。部署方可自行完成接入，或委托商业交付服务完成。

| 接入项 | 现有能力与配置工作 | 何时需要二次开发 |
| --- | --- | --- |
| 企业登录认证 | 已有 Fortress SSO 登录、票据验证和会话流程；兼容同一接口契约时，配置应用信息、服务地址、回调地址与密钥，并完成联调 | 使用其他 SSO、OIDC、SAML、LDAP 或自建账号体系时，需要认证适配及验证；当前没有可直接切换的通用多协议认证插件 |
| 用户、部门与权限 | 已有身份会话和组织治理逻辑；需要明确用户标识、部门标识、管理员及业务系统权限来源 | 企业目录或权限字段不同，需要适配组织同步、身份映射、账号状态和权限刷新；接入登录并不等于完成权限接入 |
| 模型服务 | 已有 OpenAI Responses 和兼容 Chat Completions 的 Provider 适配；配置匹配的协议、地址、模型与凭证 | 协议、鉴权、流式响应或工具调用格式超出现有支持时，需要 Provider 适配；不能仅凭“OpenAI 兼容”标签保证全部能力可用 |
| 业务系统与内网 API | 已有工具注册与 OpenAPI 执行能力；在既有适配器支持的鉴权和接口范围内，可配置契约、地址、凭证与允许操作 | 专有鉴权、当前用户授权委托、私有协议或特殊数据转换，需要系统适配器或受控 Tool；没有开放接口的系统需要另行评估 |
| 消息渠道 | 已有飞书渠道；需要配置机器人应用、订阅、回调或长连接、权限和 Worker，并验证消息回环 | 其他消息渠道需要渠道适配器；新增飞书机器人通常属于配置与联调 |
| 数字员工与 Skill | 平台提供导入、评审、版本、挂载与运行治理；部署方提供自己的资产并完成审核 | 编写职责、提示词和说明属于资产制作；包含执行脚本、专用工具或新系统操作的 Skill，可能同时需要开发与测试 |
| Center 与桌面部署 | 配置域名、HTTPS、网络、Center 地址、存储与服务进程；桌面包需对应目标 Center 配置并处理签名及分发 | 企业要求不同数据库、密钥管理、部署形态或系统策略，而当前实现不满足时，需要工程适配；现有公司内部安装包不能视为通用外部分发包 |

部署配置、资产制作和平台二次开发是不同的工作。是否需要开发，取决于目标企业的接口和安全要求是否落在现有实现范围内。生产接入仍需验证认证、组织权限、持久化、密钥管理、审计及真实业务回环；本项目不承诺已对任意企业环境完成验证。

商业交付的功能范围、适配系统、部署环境、配套服务和验收标准以双方书面约定为准。

可选行业适配代码保留在源码中；没有对应员工、Skill 和目标系统授权时，不能直接执行业务。企业配置、凭证和运行数据不属于公开交付内容。

## 商业合作

企业部署、系统接入、定制数字员工或商业授权，欢迎联系：

- 邮箱：[wyuan552@gmail.com](mailto:wyuan552@gmail.com)
- GitHub：[@ywangeq](https://github.com/ywangeq)

## 业务资产

公开版提供平台，不附带现有业务数字员工、Skill 包或企业数据。使用时需要配置模型，并导入自己的员工和技能。

仓库提供一个 [免费文本摘要示例](examples/README.md)，供练习制作和导入 Skill。

后续授权资产优先考虑**服务整个平台的数字员工**，例如辅助自动评审、运维诊断，以及根据企业 SOP 制作员工配置和技能草案；再逐步扩展到各部门的业务数字员工。这些是后续方向，尚未作为资产包交付，审核、发布和高风险操作仍保留相应的人审与权限要求。

各包会注明使用和修改权限；购买资产包是否包含平台商业授权，也会单独说明。具体开发方式见 [二次开发说明](docs/secondary-development.md)。

## 许可证与商业授权

Copyright (c) 2026 ywangeq。

本项目采用 [PolyForm Noncommercial 1.0.0](LICENSE)。可在许可证允许的范围内免费使用、学习和修改；超出该范围的商业使用，请通过以下方式获取书面授权：[wyuan552@gmail.com](mailto:wyuan552@gmail.com)。

具体范围以 [LICENSE](LICENSE) 为准，版权声明见 [NOTICE](NOTICE)。本项目公开源码，该许可证不属于 OSI 认可的开源许可。第三方依赖遵循各自许可证，业务资产包另行注明授权范围。
