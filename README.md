# 房屋档案隔离与移交

供保管员在本地登记房屋档案、办理分户查验与修缮资料移交。程序在受信操作系统账户下运行，依赖本机访问控制保管数据库和输入目录。命令中的经办人是由该操作环境核实的业务代号。示例使用合成材料。

## 运行

使用 Node.js 22.23.4，依赖 Node 内置 SQLite 与 SHA-256。运行 `npm run acceptance` 可以查看完整的命令行办理，`npm run emergency` 可以查看应急告知的登记、批准、领取与缩范围全流程。测试用 `npm test`，构建检查用 `npm run build`。查看命令用 `node bin/home-custody.mjs --help`。日期采用 UTC 毫秒 ISO 字符串，业务输出中的数字时刻为 Unix 毫秒。办理时间按台账单调推进。

## 名册、档案与现场复核

`init` 登记 `authority`、楼栋 `buildings` 以及 `staff`。楼栋含 `id`、`label`、`district`。人员含 `id`、`roles`、`buildings` 和可选的 `purposes`。分别授予 `intake`、`review`、`custody`、`request`、`approve`、`audit`、`emergency`。两个审批链各需要不同经办人；`emergency` 为夜间值班领取应急告知的职责，每个楼栋也必须配齐。用途包括 `owner-inspection`、`repair-planning`、`public-notice`。
`stage` 读取停止写入的独立目录，包含 `manifest.json` 和清单列出的普通 JSON 文件。清单字段为 `building`、`revision`、`parent`、`units` 和 `files`，父版可为 null。材料使用稳定的小写代号，每个文件最多 64 KiB，单包至多 80 份材料，一份材料只属于一个楼栋。材料有 `id`、`building`、`unit`、`type`、`access`、`title` 和结构化 `content`。修缮细节和结构细节按技术资料处理，单元材料及联系人至少按住户资料处理。各类字段及样本见 `model/fields.mjs` 和 `examples/data.mjs`。
通过 `submit` 交办理对象。复核为 `type: review`，带 `version`、原 `digest`、`decision`（accept 或 reject）及 `note`。部分隔离为 `quarantine`，带现行 `version`、`reason`、`records`、`units` 及 `global`。隔离作用于楼栋、单元或材料代号；后来的版本也要核该范围。
解决隔离时，重新送审并接受新的档案。经办人使用 `inspect` 对现场目录复查，提交 `version`、`digest`、`method`。另以 `attest` 登记隔离单 `hold`、版本 `version`、版本 `digest`、已复查的 `inspection` 和 `note`。`release-hold` 由保管人写入 `hold` 与 `note`，且要核对当前仍无后续差异。重叠的隔离单各自办理。

## 出包与交接

`request-export` 带 `building`、`purpose`、`unit`、`allowPartial`、`expires` 和 `note`。公开公告用 null 单元，只含约定的公告字段。查验和修缮指定单元，分别裁剪内部备注和无关住户信息。审批 `approve-export` 使用 `request`、申请返回的 `selection`、`decision` 和 `note`。申请人用 `issue` 登记实际出包，再通过 `packet` 取得文件。批准绑定现行版本及材料范围；过期、撤回或范围发生变化时限制重新领取。保管员用 `cancel-export` 提交 `request` 和 `note`。
`check-packet` 分别核对文件摘要、正式出包记录和现行资格。独立保管人可以用 `record-delivery` 登记 `request`、实际移交的 `packet` 摘要、`recipient`、`received`、`reference` 及 `note`。已交接的旧文件保留可核凭号，物理副本由现场保管员管理。

## 应急告知（事件级有限授权）

整楼隔离期间普通出包（含公开公告）仍被隔离范围拦截；夜间排险时，现场只需要楼栋公共区域的最低限度指引（封闭区域、核查状态）。应急告知是独立于档案出包的事件通道，内容是登记时专门合成的公共信息，不读取、不裁剪被隔离档案，也不改变任何隔离单。

