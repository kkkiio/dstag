# Router Agent 的消息回执与输入提示

在频道里问「@ds 帮我查一下登录失败的原因」，消息时间旁的小勾表示 DS 已处理这条请求。即使调查刚刚开始，只要转交成功，你就会看到这个勾。调查结果会稍后发到原来的 Thread。

## Sub-features

| 标识 | 你看到的提示 | 它表示什么 |
| --- | --- | --- |
| `agent-progress-processing` | 消息时间旁的 👀 | Router Agent 正在处理这条点名它的消息。 |
| `agent-progress-handled` | 时间旁的绿色小勾 | DS 已作答、成功转交要求，或处理了停止请求。有文字回复时也保留小勾。 |
| `agent-progress-failed` | 时间旁的 ❌ | DS 无法处理这条请求，或没有给出回应。 |
| `agent-progress-typing` | 输入框上方的 DS is typing… | DS 正在处理这个对话中的消息，或整理要发回这里的结果。 |
| `agent-progress-details` | Thread 首条消息下的简短状态 | 可选。显示 DS 正在处理、已结束本轮、已转交、已接受停止请求、未能处理或没有回复。 |

## How to get to it (user POV)

1. 在启用 DS 的频道发「@ds 查一下登录失败的原因」。在这条消息旁看回执。
2. 打开 Thread，接着问「查到哪了？」。DS 可以直接回答，普通追问不会多一个勾。
3. 如果希望这条追问也有独立回执，发「@ds 也检查一下平板」。新的小勾留在这条追问旁，第一条消息的回执保持原样。
4. 要看简短状态，频道所有者或管理员可在 **Channel settings → Router → Progress details** 选择 **Show concise details in threads**。默认的 **Hidden** 只隐藏简短状态。

## Driving it with control-dstag

Preconditions:

- 运行 `control-dstag launch`，确认 `#general` 已启用 DS 和 reviewer。

- **开启简短状态.** `control-dstag browser click --role button --name 'Open #general settings'` → `control-dstag browser click --role tab --name Router` → `control-dstag browser check --role radio --name "Show concise details in threads"` → `control-dstag browser click --role button --name 'Back to #general'`. 回到聊天页。
- **查看回执.** `control-dstag agent prompt --text "check sign-in"` → `control-dstag browser wait --post "@ds check sign-in" --role img --name "DS handled this message"`. 原消息的时间旁出现处理回执。
- **核对回复.** `control-dstag browser wait --thread --text "Reviewed the request"` → `control-dstag browser snapshot`. 在同一 Thread 中查看 DS 的回复和简短状态。
- **添加成员表情.** `control-dstag browser click --post "@ds check sign-in" --title "Add reaction"` → `control-dstag browser click --post "@ds check sign-in" --role button --name "✅" --exact` → `control-dstag browser wait --post "@ds check sign-in" --role button --name "✅ 1"`. 成员表情计数为 1，原处理回执仍在。

## Gotchas

- 处理回执表示 DS 已处理或转交请求，结果要看 Thread 里的回复。
- 快速回复时可能看不到输入提示。未观察到的临时状态和失败路径要单独标注。
