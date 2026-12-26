# 仁王3 · 配装工坊（Windows 桌面版）

面向 PC Steam《仁王3》的本地离线仓库查看、筛选清理、双风格配装、原生「战斗准备」管理、洗词条规划与离线图鉴桌面客户端，使用 React、TypeScript、Tauri 与 Rust 构建。

- **自动读取本地存档**：安装打开即可自动识别本机 Steam 正式存档槽位并显示角色等级（也支持手动选择任意独立存档副本）。
- **纯本地离线处理**：所有存档解析、筛选、配装与洗词条路线求解均在本机离线完成，无需登录、不上传存档、不依赖启动游戏、无遥测追踪。
- **核心功能**：
  - **仓库与快速清理**：装备、魂核与百境百怪绘卷多维筛选、模板管理、同名对比、未解锁绘卷预览与清理向导；支持锁定／解锁与背包／仓库双向转仓（先暂存、统一确认写入，并自动滚动备份与支持一键回滚）。
  - **配装工坊与「战斗准备」**：武士／忍者双风格装备、魂核、绘卷、四页快捷栏、七项属性与持有精华可升等级搭配；支持读取、复制、新增、覆盖、改名与删除游戏原生「战斗准备」，并内置智能配装求解。
  - **只读洗词条规划器**：支持绘卷（含添画与画龙点睛预测）、魂核（支持按各目标评级／数值区间规划）、装备普通加工池查询及神器／神宝恩宠洗练路线规划（纯只读提供操作建议，不修改词条或随机种子）。
  - **离线图鉴与规则**：内置 PC 简中离线词典，可随时查询套装、恩宠与特殊效果。

---

## 下载与安装

1. 前往 **[最新版发布页（Latest）](https://github.com/chrislincp/nioh3-build-planner-releases/releases/latest)** 或 **[全部 Releases](https://github.com/chrislincp/nioh3-build-planner-releases/releases)**，下载最新正式版本的 Windows 安装包（`nioh3-build-planner-*-windows-x64-setup.exe`）。
2. 双击运行按提示完成安装（支持 Windows 10 / 11 64 位，默认安装在当前用户目录，无需管理员权限；系统通常已自带 WebView2 运行时）。
3. 后续发布新版本时，客户端启动会自动检查更新（也可在侧栏底部手动检查），经更新签名校验通过后可一键下载安装并重启；也可以直接从 Releases 下载新版安装包覆盖安装。

> 说明：Releases 中的 `desktop-stable` 预发布标签仅用于客户端内置自动更新频道清单（`latest.json` 与 `compatibility.json`），手动下载请始终选择标有 **Latest** 的正式版本（`desktop-vX.Y.Z`）。

### 安装时弹出「Windows 已保护你的电脑」怎么办？

本项目为个人免费开源同人工具，未购买商业 Windows Authenticode 代码签名证书，因此首次运行安装包时，Windows Defender SmartScreen 会提示「未知发布者」，属于正常现象：

1. 在弹窗中点击 **「更多信息」**；
2. 点击下方的 **「仍要运行」** 即可正常安装。

### 如何核对安装包完整性（推荐）

每个正式版本均附带 `SHA256SUMS` 校验文件。安装前可在安装包所在目录打开 PowerShell，执行以下命令核对文件哈希：

```powershell
Get-FileHash .\nioh3-build-planner-*-windows-x64-setup.exe -Algorithm SHA256
```

将输出的 `Hash` 值（不区分大小写）与对应 Release 页面中 `SHA256SUMS` 的条目核对，完全一致即可确认安装包完整、未被篡改。

---

## 从源码构建（Build from Source）

环境要求：Node.js 22+、npm、Rust 工具链以及 [Tauri v2 构建前置依赖](https://v2.tauri.app/start/prerequisites/)。

```sh
# 安装前端依赖
npm ci

# 启动桌面端开发预览
npm run tauri dev

# 构建本地 Windows NSIS 安装包
npm run tauri build

# 运行 Rust 单元测试
cargo test --locked --workspace
```

> 说明：从源码自行编译的构建默认不包含作者的更新签名公钥，因此离线运行且不启用在线自动更新。

### 仓库结构

- `crates/nioh3-core/`：Rust 核心库（存档加解密、校验和、装备/魂核/绘卷/战斗准备解析与补丁写入、滚动备份与回滚、三类只读洗词条规划器及离线图鉴规则数据）。
- `src-tauri/`：Tauri v2 桌面端宿主进程（IPC 命令、存档路径发现、热监测、版本兼容校验与更新模块）。
- `src/`：React + TypeScript 前端界面、仓库筛选、快速清理、配装工坊与智能求解器。
- `scripts/`：Tauri 启动脚本及回归测试脚本。

---

## 存档使用与安全说明

1. **查看与规划默认只读**：启动后自动读取本地 Steam 正式存档，仅在内存中解析，不会在未确认时改写你的游戏存档；绘卷、魂核、装备规划器均为纯只读建议，需玩家在游戏内自行操作。
2. **执行写入（锁定／解锁、转仓、写入「战斗准备」）前的注意事项**：
   - 请先核对界面顶部显示的**当前存档路径**，确保操作的是目标存档；
   - 写入前请**避开游戏存盘与 Steam 云同步**（建议先退出游戏或退回标题画面），首次使用建议额外保留一份独立存档备份；
   - 每次通过工坊确认写入前，工具会自动创建滚动备份，可在界面中的「自动备份与回滚」查看或恢复。
3. **版本兼容说明**：当前内置规则已实测覆盖 PC Steam 简体中文 `v3.0.2.0`（Build `27435997`）与 `v3.1.1.0`（Build `27649325`）；若后续游戏更新导致存档结构变化，客户端会默认限制未知版本写入以保护存档安全。

---

## 声明与开源许可

- 本工具为非官方免费玩家同人工具，与 Koei Tecmo、Team NINJA 无关；游戏内装备名称、词条文本与数值版权归原版权方所有。
- 本项目采用 **GNU General Public License v3.0 (GPL-3.0)** 开源许可协议，详见 [LICENSE](LICENSE) 与上游开源致谢及修改说明 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 反馈问题或建议请在本仓库的 **[Issues](https://github.com/chrislincp/nioh3-build-planner-releases/issues)** 中提交（请勿上传个人原始存档文件或 SteamID）。
