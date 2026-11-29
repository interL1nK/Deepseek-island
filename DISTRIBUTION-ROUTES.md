# DeepSeek Island — 两条分发路线

同一个插件，两种打包与安装方式。**功能等价，装一个即可**，不要同时装。

| | 路线 A：`.exe` 安装程序 | 路线 B：便携包 |
|---|---|---|
| 源码目录 | `dsh-island/` | `dsh-island-portable/` |
| 安装器技术 | Inno Setup 6 | PowerShell 脚本 + 批处理 |
| 产物 | `DSH-Island-Setup-v0.2.0.exe`（4.32 MB） | `DshIsland-Portable-v0.2.0.zip`（0.33 MB） |
| 安装位置 | `%LOCALAPPDATA%\Programs\DeepSeek Harness Island\app` | 解压到哪就在哪 |
| 注册表 | 写卸载项 | **不写** |
| 卸载 | 控制面板 / `unins000.exe` | `installer\一键卸载.bat` |
| 需要额外工具链 | 是（Inno Setup） | **否** |
| AI Agent 自动化 | 支持 `/VERYSILENT` | 支持 `-JsonOutput` |
| 体积差异原因 | 内嵌了 Inno 运行时 | 纯脚本，无运行时 |

## 两条路线共有的行为

- 都检测 **DeepSeek Harness** 是否已安装，没装则中止并提示
- 都检测两个**必要插件**，缺了列出并给出安装命令，**不代装**
- 都把 `dsh-island` 以 `link:` 形式登记进 DSH 的 `desktop` profile
- 登记前都会备份 profile 为 `package.json.island-backup`
- 检测到已有指向别处的登记时，**保留原值不覆盖**

## 必要插件

| 插件 | 能力 | 装法 |
|---|---|---|
| `dsh-vision-router` | 识屏 / 看图 | DSH 插件设置里搜索安装 |
| `agent-desktop` | 电脑接管 / 桌面工具 | `npm i -g agent-desktop` |

缺了不影响安装，只是对应功能不可用。

## 构建

```bash
# 路线 A
cd dsh-island
node tools/package-installer.mjs

# 路线 B
cd dsh-island-portable
node tools/package-portable.mjs
node tools/zip-portable.mjs
```

## 该选哪个

- **给终端用户**：路线 A。双击 .exe、有向导、有标准卸载项。
- **给开发者 / 内网 / 需要脚本化**：路线 B。不需要装 Inno Setup，解压即用，AI Agent 能全自动装。
- **需要审计安装内容**：路线 B。全部是明文脚本，看得一清二楚。
