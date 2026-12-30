<p align="center"><img src="assets/banner.svg" alt="News 新闻空间 Daily News Hub" width="100%"></p>

<h1 align="center">News 新闻空间</h1>
<p align="center">多源头条聚合 + 百度/头条双热榜，再帮你判断哪条是「高价值」、哪条是「机会」。</p>

<p align="center">

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Muse Space](https://img.shields.io/badge/Muse-Space-6C5CE7)

</p>

新闻不缺，缺的是判断。这个空间聚合 14 个公开新闻源的头条与百度、头条双热榜，打开即刷新；在此之上用规则引擎做两层筛选——「高价值」只收一旦发生就可能改变未来走势的大事，「机会」只收对你可行动的窗口（免费额度、政策红利、平台流量扶持等），每条写明影响链与「你可以做什么」，宁缺毋滥。

## 功能

| 功能 | 说明 |
|---|---|
| 头条聚合 | 14 个公开源聚合，按国内/国际/财经/科技/AI/社会分类 |
| 双热榜 | 百度热搜 + 头条热榜并排看 |
| 高价值判断 | 规则引擎识别政策转向、央行动作、地缘冲突、系统性动荡等大事，标注影响链、等级与周期 |
| 机会窗口 | 识别免费额度、政策红利、平台扶持等可行动窗口，写明你可以做什么 |
| 与你相关 | 按关注方向（AI 工具/AI 视频/自动化/自媒体/股票/免费福利）打标，可自行改关键词 |
| 自选关注 | 服务端配置自选名单，相关重大事项单独标注 |
| 收藏 | 收藏文章，持久化保存 |
| 打开即刷新 | 打开与在页停留自动刷新；同事件跟进报道合并，避免刷屏 |

## 界面与结构

顶部分类页签（全部/高价值/机会/各垂类/热榜/收藏），卡片含来源、时间、影响链说明与原文链接；高价值与机会页签带计数徽章。

## 技术栈

- React 19 + TypeScript + Tailwind CSS 4
- Drizzle ORM（SQLite）+ Zod 校验
- TanStack Query 数据层、Recharts 图表
- Muse 空间运行时（服务端 actions + 定时刷新）

## 目录结构

```
client/src/    前端界面（React + TypeScript）
server/src/    服务端 actions 与数据模型（Drizzle ORM）
drizzle/       数据库迁移
assets/        README 横幅等静态素材
space.json     Muse 空间元信息
package.json   依赖与构建脚本
```

## 如何在 Muse 中使用

这是一个 **Muse 空间（Space）应用**的源码：前端界面 + 服务端 actions + 数据库表结构，运行在 Muse 的空间运行时里，数据由 Muse 后台通过 actions 读写与定时刷新。

1. 在 Muse 里新建一个空间，把本仓库源码作为空间代码导入（或把仓库链接发给 Muse，让它按源码重建）。
2. 首次打开会自动建表（`drizzle/` 迁移）；种子数据为示例，正式数据由后台 actions 写入。
3. 依赖中的 `@hatch/space-sdk` 等由 Muse 空间运行时提供；`package.json` 里标注 `latest` 的本地依赖同理。

> 说明：脱离 Muse 空间运行时，本仓库不能直接 `npm run dev` 独立运行；它公开的是完整的界面、业务逻辑与数据模型，供学习、复刻与二次开发。

## 灵感与致谢

版式受公开分享的新闻聚合类作品启发，高价值/机会双判断的规则体系为本项目自创，代码为原创实现。新闻内容版权归各原媒体所有。

## 免责声明

- 新闻聚合自公开来源，**版权归原媒体所有**；本空间只展示标题、摘要与来源链接，点击跳转原文阅读，不存储、不转载全文。
- 「高价值 / 机会」为规则引擎的判断（影响链 + 等级 + 周期），是信息整理工具，**不是确定性预测，也不构成任何投资或行动建议**，事实以原文为准。
- 热榜与头条数据有抓取延迟，重大事件请以官方发布为准。

- 本仓库版式灵感来自公开分享的视频与作品，代码为原创实现；与文中提及的任何平台、媒体、公司均无隶属或合作关系，相关名称与商标归其各自权利人所有。

## 许可证

[MIT](LICENSE) © 2026 longhuang66
