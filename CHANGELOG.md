# 变更记录

## 1.0.0 — 2026-12-22

首个公开版本。

### 功能

- **三种记忆模式**：原记忆（含思考过程）/ 压缩（约 1500 字）/ 极限（约 600 字）
- **压缩上下文**：就地压缩当前会话
- **导出 ZIP**：`memory.md` + `meta.json`
- **迁移注入**：把源会话记忆写进目标会话
- **上下文占用显示**：会话列表显示已用 token / 上限 / 百分比，分级配色

### 双端适配

- **dsh-go 原生面板**：胶囊 + 面板 + 动作，走 `dshGo.panel` 协议
- **Harness 网页版**：斜杠命令 `/forcecompact` + 侧边栏页面 + HTTP 接口
- 两端代码完全独立，改一边不影响另一边

### 会话级记忆隔离

- 迁移时自动把目标会话写进 Magic Context 的 `memory.excludeSessions`
- 附带补丁脚本 `tools/patch-magic-context.js`（`--check` / `--revert`）
- 失败时明确报错并给出手动修复方法，不静默

### 可移植性

- 无硬编码路径：`DSH_HOME` / 插件位置 / 导出目录全部动态推导
- 支持 `DSH_EXPORT_DIR`、`DSH_PROFILE`、`DSH_MAGIC_CONTEXT_DIR` 环境变量

### 修复

- Harness 侧迁移时传短 id 而非会话标题
- 重复注入的幂等保护
- `readFileSync` 缺失导致隔离登记静默失败
