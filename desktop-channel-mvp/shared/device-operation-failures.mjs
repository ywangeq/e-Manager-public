// Fixed safe codes only. Raw exceptions, commands, content and paths never
// cross the Device -> Center or main -> renderer failure boundary.
const MESSAGES = Object.freeze({
  cli_read_only_required: "该命令包含写入操作，不能通过只读工具执行；请使用受控写入流程。",
  device_execution_claim_expired: "本机操作的执行时限已结束；请确认任务状态后重新发起。",
  device_execution_claim_window_invalid: "执行凭据的时间窗口无效；请更新桌面端与 Center。",
  device_execution_timing_unavailable: "Center 未提供有效的执行计时协议；请配套更新 Center 与桌面端。",
  device_execution_claim_invalid: "执行凭据无效，操作未启动。",
  device_execution_claim_shape_invalid: "执行凭据格式无效，操作未启动。",
  device_execution_operation_unavailable: "当前桌面端不支持这项操作，请检查版本与能力配置。",
  device_execution_operation_mismatch: "桌面端与 Center 的操作版本不匹配，请配套更新。",
  device_execution_input_invalid: "操作参数未通过校验，操作未启动。",
  device_execution_input_mismatch: "操作参数与登记内容不一致，操作未启动。",
  device_execution_digest_invalid: "执行凭据完整性校验失败，操作未启动。",
  device_execution_claim_in_flight: "这项操作已在执行，未重复启动。",
  device_execution_authority_unavailable: "Center 未确认当前操作的有效授权；操作未启动。",
  device_execution_authority_changed: "任务、登录身份或执行授权已变化，操作结果未被确认。",
  device_execution_canceled: "本机操作已收到停止信号；已发生的外部操作仍需核对。",
  device_execution_failed: "本机操作发生未分类异常；请提供诊断文件以定位原因。",
  device_execution_result_invalid: "本机操作返回的数据不符合约定格式。",
  device_execution_result_too_large: "本机操作返回的数据超过大小限制。",
  device_execution_result_unconfirmed: "未能确认本机操作结果；请先核对实际结果，避免重复操作。",
  device_transport_network: "与 Center 的连接中断，操作结果可能尚未确认，请先核对任务状态。",
  device_transport_timeout: "等待 Center 响应超时，操作结果可能尚未确认，请先核对任务状态。",
  device_transport_http_auth: "Center 登录或访问校验失败，请检查企业登录状态。",
  device_transport_http_server: "Center 服务暂时不可用，请恢复连接后核对任务状态。",
  device_transport_http_rate_limited: "Center 请求频率受限，请稍后核对任务状态。",
  device_transport_http_other: "Center 拒绝了设备请求，请检查连接与版本。",
  device_transport_response_invalid: "Center 响应格式无效，请检查服务与桌面端版本。",
  device_transport_canceled: "与 Center 的请求已停止，操作结果可能尚未确认。",
  cli_permission_denied: "飞书未授予本次操作需要的权限，请在飞书连接页检查授权。",
  cli_authorization_required: "飞书登录授权不可用，请在飞书连接页重新授权。",
  cli_not_connected: "尚未关联飞书账号，请先完成飞书连接。",
  cli_not_configured: "本机飞书 CLI 配置不完整，请检查连接设置。",
  cli_account_mismatch: "飞书账号与当前企业身份不匹配，请重新关联。",
  cli_resources_invalid: "桌面安装包中的 CLI 完整性校验失败，请重新安装受信版本。",
  cli_resources_unavailable: "桌面安装包中的 CLI 资源不可用，请重新安装受信版本。",
  cli_center_identity_unavailable: "暂时无法核验企业身份，请检查 Center 连接。",
  cli_verification_required: "飞书账号需要重新核验，请打开飞书连接页。",
  cli_verification_unavailable: "暂时无法核验飞书账号，请检查连接后重试。",
  cli_post_verification_unavailable: "操作后的账号核验未完成，结果尚未确认。",
  cli_authorization_in_progress: "飞书授权正在进行，请完成授权后再试。",
  cli_actor_changed: "操作期间登录身份发生变化，结果未被确认。",
  cli_canceled: "飞书 CLI 操作已停止，请核对实际执行结果。",
  cli_timeout: "飞书 CLI 执行超时，请先核对实际结果，避免重复操作。",
  cli_output_too_large: "飞书 CLI 返回内容超过大小限制。",
  cli_unavailable: "本机飞书 CLI 无法启动，请检查安装包。",
  cli_arguments_invalid: "飞书 CLI 参数无效，操作未启动。",
  cli_query_failed: "飞书 CLI 操作失败，请核对连接、权限与请求条件。",
  cli_result_invalid: "飞书 CLI 返回内容格式无效。",
  cli_output_format_not_supported: "飞书 CLI 不支持所需输出格式。",
  group_cli_output_path_invalid: "飞书 CLI 输出文件未通过安全校验。",
  group_cli_output_read_failed: "无法读取飞书 CLI 输出文件。",
  feishu_read_identity_unavailable: "暂时无法核验飞书读取身份。",
  feishu_read_unavailable: "飞书本机读取服务不可用。",
  feishu_read_helper_integrity_invalid: "飞书本机读取组件完整性校验失败。",
});
export function isDeviceExecutionFailureCode(code) {
  return typeof code === "string" && Object.hasOwn(MESSAGES, code);
}
export function deviceExecutionFailureMessage(code) {
  return isDeviceExecutionFailureCode(code) ? MESSAGES[code] : "";
}
export function normalizeDeviceExecutionNotice(value) {
  if (!value || Object.keys(value).sort().join(",") !== "actorContextVersion,code,taskId,toolCallId" ||
    !Number.isSafeInteger(value.actorContextVersion) || value.actorContextVersion < 1 || !isDeviceExecutionFailureCode(value.code) ||
    ![value.taskId, value.toolCallId].every(id => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(id))) return null;
  return Object.freeze({ actorContextVersion:value.actorContextVersion, code:value.code, taskId:value.taskId, toolCallId:value.toolCallId });
}
