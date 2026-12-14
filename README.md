# dsh-mandarin-thinking

> 让 DSH 里的每一个 agent —— 包括当前会话、后续新会话和全部子代理 —— **始终用简体中文思考（thinking / reasoning），并始终用简体中文回复**。

这是一个 DeepSeek Harness（dsh）host 插件。它用四层机制约束思考语言，避免长对话里读了英文代码、报错或工具输出后整段切回英文。

## 效果

| 场景 | 行为 |
| :-- | :-- |
| 普通对话 | 内部推理与回复均为简体中文 |
| 用户用英文提问 | 先用中文思考，再用简体中文回答 |
| 代码、命令、报错原文 | 按原样保留，但思考过程仍是中文 |
| 用户明确要求英文答复 | 只有答复语言切换，思考语言不变 |
| 子代理 / 后续会话 | 同一全局层，规则同样生效 |
| 读了英文代码、日志、报错后 | 每步动态系统提醒和用户提醒会重新下发中文要求 |
| 对话里已经积累了大量英文 thinking | 本次请求的历史 assistant reasoning 会被清理，不让它继续带偏后续思考 |

## 四层机制

1. **静态系统政策段**（`language:mandarin-thinking`，`order: 9800`）：靠近系统提示末尾的完整中文思考规则，含"长对话防线"和用户追加的 `extraRules`。
2. **每步动态系统提醒段**（`language:mandarin-thinking:step`，`order: 9801`）：每次组装都生成带新 `serial` 的短文本，让 DSH 的系统提示增量机制在每一步再次下发中文要求。这一层是系统级优先级，针对"历史里已经有英文 reasoning 示范"的情况。
3. **每步用户消息提醒**：在 `agent/pre-step` 的最终消息批次末尾追加一条带来源的 `user` 消息（`kind: 'mandarin-thinking'`、`form: 'notice'`），随本步写入会话日志，Chat 记录里可追溯；不动原用户消息。
4. **请求历史思考清理**：在 `llm/stream` 瀑布上构造一份新请求投影（不改 deep-frozen 的原请求，也不改会话日志），去掉历史 assistant 消息里的 `reasoning` 块及其 `replayState`，保留正文、工具调用、工具结果和其他所有消息；用 `WeakSet` 标记副本，确保重新进入 `ctx.llm.stream()` 时直接到 `next()`、不递归。

> 只会影响插件的请求副本；当次新生成的思考内容照常保存在会话日志里，供 UI 展示与回放。

## 安装

### 从 GitHub 安装（固定提交）

```bash
dsh plugin --profile desktop add "git+https://github.com/Kenairuo/dsh-mandarin-thinking.git#<完整 40 位提交 SHA>"
```

包在仓库根目录，带有 `package.json`、`cordis.patch.yml` 与构建产物 `lib/index.js`；也支持通过开放插件市场收录后直接安装。

### 本地链接安装

本机插件目录（与已有本地插件保持一致）：

```
D:\dsh-plugins\dsh-mandarin-thinking
```

安装到 profile（当前是 `desktop`）：

```bat
dsh plugin --profile desktop add link:D:\dsh-plugins\dsh-mandarin-thinking
```

或用桌面版自带 CLI：

```bat
"C:\Users\<你>\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add link:D:\dsh-plugins\dsh-mandarin-thinking
```

安装或改完代码后，在插件管理器里把它停用再启用（或完全重启 DeepSeek Harness）即可重新加载；链接插件不一定会被 HMR 自动重读。

## 配置

默认配置（`cordis.patch.yml`）：

```yaml
- insert:
    - id: mandarin-thinking
      name: dsh-mandarin-thinking
      config:
        enabled: true                 # false 时完全不注册任何层
        strict: true                  # false 时静态政策使用精简版
        remindEveryStep: true         # 第 2、3 层：每步动态系统提醒 + 用户消息提醒
        stripHistoricalReasoning: true # 第 4 层：清理请求副本里的历史 assistant reasoning
        order: 9800                   # 静态政策段顺序；动态段紧随其后为 order + 1
        extraRules: >-
          ……追加在静态政策末尾的自定义规则
```

`order: 9800` 位于 persona prefix（0）、第一方 plan 政策（500）与工具指导之后，且在第一方 `harness:source`（10000）之前。

## 自测

```bash
node test/verify.mjs
```

21 项：默认导出形状与依赖声明、静态段与动态段名称/顺序/插值开关、动态文本逐步变化、关键词完整性、`enabled`/`strict`/`order`/`extraRules`/`remindEveryStep`/`stripHistoricalReasoning` 配置、pre-step 提醒消息格式与冻结、连续两步消息 id 唯一、拒绝/取消时不追加、缺少服务或 `ctx.on` 时安全降级、`stripHistoricalReasoning` 只删 reasoning 并去掉 `replayState`、`llm/stream` 副本改写不递归、无 reasoning 时保持原请求、清理与重复清理。

## 卸载

```bat
dsh plugin --profile desktop remove dsh-mandarin-thinking
```

然后重启 DeepSeek Harness。

## 许可

[MIT](LICENSE) © 2026 Kenairuo
