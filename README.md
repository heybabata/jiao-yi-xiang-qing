# 交易详情（完整云代码）

股票模拟交易详情页的 Muse 空间完整源码：选 TSLA、NVDA、GOOGL、AVGO、SPCX 等公司，显示实时股价、成交明细、费用计算和近 7 天盘中最低价。2026-12-19 从 Muse 空间 `jiao-yi-xiang-qing` 导出。

## 包含内容
- `client/` — 前端源码（React + TypeScript）
- `server/src/` — 服务端动作（actions.ts：行情/K线/成交时间反查/选中公司持久化；schema.ts：数据库结构）
- `drizzle/` — 数据库迁移
- `space.json`、`package.json`、`bun.lock`、`tsconfig.base.json`、`DATA-PLAN.md`、`AGENTS.md`
- `assets-base64/` — 8 张公司 logo/旗帜图片与图标的 base64 文本（GitHub 推送通道只接受文本文件，故以此形式保存）

## 未包含
- `app.db` 运行数据（选中公司状态等）、构建产物（dist）、审计截图、node_modules、任何密钥（导出前已扫描，无密钥）。

## 还原图片
```bash
mkdir -p client/src/assets
for f in assets-base64/client/src/assets/*.b64; do base64 -d "$f" > "client/src/assets/$(basename "$f" .b64)"; done
base64 -d assets-base64/icon.webp.b64 > icon.webp
```

## 在 Muse 之外运行
不能直接安装运行：`package.json` 里的 `@hatch/space-sdk` 是 Muse 本地路径依赖（`file:/opt/hatch/...`），包内不含该 SDK。前端界面与计算逻辑可原样复用；服务端动作层需替换为普通 HTTP 接口 + 自有数据库，行情源为 Yahoo Finance 公开接口（见 DATA-PLAN.md）。
