# Lotus-Yunzai-ICQQ

Lotus-Yunzai · ICQQ 协议适配器，使用 Bun 与 TypeScript，实现 ICQQ 消息、回执、旧配置映射及客户端生命周期管理。

## 当前状态

本仓库现已通过本机既有安全安装配置获取并锁定 `@icqqjs/icqq@1.14.0`（metadata 与 `bun.lock` 已更新，源码不入 Git）。完整子仓测试与 `typecheck` 均已通过，其中包含实际 SDK 构造器与事件接口的离线验收（登录方法在调用前替换，不发送真实 QQ 登录包，也不涉及实际消息收发）。

当前 Linux 维护环境没有 Windows 运行器，因此本机仅完成离线代码验收；此前曾有 Windows 11 用户反馈在 `1.14.0` + `aPad 9.5.0` + 匹配本机 `qsign 9.5.0` 下，走 NT 密码 → 滑块 → 设备验证网页 → `resumeAuth` 完成真实登录。当前提交的 Windows 完整链路与 token 重启恢复仍需在目标环境复验。

升级至 1.14 后内置真实机型预设与 `9.5.0` APK。新部署会按 SDK 生成设备档案，但不会自动删除或重建现有 `device.json` 与 token；若此前使用的是旧 ICQQ 假型号，需先停用单实例、备份状态，再有意识迁移设备并重新验证。

已实现：

- 好友、群和临时会话的消息映射，以及旧配置发现与解析。
- 文本、提及、表情、媒体字节和发送回执映射；作用域包含实例及账号，防止跨账号投递。
- 惰性加载私有 SDK、显式账号登录、登录超时及取消清理。状态目录按实例和账号隔离。
- 二维码、滑块、设备验证与身份验证的可信本地回调；滑块提交、短信发送及提交、二维码确认均须由调用方显式操作，不自动处理验证码。身份验证提供官方验证入口，等待 SDK 完成或超时。
- 登录交互结束或替换时取消旧交互；掉线后原 lease 失效，宿主可据 `offlineSignal` 关闭会话。SDK 自动重连关闭，不自动改用其他账号。
- scoped gateway 的同会话引用缓存、接收监听器清理和本地连接终止；关闭连接不执行远程令牌注销。

scoped gateway 的文件发送、临时会话发送及无法确认来源的引用仍返回不支持。

