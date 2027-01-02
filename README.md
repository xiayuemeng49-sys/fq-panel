# fq-panel

足球量化面板的静态镜像与门户。根 `index.html` 提供三个模块入口及展示口径说明，本仓库不负责上游采集、模型训练或数据生成。

## 仓库结构

| 入口 | 主要文件 |
| --- | --- |
| 门户 | `index.html` |
| `jcbd/`（竞彩/北单） | `index.html`、`data/jcbd_index.json`、`data/jcbd_picks.json`、`data/days/*.json` |
| `score/`（波胆） | `index.html`、`static_score_engine.js`、`data/days.json`、`data/days/*.json`、`data/history.json`、`data/knn_compact.json`、`data/v534_recent.json`、`data/league_calibration_com_biv_k3t.json` |
| `radar/`（主看板） | `index.html`、`static_radar_shim.js`、`data/overview.json`、`data/live_ledger.json`、`data/radar_feed.json` |

## 同步链路

`.github/workflows/sync_pages.yml` 是本仓库可直接核验的 HF Space 静态快照同步工作流：

- 每小时第 37 分钟定时触发，也支持手动触发；同步任务仅在 `main` 运行。
- 从公开 Hugging Face Space `ab102356/football-quant-panel` 拉取根 `index.html` 与三个模块目录，并锁定下载时解析出的 HF revision SHA。
- 校验必要文件非空、路径和扩展名白名单、禁止符号链接和隐藏文件、严格 JSON 解析；验证日期分片引用及关键列表字段。
- 比较门户更新时刻、竞彩/北单 `updated_at`、波胆 `sync.last_finished`、Radar `daemon.last_cycle_end`。候选缺失或不可解析时失败，任何一项早于当前快照则跳过。
- 校验通过后整项替换静态镜像，更新 `.nojekyll`，提交并推送 `main`；检测到远端并发前进时放弃此次推送。
- 工作流名称包含 Deploy Pages，但仓库内步骤实际执行的是同步和推送；Pages 是否自动发布需另核对仓库设置。
- 工作流注释指出另有上游直接推送链路，不能仅凭此文件确认该链路的执行状态。

## 维护及验收

- 通过独立分支与草稿 PR 交付改动，不直接改动生产快照。
- 门户样式、模块脚本与静态数据会被上游快照替换；需要同时核对上游生成源，避免只修镜像造成回退。
- 验收三个入口和数据新鲜度、加载失败/空状态、窄屏布局及键盘交互；不把静态数据展示或回测统计当作实时成交证明。
- 本仓库不证明上游 PIT、执行价格、CLV 或模型收益正确性；这些须在对应数据与模型仓库另行验证。
