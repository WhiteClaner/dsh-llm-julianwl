# dsh-llm-julianwl

[English](README.en.md) | 简体中文

将 **聚联AI（chat.julianwl.com）** 的对话模型与生图模型接入 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）的本地 Agent 供应商插件。

> 非官方社区插件，与 chat.julianwl.com 运营方无关。站点的接口和模型列表可能随时变化，请自行评估账号与数据安全风险。

## 功能特性

- **模型接入**：自动登录站点、拉取模型目录，在 DSH 模型选择器中选择使用。
- **联网搜索模型**：支持站点联网搜索的模型只保留联网搜索版本（id 后缀 `@search`），不再重复展示非联网版本；旧会话保存的基础模型 id 仍可用并自动启用联网搜索。
- **高级模型标注**：高级额度模型在名称与描述中标记“高级 / 高级模型”，并显示每次调用消耗额度。
- **深度思考开关**：模型选择器只提供“关闭 / 开启”两档，映射到站点 `usingDeepThinking`。
- **不可用模型过滤**：自动移除站点上游不可用的模型（例如无渠道的 `sora_image`、站点不存在的 `deepseek-v3.1`）。
- **生图模型**：接入可用的站点生图模型（当前为 `gpt-image-2`），直接流式返回图片 Markdown。
- **首次使用登录界面**：账号密码保存为 DSH 凭据记录，连接正常时不再弹窗；认证失效或无法连接时重新登录。可在 **设置 → 聚联AI 账号** 中切换账号。
- **状态栏余额**：在 DSH 底部状态栏显示高级模型余额、生图模型余额、在线状态与今日签到状态，并支持手动刷新。
- **每日自动签到**：按 Asia/Shanghai 日期每天自动调用站点签到接口一次，签到后自动刷新余额；模型调用返回的 `userBalance` 也会实时更新状态栏。
- **工具调用与本地文件**：将 DSH 工具转换为文本 `<tool_call>` 协议；修复模型输出的畸形 JSON 工具调用；当模型只输出代码而未真正调用工具时，提取完整 HTML/SVG 并写入真实 Windows 桌面。
- **内容审核容错**：联网搜索使用精简安全的辅助摘要；若主请求仍返回 HTTP 400 内容审核错误，会自动去掉搜索内容重试一次。
- **子代理工具透传**：完整保留 `subagent`、`subagent_fork`、`workflow` 等委托工具，子代理继承当前模型与思考开关。

## 环境要求

- DeepSeek Harness `^0.3.0-rc.2`（见 `package.json` 的 `engines.dsh`）
- 桌面版 DSH 或提供 `connection` / `llm` 服务的 Web Host
- 有效的聚联AI 账号（站点可能消耗额度，请遵守站点使用规则）

## 安装

### 从本地目录安装（推荐开发时使用）

1. 克隆或下载本仓库到本机，例如：

   ```bash
   git clone https://github.com/WhiteClaner/dsh-llm-julianwl.git
   ```

2. 在 DSH 中打开 **设置 → 插件** / 插件管理器，选择 **添加插件** 并选择本目录；或使用 `plugin_manager` 的 `install_bundle`，目标为仓库绝对路径。
3. 启用插件 `dsh-llm-julianwl`。
4. 刷新或重启 DSH 窗口，使底部状态栏和登录界面加载。

### 从 npm 安装（发布后）

将 `package.json` 中的占位仓库地址替换为你自己的 GitHub 地址并发布到 npm 后，可通过包名 `dsh-llm-julianwl` 安装。

## 首次使用与账号

1. 首次启用且没有保存的凭据时，DSH 会弹出 **聚联AI 登录** 窗口，输入站点账号密码即可。
2. 登录成功后凭据保存到 DSH 凭据记录（`credentials`）；正常连接期间不会再次弹窗。
3. 如果账号认证失效、没有凭据或无法建立连接，会再次显示登录窗口。也可以随时在 **设置 → 聚联AI 账号** 切换账号或刷新余额与签到。
4. 为了向后兼容，插件仍接受配置里的 `username`、`password`、`token` 字段；推荐使用登录窗口，避免在配置文件中保存明文密码。

> 提示：当前 profile 如果已经保存了有效凭据，不会因为本次升级而强制退出登录。

## 模型说明

- 模型目录取自站点 `/api/models/list`，并经过以下整理：
  - 支持联网搜索的模型只展示 `<model>@search` 联网版本；
  - 高级额度模型名称带 `（高级…）`，描述包含“高级模型”；
  - 站点上游不可用的模型会被过滤，避免选择后报错；
  - 当前保留的可用生图模型为 `gpt-image-2`（`GPT-image-2（生图）`，绘画额度 15/次）。
- 深度思考仅两档：`关闭`（`off`）和 `开启`（`on`）；不支持深度思考的模型会忽略开启。
- 子代理：`subagent` / `subagent_fork` / `workflow` 等工具会完整传入；子代理继承选中的聚联AI 模型与思考档位。
- 生图模型会向 `/api/chatgpt/chat-process` 发送最新用户提示词，流式显示 `![image](url)` 结果并更新生图余额。

## 工作方式

站点提供的是专有单提示词 NDJSON 流（`/api/chatgpt/chat-process`），不是 OpenAI 兼容接口。插件负责：

