---
name: write-snapshot-test
description: 为 dstag server 编写或更新 MoonBit 快照测试。适用于 Router/Worker trajectory、system prompt、tools、session journal 等可读结构化输出。
---

# Write Snapshot Test

Use this skill when adding or updating MoonBit snapshot tests in dstag.

## 核心原则：测试必须可读

测试是给 maintainer 阅读的行为说明书，不只是给机器执行的断言集合。

- Arrange 让读者看懂输入是什么。
- Act 保持简短，直接调用被测行为。
- Assert 呈现完整、真实的输出契约，不让读者脑补结果。
- 快照内容应该让 reviewer 能直接理解系统行为；不要为了缩小 diff 而牺牲可读性。

## 决策：用哪种断言

| 场景 | 用 | 原因 |
| ---- | -- | ---- |
| Router/Worker trajectory、system prompt、tools、session messages | `@trajectory_snapshot` + `inspect(...to_yaml())` | 这是 dstag 目前的 canonical readable rendering，能隐藏 timestamps、ids、usage 等实现噪音，同时保留完整语义轨迹。 |
| 完整文本、XML、Markdown、JSONL 输出 | `inspect(value)` | 文本形状本身就是契约。 |
| `Json` 或 JSON 本身就是真实输出契约的结构 | `json_inspect(value)` | 直接展示实际 JSON，适合 reviewer 阅读。 |
| 内部结构化对象，且 JSON 不是生产契约 | `derive(Debug)` + `debug_inspect(value)` | 直接读对象形状，不引入临时 projection，也不暗示它有 JSON API 契约。 |
| 计数、id、状态等等量关系 | `assert_eq(a, b)` | 有明确预期时最直接。 |
| 布尔分类/判定函数 | `assert_true(f(x))` / `assert_false(f(x))` | 谓词本身就是被测契约。 |
| 输出中某个独立数据库 invariant | 直接查询后 `assert_eq` | invariant 本身就是测试主题时可读；不要重复 snapshot 已经覆盖的信息。 |

禁止用这些写法替代输出契约：

- `assert_true(text.contains("..."))`
- `assert_true(text.starts_with("..."))`
- 把 `contains` / `length` / `starts_with` 包进 tuple 后 snapshot
- 手写预期数组或字符串来模拟结构化输出

`contains` 只告诉读者“某处大概出现了某个片段”，却不能让读者看到真实输出。重要输出要么完整 snapshot，要么重新划分被测边界，让它成为可以完整呈现的小输出。

## 不要写 ad hoc test projection

不要为了让对象“能断言”而在测试里临时 `map`、挑选字段、重排字段或构造替代形状。projection 会带来两个问题：

1. 读者必须先理解 projection，才能知道测试到底检查了什么。
2. projection 可能隐藏真实输出里的关键差异，让快照看起来稳定但语义已经变化。

如果对象读起来不清楚，优先修正表示方式：

- Agent trajectory 使用 `@trajectory_snapshot` 这类 canonical renderer。
- 内部对象使用 `derive(Debug)` + `debug_inspect`。
- JSON 是真实契约时使用 `derive(ToJson)` + `json_inspect`。
- 如果输出仍然无法完整、稳定、可读地呈现，说明它可能不适合 snapshot；改用明确的相等性断言或调整被测边界。

`derive(Debug)` 不会引入生产 JSON 序列化契约，因此比为了测试而补 `derive(ToJson)` 更适合内部结构。但 `derive(Debug)` 不是脱敏机制：不要在快照里放真实 token、private key、cookie、安装密钥或凭据；测试夹具应使用 dummy secret，类型设计上也应尽量把凭据材料与可展示配置分开。

## Agent trajectory 的标准模式

Router 和 Worker session 的快照优先使用 `@trajectory_snapshot`：

```moonbit
async test "router snapshot exposes system prompt, codemode, and hosted tools" {
  let journal = @agent_session.InMemorySessionJournal()
  let llm = @faux.FauxLLM()
  llm.set_responses([@faux.faux_message([@faux.faux_text("done")])])
  let session = @router_agent.new_router_session(
    llm,
    journal~,
    vm_launcher=() => TestVm::{ requests, },
    tools=[read],
    identity=@channels.RouterName::parse("rc1"),
    purpose="Shared workspace background.",
    instructions="Keep replies internal.",
  )
  session.prompt([{ content: [Text("route")], timestamp: 1, }])
  inspect(
    @trajectory_snapshot.Snapshot::from_entries(
      journal.get_entries(),
      system_prompt=session.system_prompt(),
      tools=session.tool_definitions(),
      hosted_tools=session.hosted_tools(),
    ).to_yaml(),
    content=(...),
  )
}
```

需要覆盖多轮行为时，用 scripted `@codemode.VmChannel` 编排工具调用顺序，用 `@faux.FauxLLM` 固定模型响应。快照应展示完整消息轨迹，而不是只检查某个工具是否被调用。

## 输入也要可读

可读性不只属于 snapshot。测试输入如果是领域文档，就不要写成一行转义后的 JSON 字符串；应使用能体现领域结构的 builder 或文本格式。例如 Eval/Trigger 输入可以用 `eval_prompt(...)` 这样的 helper 生成 XML-ish 文档，让读者直接看到：

- 这是哪个 Eval。
- Trigger 的 id、kind、thread、actor、time 是什么。
- 用户文本是什么。
- 它是否 addressed/required。

输入 builder 是 Arrange 的一部分，应该帮助读者理解输入；它不能替代输出断言，也不能筛选或改写被测输出。

## 确定性规则

快照测试只有在每次输入产出相同输出时才有意义。

- 模型响应：使用 `@faux.FauxLLM()` 固定响应序列。
- 工具交互：使用 scripted `@codemode.VmChannel` 或确定性的 fake tool。
- 时间：prompt 使用固定 `timestamp`；需要业务时间时传入固定时间字符串或固定 `now`。
- id：Router、Thread、Trigger、Ticket、Eval 使用固定测试 id。
- 工作目录：Worker session 使用固定 `cwd`，例如 `/work`。
- Journal 元数据：不要直接 snapshot raw entries 中的随机 id 和真实 timestamp；使用 `@trajectory_snapshot` 的 canonical rendering。
- PostgreSQL/testcontainers：不要让容器连接串、自增 id、真实时间进入快照。若无法自然避免，这个输出不适合 snapshot。

## 更新 baseline

优先只更新目标测试文件或目标测试：

```bash
cd server &&
  moon test --update --target native router_agent/session_test.mbt \
    -f 'router snapshot*'
```

涉及数据库测试时先启动 Docker。更新后运行：

```bash
just native-test
just check
```

然后：

1. 用 `git diff` 逐项审查 snapshot 变化。
2. 确认每个变化都是预期行为变化，而不是时间、id、路径、顺序等噪音。
3. 把 snapshot 更新与行为变更放在同一个 commit。
4. 不要为了“让测试过”而批量更新不相关快照。

## 与其他测试边界的分工

- Router/Worker trajectory、system prompt、tools、codemode 交互：优先 snapshot。
- 数据库权限、计数、幂等性、状态迁移：用直接、明确的相等性或模式断言；不要用 snapshot 代替业务 invariant。
- 浏览器和 API 的端到端行为：使用 `e2e` Cucumber 场景。
- 用户可见行为若需要完整语境，优先放在 e2e feature，不要把端到端流程压缩成后端快照。
