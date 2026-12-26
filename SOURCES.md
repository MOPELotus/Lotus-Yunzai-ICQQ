# 来源与依赖

## 已采用

- 本仓库的 Bun / TypeScript 适配代码、消息映射、生命周期封装及测试为 Lotus-Yunzai 自有实现。
- `@icqqjs/icqq` 固定为 `1.14.0`（通过既有安全安装配置获取，`bun.lock` 已更新，源码不入 Git），已完成包含实际 SDK 构造器与事件接口的 Linux 离线子仓测试及 `typecheck`；未在本维护机执行真实 QQ 登录或消息收发。
- 依赖通过 GitHub Packages 由有权限的使用者自行获取；仓库中的依赖声明及锁文件不携带内部包文件、源代码、令牌或设备数据。本仓库不授予内部 SDK 的访问或再分发权限。

## 仅参考

- [ICQQ 公共接口文档](https://github.com/icqqjs/icqq-docs/tree/3c24c46fa439a814e50dcf95692ed78342fa828e)：安装、客户端配置、登录与事件接口说明。具体接口兼容以本地已授权安装的 1.14.0 为准。
- [ICQQ 对外包装项目](https://github.com/icqqjs/packages/tree/3094fe4644ac68f912610115be270351981eb73e)：公共包装结构与依赖获取方式参考，未引入其 CLI、网关或其他运行体系。

未复制受限 SDK 的实现代码或素材，不将公共文档可访问性解释为内部包允许公开再分发。SDK 及其依赖的许可与使用条件由各自权利人规定，部署者须自行确认。

## 待验证

- 当前提交在 Windows 环境下的完整登录链路及重启后 token 恢复复验。
- 真实环境下的消息收发、断线重连与长期运行稳定性验证。
- 不同平台在滑块与设备验证上的交互差异核对（Android/aPad 登录扫码已明确不支持，不属于待开放项）。

### 引用消息回读参考

- 仅参考 [TRSS ICQQ 插件](https://gitee.com/TimeRainStarSky/Yunzai-ICQQ-Plugin) 的 SDK 调用模式：群引用使用来源序号读取一条历史，私聊引用使用来源时间读取一条历史。不复制或分发该插件及内部 SDK 源码。
- 本适配器在上述现有调用模式上增加当前账号、真实会话、发送者、序号和时间的精确核对；来源提供随机值时再精确核对随机值，以及 20 秒上限和中断处理。仅已确认的来源消息进入宿主统一引用、媒体和附件读取接口；无法核对时不猜测消息 ID，也不扩大历史查询范围。

- 仅参考 TRSS Yunzai-ICQQ-Plugin 的 getBot/getPick、本机 SDK 方法转发、递归转发消息及 Markdown mix/direct/separate 调用流程；`src/native-extension.ts` 为独立编写的 TypeScript 实现，不复制或分发其实现源码。固定来源 SHA：`27e1e430beb8157b81db007347ed278e4d63e920`，源仓库：https://github.com/TimeRainStarSky/Yunzai-ICQQ-Plugin ，作者：时雨🌌星空。核对该 SHA 的根目录未发现许可证文件，不能将公开可读视为任意代码再分发授权。本机扩展接口不提供远程 JSON 方法执行，也不包含私有 ICQQ SDK 源码。
