import { isDeviceExecutionFailureCode } from "./device-operation-failures.mjs";
// No identity, task ids, commands, paths, vendor errors or content are accepted.
export function safeDeviceReadDiagnostic({stage, code = ""} = {}, now = () => new Date()) {
  const stages = ["registration", "claim", "execution", "result_submission", "credential_logout", "association", "adapter_result", "execution_started", "authority", "pre_identity", "helper", "post_identity", "identity_completed",
    "execution_failed", "execution_finished", "result_started", "result_finished", "transport_failed", "calendar_projection", "personal_dispatch", "personal_migration"];
  const codes = ["device_transport_http_auth", "device_transport_http_rate_limited", "device_transport_http_server", "device_transport_http_other", "device_transport_network", "device_transport_timeout", "device_transport_canceled", "device_transport_response_invalid", "device_transport_actor_changed",
    "enterprise_logout_started", "enterprise_logout_completed", "enterprise_logout_noop", "enterprise_logout_failed", "feishu_disconnect_started", "feishu_disconnect_completed", "feishu_disconnect_noop", "feishu_disconnect_failed",
    "association_login_user_unconfigured", "association_login_token_unavailable", "association_refresh_expired", "association_login_status_error", "association_login_unknown", "cli_post_verification_unavailable", "cli_resources_invalid", "cli_resources_unavailable", "device_execution_claim_invalid", "device_execution_claim_shape_invalid", "device_execution_claim_window_invalid", "device_execution_operation_unavailable", "device_execution_operation_mismatch", "device_execution_input_invalid", "device_execution_input_mismatch", "device_execution_digest_invalid", "device_execution_claim_in_flight", "device_execution_result_invalid", "device_execution_result_too_large", "cli_center_identity_unavailable", "cli_verification_required", "cli_verification_unavailable", "cli_account_mismatch", "cli_not_configured", "cli_permission_denied", "cli_authorization_in_progress", "cli_actor_changed", "cli_canceled", "cli_timeout", "cli_output_too_large", "cli_arguments_invalid", "cli_query_failed", "cli_result_invalid", "cli_output_format_not_supported", "group_cli_output_path_invalid", "group_cli_output_read_failed", "association_center_unavailable", "association_center_session_missing", "association_actor_changed", "association_verified", "association_verification_required", "association_login_expired", "association_login_missing", "association_account_mismatch", "association_permission_denied", "association_cli_unavailable", "association_app_unconfigured", "association_check_unavailable",
    "", "allowed", "blocked", "transport_failed", "completed", "failed", "canceled",
    "device_execution_canceled", "device_execution_failed", "device_execution_authority_unavailable", "device_execution_authority_changed",
    "device_execution_claim_expired", "cli_not_connected", "cli_authorization_required", "cli_unavailable",
    "calendar_query_unrecognized", "calendar_query_partial", "calendar_query_complete", "calendar_query_failed", "calendar_primary_identified",
    "personal_dispatch_submitted", "personal_dispatch_not_due", "personal_dispatch_failed", "personal_dispatch_busy", "personal_dispatch_exhausted",
    "personal_dispatch_device_unavailable", "personal_dispatch_authorization_changed", "personal_dispatch_revision_conflict",
    "personal_automation_migration_unavailable", "personal_automation_authorization_changed", "personal_automation_input_unavailable",
    "personal_automation_migration_conflict", "personal_automation_migration_unconfirmed", "personal_automation_storage_invalid",
    "personal_automation_actor_changed", "personal_automation_revision_conflict", "personal_automation_terminal", "personal_automation_busy", "encryption_unavailable"];

  if (!stages.includes(stage) || (!codes.includes(code) && !isDeviceExecutionFailureCode(code))) return null;
  return {at:now().toISOString(),stage,code};
}
