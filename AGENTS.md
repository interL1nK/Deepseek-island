# 本工程工作规则

## 工程性质

这是 **1:1 像素级移植**项目，不是重写、不是重新设计。

- 原工程（参考实现，唯一真相源）：`C:\Gemini island`
- 移植版（交付物）：`C:\DeepSeek island\dsh-island`
- 目标平台：DeepSeek Harness（DSH）插件

用户原话：

> 我只需要你把项目每个像素点都一模一样的移植过来，精确每一个像素，动画，构图，颜色，
> 而参考项目里已经拥有了一切，你要做的是照搬，而不是重新设计。

---

## 铁律一：动手前必须先回原工程观察

**每做一个修改、每做一个功能，都必须先回原工程观察一遍。**

这不是建议，是流程的强制前置条件。具体要做的四步：

### 第一步：定位
在 `C:\DeepSeek island\PORTING-MAP.md` 里找到该功能对应的原版文件路径。
找不到就说明对照表要更新——先更新它，再动手。

### 第二步：读原文
打开原版文件，**完整读那一段实现**，不是扫一眼。
确认：
- 它在哪个函数里
- 它的调用者是谁
- 它依赖什么、产出什么
- 有没有相关的 SKILL.md / 常量 / 数据结构

### 第三步：对比
把原版实现与移植版逐项摆出来对比。
优先用工具，不要靠记忆：

```bash
node dsh-island/tools/compare-original.mjs <原版相对路径>
```

它会对同名文件做逐字节对比，并高亮移植版的改动。

### 第四步：判定
按这个优先级决定怎么写：

1. **原版能直接用** → `import` 原版文件，一行不改（首选）
2. **原版只差运行环境** → 写适配器，把环境差异挡在适配器里，原版逻辑不动
3. **原版确实不适用** → 才自己写，且必须在代码注释里写明「为什么原版不能用」

---

## 铁律二：禁止行为

以下行为已经造成过实际损失，明确禁止：

| 禁止 | 后果（真实发生过） |
|---|---|
| 凭记忆写原版逻辑 | 提示词漏掉 `title≤20字`，产出「第1-2节 高等数学·周一·杨琳·明德楼404」这种垃圾标题 |
| 觉得「我这样更好」 | 把「title 必须是原话」写进提示词，模型照抄整句，标题变成「周日到周四每天都要上晚自习」 |
| 重写已有原版模块 | 把原版 360 行的 `planner-bridge.mjs` 重写成 691 行，然后在里面修自己造的 bug |
| 只接一部分接口 | `handleHelperMessage` 15 个分支只接了 9 个，导致勾选/删除/清空/窗口位置全部「不记忆」 |
| 用模拟输入验证 UI | 花大量时间算 DPI、坐标、`SetCursorPos`，而真因是两个窗口叠在一起 |
| 未确认运行时就宣称成功 | 多次「跑通了」然后「还是没效果」，因为 Host 代码要重启 DSH 才生效 |

---

## 铁律三：改动后必须自检

每次改完，逐项确认：

- [ ] 改的文件属于哪一层？（Host / Electron 主进程 / 渲染层 / 共享层）
- [ ] 这一层生效需要重启什么？
  - Host（`dsh-island/plugin/host/*`）→ **必须重启 DSH**，helper 重启无效
  - Electron 主进程与渲染层（`dsh-island/src/src/electron/*`）→ 重启 helper 即可：`node dsh-island/tools/reload.mjs helper`
  - 共享层（`dsh-island/src/src/shared/*`）→ 两侧都要重启
- [ ] 用 `mtime` 和进程启动时间对比，确认新代码真的加载了：

```powershell
Get-ChildItem <改的文件> | Select-Object Name, LastWriteTime
Get-Process -Name "DeepSeek Harness" | Select-Object Id, StartTime
```

- [ ] 原版对应文件如果被改过，确认改动是必要的、且注释说明了原因

---

## 铁律四：数据安全

- 不要用测试脚本直接写真实存储：`planner-store.mjs` 的路径硬编码为 `os.homedir()/.dsh`，**不读 `DSH_HOME`**，所以「临时目录隔离」的测试无效，会污染真实数据。
- 测试只调用纯函数；必须写盘时，先备份、测完还原。
- 用户数据被污染过一次（多出「开会」「高等数学」两条），必须先备份再动手。

真实数据路径：

```
~/.dsh/plugin_data/dsh-island/planner.json
```

---

## 铁律五：验证方式

- 单元测试放在 `C:\DeepSeek island\scratch\`，文件名 `test-*.mjs`
- 每次改动后跑一遍相关的：
  ```bash
  node scratch/test-final-audit.mjs
  ```
- 需要用户手工验证时，**明确告诉他操作步骤和预期结果**，不要自己模拟鼠标键盘。
- 断言失败先怀疑测试写错，再怀疑代码——但两者都要查证。

---

## 已知的环境差异（原版有这个、移植版必须换掉的）

这些是**唯一**允许偏离原版的地方，且必须写注释说明：

| 原版做法 | 移植版做法 | 原因 |
|---|---|---|
| 模型 `read_file` 读截图路径 | 图片作为 attachment 随消息发出 | DSH 的模型读不了图片文件 |
| 模型 `read_file` 读 SKILL.md | `buildSkillHeader` 仍返回 read_file 指令（模型有 `read` 工具，可读 .md） | 行为一致，无需改 |
| `agentapi` 子进程 + transcript 轮询 | `sessionController.prompt` + 事件流 | DSH 的会话模型 |
| `setBounds(height+1)` 强制重绘 | `webContents.invalidate()` | 前者会造成可见抖动 |
| 品牌词 Gemini / Antigravity | DeepSeek / Harness | 用户明确要求 |

---

## 出问题时的排查顺序

1. **先确认代码真的加载了**（mtime vs 进程启动时间）——这是最高频的假故障
2. **再确认环境干净**（是否有多余实例、原版插件是否还在跑）
3. **再对比原版**（`tools/compare-original.mjs`）
4. 最后才怀疑逻辑
