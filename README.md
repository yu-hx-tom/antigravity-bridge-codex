# Antigravity Bridge Codex

Windows 本地桥接工具，用于登录和管理 Antigravity Google 账号、为不同账号分配独立代理通道，并将可用模型接入 Codex 或其他支持 OpenAI 兼容接口的应用。

## 下载与启动

1. 从 [Releases](https://github.com/yu-hx-tom/antigravity-bridge-codex/releases/latest) 下载最新版压缩包。
2. 完整解压压缩包，不要只复制其中的 EXE。
3. 双击 `AntigravityCodexBridge.exe` 启动。

支持 Windows 10/11 64 位。

源码运行和构建需要 Node.js 24 或更新版本（包含 `node:sqlite`）；便携包自带 Node，无需另行安装。

本地开发验证：

```powershell
npm ci
npm run check
npm test
npm run build:exe -- --output=dist-local
```

构建目录应使用未占用的 `dist-*` 目录。升级时先完整退出旧 Bridge，再启动新包；不要只替换 EXE。

## 数据与恢复安全

- 切换模型提供商不自动改写任务数据库或删除会话日志；不同来源的历史保留原值。
- 接管仅修改需要的路由配置，保留用户的 MCP、功能和 Windows sandbox 设置。
- 恢复失败会明确报错并保留备份；不要在备份损坏时继续接管或手动删除备份。
- 同时只允许一个 OAuth 登录。重新授权后若无法唯一识别账号，会保留原绑定并提示在账号列表中确认出口。
- 桌面端口显示为只读；需要自定义时在启动前设置 `BRIDGE_PORT`。发现其他程序占用端口时不会强行终止它。

本次修补范围和验证边界见 [修复说明](docs/修复说明-2026-09-17.md)。

## 配置独立代理通道

1. 打开“代理配置”。
2. 导入订阅链接，点击“解析并优选节点”。
3. 点击节点右上角的闪电按钮可以单独测速，也可以刷新全部节点延迟。
4. 选择需要使用的节点，点击“一键应用独立通道”。
5. 默认最多启用 5 个通道，使用 `17892～17896` 端口；也可以在页面中调整数量或手动设置端口。
6. 通道数量应以代理服务商允许的设备数、并发连接数及服务条款为准。

订阅、节点、选择结果和最近一次测速会保存在本机，重新启动后不需要再次导入。

## 登录账号并使用 Codex

1. 在“账号与额度”中点击“登录 Google 账号”。
2. 为账号选择已经启用的独立通道，再完成浏览器登录。
3. 不同账号可以绑定不同节点和端口。
4. 在仪表盘选择模型，点击“启动 Codex”。

## 接入其他应用

Bridge 提供 OpenAI 兼容接口，可以把 Antigravity 中可用的 Gemini 等模型接入其他本地应用。

目标应用需要同时满足：

- 支持 OpenAI 兼容接口；
- 允许自定义 API Base URL；
- 允许填写自定义 API Key；
- 允许输入或获取自定义模型名称；
- 与 Bridge 运行在同一台电脑。

在目标应用中填写：

```text
API Base URL：http://127.0.0.1:8787/v1
API Key：Bridge 设置中显示的本地密钥
模型：从模型列表中选择，例如 gemini-3.7-flash-high
API 格式：OpenAI
```

使用期间请保持 Bridge 正在运行。如果应用会自动在地址后添加 `/v1`，则将 API Base URL 填为 `http://127.0.0.1:8787`。