- `register-emergency` 由本楼栋 `custody` 经办人登记具体事件，输入 `building`、`title`、`basis`（现场依据）、`bulletin`、`fields`、`areas`、`expires` 和 `note`。`bulletin` 为 1–8 条合成公共条目，每条含 `area`（取 `foundation`、`facade`、`lift`、`waterproofing`、`drainage`、`common-area`）、`closed`（是否封闭）、`check`（`passed`、`needs-review`、`restricted` 核查状态）和可选 `message`。`fields` 是 `area`、`closed`、`check`、`message` 的非空子集且必须含 `area`；`areas` 必须命中本事件 `bulletin` 的区域；`expires` 距办理时刻不得超过两小时（很短的使用窗口）。办理返回按所选字段与区域投影后的 `proposal` 摘要。
- `approve-emergency` 由与登记人不同的本楼栋 `approve` 经办人办理，输入 `event`、`scope`（须等于登记返回的 `proposal`）、`decision`（accept/reject）和 `note`。接受后生成一张应急凭据（凭据号即该批准登记编号），状态 `issued`，冻结核准的字段、区域、窗口与告知包摘要；该凭据只能领取这一次批准的应急告知，不能用于普通出包或其他事件。
- `claim-emergency` 由本楼栋 `emergency` 值班经办人凭 `credential` 领取，输入 `note`。仅当凭据仍为 `issued`、是事件现行凭据且未过窗口时可领；领取后状态为 `claimed`，记录领取人与时刻。`home-custody DB emergency-packet ACTOR AT CREDENTIAL` 由领取人（具 `emergency` 职责）或全库审计人取回冻结的签名告知包（`schema: 1`、`kind: emergency-notice`），包内只有核准字段与核准区域的合成条目。`home-custody DB check-emergency-packet ACTOR AT PACKET.json` 核对包摘要、台账凭据与冻结范围，并返回 `availability`：`claimable`、`usable`（已领且仍在现行窗口）、`historical`（已交付但已被缩小替代或窗口关闭，只可查当初交付）、`stopped`、`expired`、`superseded`。
- 现场依据变化或事件范围缩小时，由独立 `approve` 经办人办理 `narrow-emergency`，输入新的 `fields`、`areas`、`expires`、`basis`、`note`。新范围必须是现行凭据范围的子集且至少减少字段或区域，窗口只能缩短；办理即生成范围更窄的新凭据。尚未领用（`issued`）的旧凭据自动置为 `stopped`；已经领取给值班人的旧凭据不改动交付快照，只标记 `supersededBy`，事后仍可取回当初那份（摘要不变、范围不变）供核对。
- 保管员可用 `stop-emergency-credential`（输入 `credential`、`note`）在领用前主动停止旧凭据；已领取的凭据拒绝停止（`credential_delivered`），其交付范围必须保留。
- 应急授权不解除隔离：隔离单的关闭仍须按上文重新送审接受、独立 `inspect`、`attest` 与 `release-hold` 正常复查链办理；一次应急批准不能代替恢复普通移交。下一班可凭 `emergency` 视图（或 `emergency-credential`）逐张查看凭据是 `usable` 还是 `historical`。`examples/emergency.mjs` 用合成材料实地走完登记、批准、领取、缩小、停止、交班核对与正常恢复，并断言原隔离全程有效。

## 查询及日志

查询对象有 `view` 和 `input`。支持如下视图。

| 视图 | 主要输入 | 返回 |
| --- | --- | --- |
| archive、version、compare-revisions | building、version 或 earlier 与 later | 档案版本、变更及复核信息 |
| holds、unit-coverage、review-coverage | building | 隔离范围、各单元各用途资料量及复核覆盖 |
| revision-impact、inspection-report | version 或 inspection | 送审影响或现场复核和隔离交集 |
| request、requests | request 或 building | 出包申请、已登记范围和当前状态 |
| handover、delivery-list、exposure | request 或 building | 交接凭据、有效资格和已出包资料的隔离影响 |
| emergency、emergencies、emergency-credential | event、building 或 credential | 应急事件、凭据可用性（usable/historical/stopped 等）与冻结的合成告知内容 |

`history` 凭日志位置查询当时已登记资料的元数据。`log` 分页读取经办和摘要。`audit` 核对完整日志及物化状态，`rebuild` 只从完整原始日志恢复物化状态。`archive` 可以输出最多 1000 条、8 MiB 的日志前缀，其中可能含限制资料，仍由全库审计人员保管。`restore` 在空档案库中逐条核验归档并校验另外取得的可信检查点 `{through,head}`。通过 `-` 可从标准输入传 JSON。
