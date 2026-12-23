# 记忆工坊 · Memory Studio

把 DSH 会话的记忆**压成摘要**、**导出成 ZIP**，或者**直接搬进另一个会话**继续用。

一个插件，两套界面：**dsh-go 手机原生面板** 与 **Harness 网页版侧边栏**。

---

## 功能

### 三种记忆模式

| 模式 | 说明 | 体积 |
|---|---|---|
| **原记忆** | 一字不改，连模型的思考过程和工具调用一起带走 | 最大 |
| **压缩** | 摘要，保留关键决策与进展 | 约 1500 字 |
| **极限** | 只留最不可省的信息 | 约 600 字 |

### 三个操作

- **压缩上下文** — 就地压缩当前会话，把历史折成摘要（需要会话处于空闲状态）
- **导出 ZIP** — 把会话记忆打包成 `memory.md` + `meta.json`
- **迁移到别的会话** — 把源会话的记忆注入目标会话，让它「继承」这段上下文

### 上下文占用显示

会话列表显示每个会话的 **已用 token / 上下文上限 / 占用百分比**，接近上限时变橙、超 90% 变红。

---

## 安装

### dsh-go 手机 App

```bash
dsh plugin --profile web add /path/to/dsh-memory-studio
```

装完在输入框上方会出现「记忆」胶囊，点开就是面板。

### Harness 网页版 / 桌面端

同一个插件包，装进 profile 后侧边栏会出现「记忆工坊」入口。

也可以直接用斜杠命令：

```
/forcecompact                      # 压缩当前会话
/forcecompact export [raw|compact|extreme]
/forcecompact migrate <会话id> [raw|compact|extreme]
```

---

## 会话级记忆隔离（可选）

Magic Context 的 `project-memories` 是**按工作目录共享**的——同一个项目下所有会话看到同一份记忆。

把 A 会话的完整历史注入到 B 会话后，B 会话仍然会看到本项目其它会话的记忆（比如另一个插件的开发记录），模型容易被带偏，聊几轮就开始聊别的。

本插件在迁移时会**自动把目标会话写进排除列表**，让它不读项目记忆。

前提是先给 Magic Context 打一个补丁：

```bash
node tools/patch-magic-context.js
```

补丁做了三件事：

1. 读 `magic-context-dsh.config.memory.excludeSessions`
2. 命中列表的会话，召回结果被清空
3. `<project-memories>` 不再渲染

配套命令：

```bash
node tools/patch-magic-context.js --check    # 查状态
node tools/patch-magic-context.js --revert   # 回滚
```

> **重装 Magic Context 后需要重新运行一次。** 补丁会备份原文件（`pre-step.js.bak-<时间戳>`）。
>
> 补丁失败会明确报错并给出手动修复方法，不会静默。

---

## 配置

`cordis.patch.yml` 里可以手动指定排除列表：

```yaml
- id: dsh-memory-studio
  name: dsh-memory-studio
  config:
    memory:
      excludeSessions:
        - session-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

环境变量：

| 变量 | 作用 |
|---|---|
| `DSH_HOME` | DSH 主目录，默认 `~/.dsh` |
| `DSH_PROFILE` | 当前 profile 名，用于定位 `cordis.patch.yml` |
| `DSH_EXPORT_DIR` | 覆盖导出目录 |
| `DSH_MAGIC_CONTEXT_DIR` | 显式指定 Magic Context 包位置 |

---

## 开发

```bash
# 语法检查
node --check lib/dsh-go.js

# 官方检查器（dsh-go 视图协议）
node "$DSH_HOME/skills/dsh-go-plugin/kit/bin/check.mjs" . --load --lang zh
```

### 代码结构

```
lib/index.js        环境分发（dshGo 服务存在 → 原生面板；webServer 存在 → Harness）
lib/dsh-go.js       dsh-go 原生面板，完全自包含
lib/harness.js      Harness 斜杠命令 + HTTP 接口，完全自包含
client.js           Harness 侧边栏页面
tools/              Magic Context 补丁脚本
```

`dsh-go.js` 与 `harness.js` **互不 import**，各自内联了一份工具函数。改一边不会碰坏另一边。

---

## 许可

MIT © 2026
