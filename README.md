**简体中文** | [English](README.en.md)

# BattleCityBot

**FC 红白机《坦克大战》的反应式 AI bot：零神经训练，35 关全部达标，原速实时可玩。**

游戏逻辑基于 1985 年 FC 版《坦克大战》（Namco）的 clean-room 网页重写，目标是做一个能在随机种子下打通全部 35 关的 AI。不用 PyTorch，不用 CUDA，不用神经网络——用影子环境里的确定性 rollout 做短视界搜索，配合可复用的导航原语。带一个科幻风格的实时网页界面：左边是像素还原的 FC 原版游戏，右边是 AI 每一步的决策依据。

![实时运行界面：左侧 FC 原版游戏，右侧 AI 决策面板](docs/hero-running.png)

---

## 它做到了什么

| 指标 | 结果 | 说明 |
|---|---|---|
| **35/35 关达标** | 全部 ≥80% | 12 个弱关 + 23 个普通关，各 30 随机种子 × 2 批独立验收 |
| **弱关最低通过率** | 24/30（80%） | 最难的两关 L17 / L32，其余 29–30/30 |
| **两批一致性** | 无回退 | seeds 1–30 与 101–130 两批全部达标 |
| **决策延迟** | 均值 4.83 ms / P99 14.57 ms / 最大 21.08 ms | 13 关 35,774 次决策，实时预算 33 ms |
| **实时帧率** | 60 game-fps | 漂移补偿时钟，锁定原速播放 |
| **确定性** | 逐字节一致 | 13 关三轮独立运行 actionSha256 完全相同 |

所有数字来自仓库内 `eval/runs/` 的评测 JSON，可自行复跑核对：

```bash
node eval/sweep_parallel.mjs        # 全 35 关批量评测
node eval/batch_eval.mjs --bot bot/gateB.mjs --level 1 --seeds 30
```

最终聚合结果：`eval/runs/sweep-gateB-final-35.json`（`allOk: true`）；无负载计时：`eval/runs/decide-clean-seed1.json`。

---

## 快速开始

**零依赖运行**（只需 Node.js 18+，无需 `npm install`）：

```bash
node server/live.mjs
# 打开 http://127.0.0.1:8765
```

点顶部「开始」即开打。可点时间轴任意关卡直接跳关，也可指定种子。左侧是游戏，右侧实时显示：战况、本帧决策（含耗时与决策来源）、时间回看、敌情明细、事件流。支持中英文切换、音量控制、暂停与重开。

