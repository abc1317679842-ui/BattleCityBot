# Battle City + JEV AI Controller

本项目基于 [vgrichina/battlecity](https://github.com/vgrichina/battlecity)，增加 JEV 战术规划、本地实时控制器和中文战斗面板。原版逆向分析、游戏实现及其提交历史保留在本仓库中。

**视频演示：** [JEV 大模型玩《坦克大战》｜YouTube](https://www.youtube.com/watch?v=7ofrZrXpcI4)

- **JEV 负责战术目标**：根据游戏内部导出的结构化状态选择射击位、拦截或拾取道具；不是通过屏幕截图控制游戏。
- **本地脚本负责实时操作**：寻路、瞄准、躲避子弹和紧急基地防守。没有配置密钥时使用本地防守策略，界面会区分策略来源。
- **新增界面**：战术目标、实际执行动作、基地及武器状态、战斗事件时间线；不展示模型私有推理。
- **运行**：安装 Node.js 20 或更新版本，执行 `npm ci`、`npm start`，访问 `http://127.0.0.1:8000/?ai=1`。默认只监听本机。
- **密钥**：仅从服务端环境变量读取。配置示例见 [`.env.example`](.env.example)；程序不会自动读取 `.env`。不要将真实密钥写入源码或提交到 Git。
- **测试**：`npm test` 执行寻路和弹道单元测试。`test/*smoke.mjs` 等浏览器脚本需要单独启动游戏服务及启用 CDP 的 Chrome，不包含在 `npm test` 中。

下面保留原项目介绍，并补充 JEV 启动与控制方式。文中的原版在线试玩地址运行的是原作者版本，不包含本仓库新增的 JEV 控制器。

## Original project: reverse engineering

Annotated 6502 disassembly of Namco's Battle City (Famicom version, 1985) and a from-scratch browser reimplementation.

### [Play at battle-city.berrry.app](https://battle-city.berrry.app)

## Original Game

**Battle City** (バトルシティー) is a 1985 Namco arcade/Famicom tank-combat game — players defend their eagle base against waves of enemy tanks across 35 stages, with a two-player simultaneous mode and a built-in stage construction editor. Released for the Famicom on September 9, 1985.

The Famicom version (`battlecity_famicom.nes`) is mapper 0 (NROM), 16 KB PRG + 8 KB CHR, 24,592 bytes total.

## What's in this repo

- **Annotated 6502 disassembly** — `dis.py` reads `labels.csv` (249 labeled addresses) and produces commented disassembly of any region of the unpacked PRG.
- **Reverse-engineering notes** — [`REVERSE.md`](REVERSE.md) is the master document: ROM layout, data-range map, decoded subsystems (NMI handler, palette engine, entity tables, AI, sound, hi-score entry, result screen).
- **Asset extractors** — Python scripts decode CHR tiles (`extract_tiles.py`), level maps (`extract_level_maps.py`), enemy tables (`decode_enemy_table.py`), and the eagle/wall sprite layout (`decode_eagle_wall.py`).
- **Web reimplementation** — `web/` contains a self-contained JS port: `game.js`, `levels.js`, `sound.js`, plus a tile viewer and an architecture browser.
- **Cross-reference tools** — `xref.py` finds all callers/writers of any address; `search_bytes.py` locates byte patterns; `dump_strings.py` extracts string tables.

## Project Structure

```
battlecity/
├── REVERSE.md                  Master RE document — ROM layout, data ranges, decoded routines
├── labels.csv                  Address → label table (249 entries)
├── instruction_set.py          6502 / 2A03 opcode database
├── dis.py                      Annotated disassembler (reads labels.csv)
├── xref.py                     Cross-reference search
├── extract_tiles.py            CHR-ROM → PNG tile sheets
├── extract_level_maps.py       Stage layouts (35 stages)
├── decode_enemy_table.py       Enemy spawn tables per stage
├── decode_eagle_wall.py        Eagle base tile layout
├── render_frame.py             Render specific stage to PNG
├── render_level.py             Render level metadata
├── render_sprites.py           Render sprite tiles
├── gen_nes_master.py           Generate master tile reference image
├── tiles/                      Extracted CHR tile sheets
├── web/                        Browser reimplementation
│   ├── index.html              Main game page
│   ├── game.js                 Core game logic + rendering
│   ├── levels.js               Stage data
│   ├── sound.js                APU-equivalent audio
│   ├── architecture.html       Interactive RE browser
│   └── catalog.html            Tile/sprite catalog
└── re_loop_sessions/           RE workflow session logs
```

## Obtaining the ROM

ROMs are gitignored. Battle City is still under copyright (Namco). To run the disassembly tools:

1. Obtain `battlecity_famicom.nes` legally (e.g. you own a Famicom cartridge dump).
2. Place it at the repo root.
3. Verify: 24,592 bytes; iNES header `4E 45 53 1A 01 01 01 00`.

The web port at `battle-city.berrry.app` is a clean-room reimplementation and does not require the ROM.

## Running the Web Port Locally

No build step. Serve `web/` with any static HTTP server:

```bash
cd web && python3 -m http.server 8000
```

Then open `http://localhost:8000`.

### Local JEV controller and live decision panel

The optional local bridge serves the same game and keeps the API key on the Node.js side:

```bash
npm install
read -s JEV_API_KEY; export JEV_API_KEY; echo
npm start
```

Open `http://127.0.0.1:8000/` to play yourself, or `http://127.0.0.1:8000/?ai=1` to watch JEV play. In AI mode, sound is enabled by default: the page first attempts to start it automatically. If Chrome blocks autoplay, a click anywhere on the page (or any key press) enables it; no dedicated sound-button click is needed. JEV chooses a tactical objective about every 1.5 seconds from reachable firing posts, with enemy headings and active enemy bullets in its state. A local tactical controller handles pathfinding, committed guard lanes (to avoid rapid reversals), nearby high-value power-ups, aimed fire and bullet-speed-aware dodging; it overrides unsafe model plans when the base is threatened. Ballistic tracing distinguishes bullets passing through water/forest/ice, clearing bricks, steel that blocks normal shots, and steel that the maximum-level weapon can break; it also watches enemy bullets headed toward the eagle. The controller stops firing into unbreakable steel, takes usable firing lanes early, and intercepts side enemies between their muzzle and the eagle. On stages with a near steel barrier in the central lane, it chooses an open nearby lane; suppressive shots are used only in open corridors. The browser blocks any AI shot whose actual trajectory crosses the eagle, even if a last-frame turn differs from the server's instruction. The panel distinguishes JEV's objective from local execution, shows observed movement, power-up pickups, weapon and shield state, and actual shot results; its timeline timestamps are Beijing time (UTC+8), and it does not claim to show the model's private reasoning. After a stage is cleared, the original game automatically completes the tally and starts the next stage; AI control and the bridge connection remain active. This stage-1→stage-2 flow was verified in a browser without manual input. Without `JEV_API_KEY`, the bridge uses a local defense plan. Set `JEV_DECISION_MS` to change the planning interval (default: 1500 ms). This controller improves survival but cannot guarantee a win on every randomized run.

Tactical terrain rules in this port: forest/grass hides the tank sprite but does not block tanks or bullets; ice is passable but movement keeps sliding; water stops tanks but not bullets; brick stops both until shot away; steel stops normal shots and tanks, while the highest-level weapon can remove it. The eagle's surrounding wall is destructible, and the eagle loses the game even if the player still has spare tanks. The browser now forecasts whether a specific enemy bullet will hit terrain before the player or eagle before deciding to dodge or body-block. Player-hit logs capture the exact frame, stage, escape directions and nearby enemies for postmortems. Prefer short sorties to reachable firing lanes over chasing enemies into the upper map: winning requires the eagle to survive, not just the tank.

If tanks overlap, the local controller leaves point-blank range before shooting: this game allows entity overlap, while bullets spawn 8 px ahead of the muzzle. Whenever enemies remain and score/kill progress stalls for 12 seconds, it takes a temporary flanking firing post with a clear or breakable-brick shot; it does not spend extra model calls to do so. Incoming bullets that can hit the eagle and immediate base-line threats still override the breakout. Browser integration checks cover clustered and dispersed stalemates, both left and right shots, early dodge of a bullet stopped by the eagle wall, and a reflex counter-shot when the eagle is exposed. Evasive movement persists until the incoming bullet is gone or safely past the tank, rather than stopping a few pixels off its path.

## Running RE Tools

```bash
# Disassemble a region (CPU addresses):
python3 dis.py 0xC000 0xC080

# Find all references to an address:
python3 xref.py 0xC159

# Extract CHR tiles:
python3 extract_tiles.py

# Render a specific stage:
python3 render_level.py 1
```

Tools read `labels.csv` and `comments.csv` (if present) at startup and inline annotations into output. New findings are committed back to `labels.csv` as RE progresses.

## RE Methodology

The disassembly was built bottom-up without a third-party disassembler — `instruction_set.py` is a hand-built 6502/2A03 opcode database; `dis.py` decodes targeted regions on demand. Every byte range in the PRG is being accounted for in the data-range map in [`REVERSE.md`](REVERSE.md). The methodology is the [re-skill](https://github.com/vgrichina/re-skill) workflow.

## Status

- **Disassembly:** ~80% of PRG mapped (NMI, palette, entity tables, AI, hi-score entry, result screen, sound, construction mode).
- **Asset extraction:** complete (CHR tiles, all 35 stage layouts, enemy spawn tables, palettes).
- **Web port:** playable end-to-end, including 2-player mode, construction mode, hi-score entry, and the result screen tally animation.

Open issues and remaining unknowns are tracked in [`dead_ends.md`](dead_ends.md).

## License

The reverse engineering notes, disassembler tools, and web reimplementation are MIT licensed.

The original Battle City game and ROM remain the property of Namco/Bandai Namco Entertainment.