Lotus-Yunzai 宿主通过原生 lease 接入共同 QQ 业务层，另行实现文件收发与群文件管理、媒体按需解析、单次公告与音乐分享，以及带来源群证明的临时私聊回复。宿主路径的临时私聊可收发文字、图片、语音、视频并发送引用和合并转发；临时文件及音乐分享没有对应 SDK 路由，明确返回不支持。两种接入接口的能力分别验证，具体范围见主仓的[协议适配器说明](https://github.com/MOPELotus/Lotus-Yunzai/blob/main/docs/operator/protocol-adapters.md)。上述接线仍仅经过离线模拟，没有真实账号验收。

## 安装与验证

内部 SDK 需要使用者拥有相应访问权限。先在本机安全设置 `ICQQ_GITHUB_TOKEN` 环境变量，再在本目录执行：

```bash
bun install
bun test
bun run typecheck
```

仓库的 `bunfig.toml` 仅声明 GitHub Packages 作用域和环境变量名称，不保存令牌。不要把令牌写进命令历史、配置示例或 Git。

已授权安装 SDK 后，可额外验证实际依赖的接口：

```bash
ICQQ_OFFLINE_SDK_TEST=1 bun test
```

该测试会创建本地 SDK 对象，但在调用前替换登录方法，不实际登录，不发送测试消息，也不需要 QQ 密码。测试使用临时目录并在结束后清理。

## 接入接口

- `createIcqqSdkFactory(options)`：为 `createIcqqGateway` 提供 SDK lease。
- `createIcqqNativeSdkFactory(options)`：返回 `{ native, client, offlineSignal, close }`，供宿主原生事件与动作桥接；使用 `native` 前须核对 `client.isOnline()`。
- `subscribeIcqq(client, event, handler)`：正确处理 SDK 的可调用订阅清理器，避免移除其他监听器。
- `createIcqqNativeExtension(account, sdk, options)`：为可信本机宿主扩展提供 SDK 与 pick 对象兼容接口；绑定方法接收者，递归处理合并转发，按实际安装 SDK 的 Converter 校验 `raw` / `long_msg` 消息类型。不会注册远程 JSON 方法执行入口。

原生扩展可选 `markdown.mode`（`false`、`markdown`、`mix`）、`markdown.button`（`false`、`direct`、`separate`）及 `appid`；默认保持普通消息发送。混合模式会各发送一次普通内容和 Markdown 转发，发送结果不确定时不会自动重发。图片使用目标会话的 SDK 上传；本地文件转 Markdown 链接须由宿主提供既有 `fileToUrl` 发布函数，缺少该函数时明确失败，不猜造公开链接。宿主普通消息与可信扩展使用相同配置。

工厂配置包含绝对路径 `dataDirectory`，以及可选的 `platform`、客户端 `version`、`password`、`signEndpoint`、`loginTimeoutMs`、`diagnose` 和 `onLoginChallenge`。这里的 `version` 是 QQ 客户端版本，SDK 依赖版本仍固定为 `1.14.0`。

`onLoginChallenge(challenge, actions, signal)` 仅供可信本地交互界面使用。验证入口、二维码和手机号不应进入公共日志；`signal` 取消后立即清理相关展示和待处理状态。过期或类型不匹配的交互动作会被拒绝。

## 密码登录与验证

- **默认与设备档案**：`createIcqqNativeSdkFactory` 未显式传入 `platform` 时默认 `2`（`aPad`）且 `NTLogin: true`；显式 `platform`/`version` 优先，且不覆盖已有 `device.json`。升级后保留旧 `device.json` 与 token，旧 ICQQ 假型号需停用单实例并备份后手动迁移重验。
- **挑战窗口与继续方式**：每次新的 `system.login.slider`、`device`、`auth` 或 `qrcode` 挑战都会重置独立的 `loginTimeoutMs`（默认 `300000` ms，最大 `1800000` ms），`attemptId` 跨阶段保持，`challenge.expiresAt` 更新为新的绝对毫秒时间戳，旧 `signal` 取消且旧动作失效。`device` 与 `auth` 均可由调用方显式调用 `actions.resumeAuth` 继续，不强制短信，也不自动处理验证码。
- **扫码限制与手机 QQ 验证**：推荐使用 `aPad 9.5.0` 搭配匹配本机的 `qsign` 进行 NT 密码登录。Android 与 `aPad` 的 `device_type=-1` 经典扫码已禁用；1.14 的 `ntGenQr` 要求非 Android `login_platform` 且 SDK 无扫码轮询，因此不支持 Android/aPad 登录扫码。设备验证页面需在手机 QQ 内打开；若宿主将验证链接转为二维码供手机 QQ 扫描，这与登录扫码不同。
- **诊断与脱敏**：SDK 原始 `log_level` 保持关闭以避免完整验证 URL 或票据落盘；向宿主 `diagnose(code, details?)` 上报 `login-error`、`login-action-failed`、`account-offline`，`details` 仅含 `event`、`action`、`errorCode` 及脱敏限长 `message`，密码、完整 URL、ticket、token 与手机号均经清洗。

## 来源与受限依赖

详见 [SOURCES.md](SOURCES.md)。本公开仓库仅分发自有适配代码、依赖声明与锁文件，**不包含、镜像或公开分发内部 ICQQ SDK**。访问权限、私有账号、设备文件及签名服务由部署者在本地管理；拥有本仓库访问权不等于拥有 SDK 访问权。