**不想装 Node？** 从 [Releases](https://github.com/abc1317679842-ui/BattleCityBot/releases) 下载平台便携包，解压即跑：

- `BattleCityBot-Windows-Portable.zip`（43 MB）
- `BattleCityBot-macOS-Portable.zip`（83 MB）
- `BattleCityBot-Linux-Portable.zip`（95 MB）

批量评测、无头模拟器同样零依赖：

```bash
node game/headless/build_headless.mjs   # 从原版 game.js 可复现生成无头版本
node game/tests/smoke_test.mjs          # 7 项冒烟：35 关加载 / 确定性 / 存读档 / 吞吐
```

---

## 怎么做的

一句话：**把"训练一个网络"换成"在完美模拟器里算几步"。**

游戏代码本身就是确定性模拟器，所以直接拿它做前视搜索，比让网络慢慢逼近策略更可控、更可调试。

```
game/original/   原版源码与关卡数据（永不改动）
game/headless/   种子化 RNG + rAF 解耦 + save/load + 全状态 aiState
bot/gateA.mjs    短视界 MPC：5 个候选方向 × 40 帧影子 rollout
bot/gateB.mjs    弱关专用：初始化影子策略选型 + 复用导航原语
eval/            批量评测 / 全关扫描 / 确定性验证 / 回放日志
server/live.mjs  零依赖实时服务（SSE 快照 + 60fps 驱动 + worker RPC）
frontend/        原生 HTML/CSS/JS 科幻界面（无构建步骤）
tools/guards.mjs 静态 + live 回归护栏（16 项断言）
```

**bot 的两个关键设计：**

1. **影子环境实测，不靠启发式打分猜。** `gateA` 对每个候选方向做完整快照 + RNG 的 40 帧 rollout，用实际结果（通关 / 基地存活 / 命数 / 击杀）评分；钢墙遮断与可破砖墙严格区分，避免隔着钢墙对射到超时。
2. **弱关用"初始化选型"，把慢计算挪出实时循环。** `gateB` 在每关开始时于外层完整 episode 里逐个试跑候选策略池，只有实际通关的候选才采用；正式运行阶段 `decide()` 保持均值 4.83 ms，不牺牲实时性。

原版 `game/original/` 从头到尾没有被修改过——所有能力都通过外部 bot 与无头镜像实现。

---

## 设计取舍：为什么是这个方案

这个项目换过两次方向，现在的样子是被失败逼出来的。**第一个方案（纯视觉 PPO）的完整复盘——选型理由、进展、踩坑、停止判断——单独写在 [docs/第一个方案的复盘.md](docs/第一个方案的复盘.md)**，这里只留结论：PPO 在本作上有结构性障碍（局部最优吸引子 + 公开先例全部受限 + 自身累计 2,400 万步仍不进步），继续堆网络和数据是在给研究赌注续命，于是换成搜索。

### 为什么搜索能成

把"训练一个网络"换成"在完美模拟器里算几步"——游戏代码本身就是确定性模拟器，直接拿它做前视搜索，比让网络慢慢逼近策略更可控、更可调试。

第一版 FSM 手调优先级栈（保命 > 守家 > 杀敌 > 道具 > 巡逻）迭代 9 轮，第 1 关通过率在 6.7%→30%→20% 之间摆动，始终不收敛——修一个失败模式就冒出另一个。真正的突破是换成**影子环境实测**：拿完整快照 + RNG 在克隆环境里把每个候选方向真实跑一遍，用实际结果打分，取代互相打架的启发式。第 1 关才从 20% 跳到 30/30。

其后弱关又暴露新问题：通用策略在钢墙 / 冰面 / 水地形上失效，硬编码守位则会在别的关翻车。于是有了 `gateB` 的**初始化影子选型**——慢计算放在开关卡时做，实时循环里只留下已经验证过的策略。这才是现在 35/35 全过的来源。

### 三条贯穿始终的原则

- **不赌研究，只做工程**：每个失败都能用 save/load 回放定位到具体启发式，而不是"loss 不降但不知道为什么"。
- **单变量消融**：早期踩过"两个变量一起改、结果好了也不知道是哪个起作用"的坑，之后每次只动一个点。
- **护栏固化历史坑**：界面改了十几轮，反复出现"看不见的退化"（死写入、护盾图形变异、按钮状态不同步）。`tools/guards.mjs` 把这些坑固化成 16 项断言，每次改动后跑一遍。

---

## 已知限制

- 通过率只证明 `seeds 1–30` 与 `101–130` 这 60 个种子，**不代表任意种子**。
- `decide` 延迟是在无其他负载时测的；与批量评测并行时会因 CPU 争用而虚高。
- 弱关的初始化选型墙钟较长（L32 约 67 秒、L33 约 65 秒），不计入 `decide` 延迟，但切换关卡时会等待。
- Linux / macOS 便携包未做真机验收（只校验了脚本语法与可执行位）。
- **图形资源不是原创**：`chr_all.png` 等图集由原版 CHR ROM 导出，版权归 Namco。MIT 许可只覆盖代码，不覆盖这些图形。

---

## 目录

```
docs/            截图与技术记录
game/original/   原版源码与解码后的关卡数据
game/headless/   可复现的无头模拟器构建
bot/             noop / random / FSM / gateA / gateB
eval/            评测器与 eval/runs/ 下的全部原始结果
server/          实时运行器与 bot worker
frontend/        零构建科幻网页界面
tools/           打包脚本与回归护栏
dist/            便携包构建产物（发布见 Releases）
```

---

## 许可

**MIT** —— 全文见 [LICENSE](LICENSE)。

`game/original/` 保留了上游 [vgrichina/battlecity](https://github.com/vgrichina/battlecity) 的 MIT 许可与署名。

> 一个例外：`frontend/assets/chr_all.png` 等图块由原版 CHR ROM 导出，版权归 Namco，不在 MIT 授权范围内。要严格规避，需替换为自行重绘的版本。

---

## 致谢

这个项目不是从零开始的，以下来源值得明确感谢：

- **[vgrichina/battlecity](https://github.com/vgrichina/battlecity)** —— 本项目的 `game/original/` 基于这个仓库的浏览器重写版与逆向工程成果。其 6502 反汇编、关卡数据解码、clean-room web 实现是整个项目的地基。MIT 许可，版权归原作者；我们保留了原 README 与源码头部的出处标注。
- **Namco / Bandai Namco Entertainment** —— 《坦克大战》(バトルシティー, 1985) 原作版权方。本项目不包含 `.nes` ROM 文件，但仓库内的 `chr_all.png` 等图块图集确实是从原版 CHR ROM 导出的——图形版权仍归 Namco，这里如实标注，不假装是自制素材。
- **JEV 控制器作者** —— `game/original/` 里保留的 JEV 战术规划、本地实时控制器与中文战斗面板来自上游的后续工作；本项目只复用其中的导航纯函数（`navigation.mjs`），未改动该文件。
- **公开先例的研究者** —— UPM 的 SB3-PPO 硕士项目、Stanford CS221、sb3-contrib #224 的讨论、munhouiani/AI-Battle-City、以及社区里的 FSM bot 实践。它们的失败与成功都为本项目的路线选择提供了证据——没有这些公开的探索，"换成搜索"这个决定不会这么早做出来。

如果遗漏了任何来源，欢迎指出补上。
