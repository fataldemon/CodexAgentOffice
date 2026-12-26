# 开发与维护

## 运行入口

使用 64 位 Python 3.10+。核心仅依赖标准库，静态前端无 npm 安装步骤。以下命令在仓库根目录运行。

```powershell
python -B -X utf8 -m codex_agent_office --version
python -B -X utf8 -m codex_agent_office --check
python -B -X utf8 -m codex_agent_office --project "D:\Projects\Example" --check
python -B -X utf8 -m codex_agent_office --demo
python -B -X utf8 -m codex_agent_office --port 17740 --no-browser
```

`--check` 仅读目录，不注册快捷入口。没有索引和日志时返回非零，普通启动仍可使用示例和预留工位。可设置进程级 `CODEX_HOME` 和 `LOCALAPPDATA` 来隔离测试数据。不要改写真实索引。源码安装后也可用 `agent-office` 命令运行。若开发版与免安装版版本号相同，开发时指定另一个端口，避免复用已启动实例。

## 结构

| 文件 | 责任 |
| --- | --- |
| `launch.py` | 命令行、单实例复用、启动和本机数据目录 |
| `office.py` | 回环 HTTP、受限项目路由、媒体预览、静态文件白名单 |
| `workspaces.py`、`project.py`、`log_index.py` | 只读目录、派生关系、侧边栏、仅日志模式 |
| `streams.py`、`meter.py`、`evidence.py` | 可见事件、用量增量索引、项目内证据 |
| `roles.py`、`seating.py`、`workflows.py` | 简称建议、本地工位、分工、修订冲突与可选文档适配 |
| `static/intake.js` | 项目接管、实时关系、批量校对和受用户选择控制的任务登记 |
| `briefing.py`、`analyst.py`、`static/analysis.js` | 项目内摘录、按需调用 Codex、结果校验、职责和独立草稿 |
| `demo.py` | 在临时目录构造虚拟数据，用同一接口演示完整流程 |
| `static/` | 首页、工位、用量、任务表、分工图和导出 |

接管页沿用项目级 `/api/overview`，根据 Codex 父子关系、附属关系和有明确来源的来信构建观察视图。只从指定消息类型和完整的送达记录解析来信。普通聊天里的会话链接或引用不能生成连线。历史索引查询限于近期窗口，日志按游标读取。来信仅在两端都属于当前项目时展示。

批量校对仅把变更字段写入本机 `seats.json`。任务登记需要在编辑器里确认并保存，使用来源标识避免同一条消息重复导入。不把观察视图写成计划。自有文档适配可在本机项目设置目录的 `profile.json` 填写 `roster`（会话 ID 到职责名）、`short`（职责名到简称）和 `sections`（分区到职责名数组）。启动时读取，不能通过此映射拉入其他项目的主会话。普通项目省略该文件即可。

首页 `/` 只请求项目摘要。项目地址 `/p/<key>/` 使用规范化目录路径的稳定标识，相同项目在不同标签中共享本地方案。各项目目录独立，`demo` 专用于示例，`inbox` 表示未归入项目的会话。切换目录不会启动新进程。只读访问真实 SQLite 时使用 URI 的 `mode=ro`。目录版本变更后会重新发现最新状态库。没有状态库时，从 `sessions/YYYY/MM/DD/rollout-*.jsonl` 的首条元数据和可用的 `session_index.jsonl` 建立内存目录。

## 回归与发布

项目级 `/api/analysis` 用 `preview` 固定输入，返回临时编号和预览令牌。`run` 需要同一令牌、本机检测到的 CLI 和显式用量确认。`import` 使用同一证据校验。调用遵循 [Codex 非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode)，在独立临时目录用标准输入和 JSON Schema，指定只读、临时会话并关闭搜索、子 Agent、应用、钩子、图像查看与生成、目标和 shell 工具。使用当前 CODEX_HOME 的登录，忽略用户配置和继承的 API 环境变量。所需选项不可用时，改用手动导入。测试替换进程边界，不请求在线推理。

输入抽取走本机历史库的首尾窗口。历史不全时补读 JSONL 开头和最近 12 MiB 的可见事件。主会话和侧边会话若缺少两条近期要求，再以 4 MiB 分块向前寻找用户要求与来信，最多回读 128 MiB。分叉前继承的指令不进入当前工位的任务候选。这里的采样无法覆盖所有旧指令。

每批最多 28 个有依据的会话，按条目长度提前分批。原始会话 ID 与关系方向留在本机。模型仅用证据编号分类。整次分析完整校验后写入 `analysis.json`，不会改工位设置或已有工作流。

测试使用临时项目和虚构的会话、证据与用量，无需真实 Codex 账号。JS 测试使用 Node 18+ 内置的测试运行器。

```powershell
python -B -X utf8 -m unittest discover -s tests
node --test tests/test_graph.js
python -B -X utf8 -m scripts.release --out dist\source
```

完整的 Windows 构建需要 x64 Python 和 PyInstaller 6。仓库附有预编译图标，无需修改 PowerShell 策略。只有修改标志时才需要用支持 WPF 的 PowerShell 重新生成图标。

```powershell
python -m pip install "pyinstaller>=6.11,<7"
python -B -X utf8 -m scripts.release --windows --out dist\release
python -m pip wheel . --no-deps --wheel-dir dist\wheels
```

每次选择未被使用的输出目录。打包程序会按明确清单生成源码 ZIP、Windows 单文件应用 ZIP 和 SHA-256 清单。新增模块要同步维护 `scripts/release.py` 的清单，新增前端资源还要登记 `office.PUBLIC`。安装包只携带程序、操作指南和依赖说明。程序原生支持的图片由浏览器读取，源码模式可通过 Pillow 生成缩略图。

## 可选的项目回报

普通项目无需配置。需要让会话卡片读出项目原有的 Markdown 回报时，在本机应用数据中的 `projects/<key>/profile.json` 手工填写如下结构。地址栏中 `/p/` 后面就是项目标识。只配置自己信任的本地文件，改完后重启办公室。

```json
{
  "reports": "docs/reports",
  "sections": {"研发": ["前端", "测试"]},
  "short": {"前端": "界面"}
}
```

例中由项目自行维护 `docs/reports/README.md`。每行放一个会话和对应回报文件的链接，例如 `[界面](codex://threads/会话ID) [查看回报](前端.md)`。将占位词换成实际 ID。只关联已属于这个项目的主会话。回报示例为 `【停工回报】前端｜已交付｜[原型](../../mock.html)｜待复核｜测试组`，最新放在前。没有对应回报时仍可按会话记录查看进展。预留、分工、任务和验收记录可直接在界面操作。

## 维护约定

不提交用户的工位、会话、输出、真实路径、账号信息和本地缓存。不要给示例复用真实会话的 ID 或内容。发布前测试空目录、带空格的路径、重复启动、日志模式、项目切换、保存重开、子 Agent 和跨项目预览隔离。更新版先核对本机记录格式，无法判断的字段留空。