1. 将 DSH 系统指令、工具定义与会话历史压平为站点可接受的提示词；
2. 用字节预算控制请求体不超过站点约 100 KB 限制：
   - 常规工具使用压缩 schema；大量 MCP 工具放入目录，模型通过 `__tool_help` 按需查询；
   - 过长工具结果会被截断，旧历史会从提示词窗口中移除；
3. 每个 DSH 会话复用站点对话组并只发送增量消息，定期（`reanchorEvery`）重建锚点；
4. 将站点流式文本中的 `<tool_call>` 解析回 DSH 原生工具调用，并修复常见的畸形 JSON；
5. 将失败映射为 DSH 错误码（`AUTH`、`QUOTA`、`CONTENT_REFUSED` 等）。

更详细的结构与接口说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 配置项

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `baseURL` | `https://chat.julianwl.com` | 站点地址，一般无需修改 |
| `username` / `password` / `token` | 空 | 向后兼容的账号配置；可通过登录弹窗代替 |
| `enabled` | `true` | 是否启用该供应商 |
| `usingNetwork` | `false` | 全局强制开启联网搜索；开启后所有对话模型只显示联网版本 |
| `deepThinking` | `false` | 新会话/未指定时的默认深度思考状态（仅关闭/开启） |
| `searchHelperModel` | `gpt-5.3-codex-high` | 联网搜索辅助请求使用的站点模型（默认 1 额度） |
| `searchCacheMinutes` | `10` | 同一查询的搜索结果缓存分钟数 |
| `maxSearchResults` / `maxSearchResultChars` | `5` / `700` | 注入提示词的结果条数与每条摘录上限 |
| `maxSearchSummaryChars` | `1200` | 辅助模型摘要注入上限 |
| `extraSystemPrompt` | 空 | 追加到系统指令末尾的自定义提示词 |
| `requestTimeoutMs` | `600000` | 单次请求超时（毫秒） |
| `maxRequestBytes` | `94000` | 单次请求体字节上限（站点约 100 KB） |
| `toolPromptBudget` | `50000` | 工具说明字符预算，超出后使用工具目录按需查询 |
| `maxSystemPromptChars` | `16000` | DSH 系统指令写入上限 |
| `maxToolResultChars` | `6000` | 单条工具结果在提示词中的上限 |
| `reanchorEvery` | `4` | 同一会话每隔多少次模型调用重建一次锚点 |
| `maxToolHelpRounds` | `3` | 单次模型调用内 `__tool_help` 最大轮数 |
| `useServerSession` | `true` | 复用站点对话组上下文，只发送增量消息 |
| `advertiseSearchVariants` | `true` | 已废弃；保留仅为兼容旧配置 |
| `includeBrokenModels` | `false` | 已废弃；不可用模型始终会被过滤 |

## 数据与隐私

- 插件会把以下数据发送到 `chat.julianwl.com`：账号登录信息、提示词内容、系统指令摘要、工具 schema 与工具结果片段、会话历史摘要、生图提示词。
- 登录凭据尽量保存在 DSH 的凭据记录中；如果使用旧的配置文件字段，凭据会留在 profile 配置文件中，请自行妥善保管。
- 插件会向站点请求账号余额、签到记录并执行每日签到；这些操作可能产生站点侧记录。
- 本插件不会主动收集遥测或上传数据到第三方服务器；与站点交互时的数据处理受站点自身规则约束。

## 已知限制

- 站点是专有接口，可能随时变更导致插件失效。
- 工具调用是文本协议（`<tool_call>`），因为站点不提供原生函数调用；不同模型的遵从度不同。
- 极长或工具调用密集的会话仍会受站点上下文窗口限制，需要定期锚定。
- 站点内容审核较严格，敏感提示词或搜索结果可能返回 HTTP 400；插件会自动降级重试，但无法保证一定通过。
- 生图模型会消耗站点绘画额度；实测 `gpt-image-2` 每次消耗 15 点绘画额度。
- 不包含对站点未提供/已失效模型的支持；模型可用性以插件过滤后的实时列表为准。

## 开发与测试

项目没有运行时 npm 依赖（使用 DSH 提供的主机模块），测试只依赖 Node.js 内置测试运行器：

```bash
npm run check   # 语法与清单检查
npm test        # node:test 单元测试
```

更多开发约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

### 目录结构

```text
.
├── client.js              # DSH Web 客户端：登录弹窗、状态栏、设置页
├── cordis.patch.yml       # DSH bundle 入口
├── lib/
│   ├── index.js           # 供应商 / 适配器 / Host 路由 / 账号与签到
│   ├── http.js            # 站点登录、模型目录、余额、签到、对话流
│   ├── prompt.js          # 提示词构造、工具披露、搜索摘要
│   └── parser.js          # <tool_call> 解析与畸形 JSON 修复
├── locale/                # 插件展示的中英文元数据
├── docs/                  # 架构说明
├── tests/                 # 单元测试
├── scripts/verify.mjs     # 清单与语法校验
├── icon.svg               # 插件图标
├── README.md / README.en.md
├── CHANGELOG.md
├── CONTRIBUTING.md
├── SECURITY.md
└── LICENSE
```

## 贡献与许可

欢迎提交 Issue 和 Pull Request，请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。安全相关问题请按 [SECURITY.md](SECURITY.md) 私下报告。

本项目基于 [MIT License](LICENSE) 开源。
