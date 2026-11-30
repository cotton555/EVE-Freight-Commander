# 星际货运 · EVE Freight Commander

EVE Online 快递（Courier）合同的本地管理与装箱工具，Windows 便携版，解压即用。

- **运输总览 / 路线汇总**：按路线汇总可接的快递合同
- **合同管理 / 多船装箱**：用 OR-Tools CP-SAT 把合同分配到多艘运输船（奖励最优或装载最满）
- **我的运输**：您已接受的快递、装船方案、按船复制合同编号
- **航线管理**：常用航线，检测沿途星系的 NPC 萨沙入侵
- **客户统计（运输包裹）**：按发布角色汇总您接过的快递
- 体积显示与游戏一致（最多 2 位小数）

## 下载与运行

1. 在 [Releases](../../releases) 下载 `EVE-Freight-Commander-Portable-*.zip`，解压到任意文件夹（路径可含中文）。
2. 双击 `EVE Freight Commander.exe`。
3. 第一次打开会进入 **首次设置** 页面，按下面步骤填入您自己的 Client ID。

不需要安装 Node.js 或 Python，程序已内置。

## 首次设置：注册您自己的 EVE 开发者应用（免费，约 2 分钟）

本程序不内置任何人的 Client ID。每位用户使用自己的开发者应用登录，数据只在您自己的电脑和 EVE 官方服务器之间传输。

1. 打开 <https://developers.eveonline.com/applications>，用 EVE 账号登录，点击 **Create New Application**。
2. 名称、说明随意填写。**Connection Type** 选择 **Authentication & API Access**。
3. **Permissions**：点击全选（Select All）。
4. **Callback URL** 填写：`http://127.0.0.1:8787/auth/callback`
5. 创建后复制 **Client ID**，粘贴到程序的首次设置页面。Secret Key 可以不填（程序使用 PKCE 登录）。
6. 进入「ESI 授权管理」，点击登录并授权您的角色。

## 数据与隐私

- 所有设置、登录授权、运输档案都保存在 exe 旁边的 `EVE-Freight-Data\` 文件夹，不会上传到任何第三方。
- 每个人只能看到**自己授权的角色**的合同与运输记录。
- 换电脑时连同 `EVE-Freight-Data\` 一起复制即可；不要把这个文件夹发给别人（里面有您的登录授权）。
- 要更换 Client ID：关闭程序，删除 `EVE-Freight-Data\.env`，重新打开。

## 常见问题

- **提示端口 8787 被占用**：已经有一个星际货运在运行，先关闭它。
- **登录后提示权限不足**：回到开发者应用页面确认已勾选全部权限，然后在「ESI 授权管理」重新授权。
- **Windows 提示“已保护你的电脑”**：程序没有数字签名。点击「更多信息 → 仍要运行」。

## 源代码

`source/` 目录是程序的全部业务代码（`app/`）和桌面外壳（`shell/`）。便携包内的 `resources/app` 与 `source/app` 相同。

EVE Online 及相关名称、图像归 CCP Games 所有。本工具与 CCP Games 无关。
