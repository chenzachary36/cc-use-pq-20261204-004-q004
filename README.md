# 房屋档案隔离与移交

供保管员在本地登记房屋档案、办理分户查验与修缮资料移交。程序在受信操作系统账户下运行，依赖本机访问控制保管数据库和输入目录。命令中的经办人是由该操作环境核实的业务代号。示例使用合成材料。

## 运行

使用 Node.js 22.23.4，依赖 Node 内置 SQLite 与 SHA-256。运行 `npm run acceptance` 可以查看完整的命令行办理。测试用 `npm test`，构建检查用 `npm run build`。查看命令用 `node bin/home-custody.mjs --help`。日期采用 UTC 毫秒 ISO 字符串，业务输出中的数字时刻为 Unix 毫秒。办理时间按台账单调推进。

## 名册、档案与现场复核

`init` 登记 `authority`、楼栋 `buildings` 以及 `staff`。楼栋含 `id`、`label`、`district`。人员含 `id`、`roles`、`buildings` 和可选的 `purposes`。分别授予 `intake`、`review`、`custody`、`request`、`approve`、`audit`。两个审批链各需要不同经办人。用途包括 `owner-inspection`、`repair-planning`、`public-notice`。
`stage` 读取停止写入的独立目录，包含 `manifest.json` 和清单列出的普通 JSON 文件。清单字段为 `building`、`revision`、`parent`、`units` 和 `files`，父版可为 null。材料使用稳定的小写代号，每个文件最多 64 KiB，单包至多 80 份材料，一份材料只属于一个楼栋。材料有 `id`、`building`、`unit`、`type`、`access`、`title` 和结构化 `content`。修缮细节和结构细节按技术资料处理，单元材料及联系人至少按住户资料处理。各类字段及样本见 `model/fields.mjs` 和 `examples/data.mjs`。
通过 `submit` 交办理对象。复核为 `type: review`，带 `version`、原 `digest`、`decision`（accept 或 reject）及 `note`。部分隔离为 `quarantine`，带现行 `version`、`reason`、`records`、`units` 及 `global`。隔离作用于楼栋、单元或材料代号；后来的版本也要核该范围。
解决隔离时，重新送审并接受新的档案。经办人使用 `inspect` 对现场目录复查，提交 `version`、`digest`、`method`。另以 `attest` 登记隔离单 `hold`、版本 `version`、版本 `digest`、已复查的 `inspection` 和 `note`。`release-hold` 由保管人写入 `hold` 与 `note`，且要核对当前仍无后续差异。重叠的隔离单各自办理。

## 出包与交接

`request-export` 带 `building`、`purpose`、`unit`、`allowPartial`、`expires` 和 `note`。公开公告用 null 单元，只含约定的公告字段。查验和修缮指定单元，分别裁剪内部备注和无关住户信息。审批 `approve-export` 使用 `request`、申请返回的 `selection`、`decision` 和 `note`。申请人用 `issue` 登记实际出包，再通过 `packet` 取得文件。批准绑定现行版本及材料范围；过期、撤回或范围发生变化时限制重新领取。保管员用 `cancel-export` 提交 `request` 和 `note`。
`check-packet` 分别核对文件摘要、正式出包记录和现行资格。独立保管人可以用 `record-delivery` 登记 `request`、实际移交的 `packet` 摘要、`recipient`、`received`、`reference` 及 `note`。已交接的旧文件保留可核凭号，物理副本由现场保管员管理。

## 查询及日志

查询对象有 `view` 和 `input`。支持如下视图。

| 视图 | 主要输入 | 返回 |
| --- | --- | --- |
| archive、version、compare-revisions | building、version 或 earlier 与 later | 档案版本、变更及复核信息 |
| holds、unit-coverage、review-coverage | building | 隔离范围、各单元各用途资料量及复核覆盖 |
| revision-impact、inspection-report | version 或 inspection | 送审影响或现场复核和隔离交集 |
| request、requests | request 或 building | 出包申请、已登记范围和当前状态 |
| handover、delivery-list、exposure | request 或 building | 交接凭据、有效资格和已出包资料的隔离影响 |

`history` 凭日志位置查询当时已登记资料的元数据。`log` 分页读取经办和摘要。`audit` 核对完整日志及物化状态，`rebuild` 只从完整原始日志恢复物化状态。`archive` 可以输出最多 1000 条、8 MiB 的日志前缀，其中可能含限制资料，仍由全库审计人员保管。`restore` 在空档案库中逐条核验归档并校验另外取得的可信检查点 `{through,head}`。通过 `-` 可从标准输入传 JSON。
