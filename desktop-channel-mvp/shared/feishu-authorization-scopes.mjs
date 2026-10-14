// Generated from official Lark CLI 1.0.97 auth user-domain resolver.
// Source SHA-256: 849c531dd9bd4ec0397ce166a1aadff2ac4ba9913816dd0879f5321a0a2ec7e9
// Includes API and user-supported shortcut conditional scopes; not a bulk consent request.
// OAuth consent and target-system RBAC remain authoritative.
export const FEISHU_PERMISSIONS = Object.freeze([
  {
    "id": "application",
    "label": "应用命令",
    "scopes": [
      "application:app_slash_command:read",
      "application:app_slash_command:write"
    ]
  },
  {
    "id": "approval",
    "label": "审批 API",
    "scopes": [
      "approval:approval:read",
      "approval:instance:read",
      "approval:instance:write",
      "approval:task:read",
      "approval:task:write"
    ]
  },
  {
    "id": "apps",
    "label": "应用搭建",
    "scopes": [
      "spark:app:read",
      "spark:app:write",
      "spark:directory.user.id_convert:read"
    ]
  },
  {
    "id": "attendance",
    "label": "考勤",
    "scopes": [
      "attendance:task:readonly"
    ]
  },
  {
    "id": "base",
    "label": "多维表格",
    "scopes": [
      "base:app:copy",
      "base:app:create",
      "base:app:read",
      "base:app:update",
      "base:appmode:create",
      "base:appmode:read",
      "base:appmode_block:create",
      "base:appmode_block:read",
      "base:appmode_block:update",
      "base:appmode_page:create",
      "base:appmode_page:delete",
      "base:appmode_page:read",
      "base:appmode_page:update",
      "base:block:create",
      "base:block:delete",
      "base:block:read",
      "base:block:update",
      "base:dashboard:create",
      "base:dashboard:delete",
      "base:dashboard:read",
      "base:dashboard:update",
      "base:field:create",
      "base:field:delete",
      "base:field:read",
      "base:field:update",
      "base:form:create",
      "base:form:delete",
      "base:form:read",
      "base:form:update",
      "base:history:read",
      "base:record:create",
      "base:record:delete",
      "base:record:read",
      "base:record:update",
      "base:role:create",
      "base:role:delete",
      "base:role:read",
      "base:role:update",
      "base:table:create",
      "base:table:delete",
      "base:table:read",
      "base:table:update",
      "base:template:read",
      "base:view:read",
      "base:view:write_only",
      "base:workflow:create",
      "base:workflow:read",
      "base:workflow:update",
      "base:workspace:create",
      "base:workspace:read",
      "base:workspace:update",
      "docs:document.media:download",
      "docs:document.media:upload",
      "search:docs:read",
      "wiki:node:retrieve"
    ]
  },
  {
    "id": "calendar",
    "label": "日程与会议安排",
    "scopes": [
      "calendar:calendar.event:create",
      "calendar:calendar.event:delete",
      "calendar:calendar.event:join",
      "calendar:calendar.event:read",
      "calendar:calendar.event:reply",
      "calendar:calendar.event:transfer",
      "calendar:calendar.event:update",
      "calendar:calendar.free_busy:read",
      "calendar:calendar:create",
      "calendar:calendar:delete",
      "calendar:calendar:read",
      "calendar:calendar:update"
    ]
  },
  {
    "id": "contact",
    "label": "通讯录",
    "scopes": [
      "contact:user.basic_profile:readonly",
      "contact:user:search",
      "profile:user_profile:read",
      "search:bot"
    ]
  },
  {
    "id": "docs",
    "label": "文档",
    "scopes": [
      "board:whiteboard:node:create",
      "board:whiteboard:node:read",
      "docs:document.media:download",
      "docs:document.media:upload",
      "docs:permission.member:auth",
      "docx:document:create",
      "docx:document:readonly",
      "docx:document:write_only",
      "search:docs:read",
      "wiki:node:retrieve"
    ]
  },
  {
    "id": "drive",
    "label": "云盘",
    "scopes": [
      "base:app:update",
      "docs:document.comment:create",
      "docs:document.comment:delete",
      "docs:document.comment:read",
      "docs:document.comment:update",
      "docs:document.comment:write_only",
      "docs:document.content:read",
      "docs:document.media:upload",
      "docs:document:copy",
      "docs:document:export",
      "docs:document:import",
      "docs:permission.member:apply",
      "docs:permission.member:auth",
      "docs:permission.member:create",
      "docs:permission.member:delete",
      "docs:permission.member:retrieve",
      "docs:permission.member:transfer",
      "docs:permission.setting:read",
      "docs:permission.setting:write_only",
      "docs:secure_label:readonly",
      "docs:secure_label:write_only",
      "docx:document:readonly",
      "drive:drive.metadata:readonly",
      "drive:file:download",
      "drive:file:upload",
      "drive:file:view_record:readonly",
      "drive:quota_detail:read_one",
      "search:docs:read",
      "space:document:delete",
      "space:document:move",
      "space:document:retrieve",
      "space:document:shortcut",
      "space:folder:create",
      "wiki:node:read",
      "wiki:node:retrieve"
    ]
  },
  {
    "id": "im",
    "label": "消息",
    "scopes": [
      "im:chat.managers:write_only",
      "im:chat.members:read",
      "im:chat.members:write_only",
      "im:chat.membership_application:read",
      "im:chat.membership_application:write",
      "im:chat.moderation:read",
      "im:chat.nickname:read",
      "im:chat.nickname:write",
      "im:chat.user_setting:read",
      "im:chat.user_setting:write",
      "im:chat:create_by_user",
      "im:chat:moderation:write_only",
      "im:chat:read",
      "im:chat:update",
      "im:feed.flag:read",
      "im:feed.flag:write",
      "im:feed.shortcut:read",
      "im:feed.shortcut:write",
      "im:feed_group_v1:read",
      "im:feed_group_v1:write",
      "im:message",
      "im:message.group_msg:get_as_user",
      "im:message.p2p_msg:get_as_user",
      "im:message.pins:read",
      "im:message.pins:write_only",
      "im:message.reactions:read",
      "im:message.reactions:write_only",
      "im:message.send_as_user",
      "im:message:readonly",
      "im:message:recall",
      "im:message:update",
      "im:resource",
      "search:message"
    ]
  },
  {
    "id": "mail",
    "label": "邮箱",
    "scopes": [
      "im:message",
      "im:message.send_as_user",
      "mail:event",
      "mail:user_mailbox.event.mail_address:read",
      "mail:user_mailbox.folder:read",
      "mail:user_mailbox.folder:write",
      "mail:user_mailbox.mail_contact:read",
      "mail:user_mailbox.mail_contact:write",
      "mail:user_mailbox.message.address:read",
      "mail:user_mailbox.message.body:read",
      "mail:user_mailbox.message.subject:read",
      "mail:user_mailbox.message:modify",
      "mail:user_mailbox.message:readonly",
      "mail:user_mailbox.message:send",
      "mail:user_mailbox.rule:read",
      "mail:user_mailbox.rule:write",
      "mail:user_mailbox:readonly"
    ]
  },
  {
    "id": "markdown",
    "label": "Markdown 文件",
    "scopes": [
      "drive:drive.metadata:readonly",
      "drive:file:download",
      "drive:file:upload"
    ]
  },
  {
    "id": "mindnotes",
    "label": "思维笔记",
    "scopes": [
      "mindnote:node:create",
      "mindnote:node:read"
    ]
  },
  {
    "id": "minutes",
    "label": "妙记",
    "scopes": [
      "minutes:minutes.artifacts:read",
      "minutes:minutes.basic:read",
      "minutes:minutes.media:export",
      "minutes:minutes.search:read",
      "minutes:minutes.upload:write",
      "minutes:minutes:readonly",
      "minutes:minutes:update",
      "minutes:permission:apply"
    ]
  },
  {
    "id": "note",
    "label": "会议笔记",
    "scopes": [
      "vc:note:read"
    ]
  },
  {
    "id": "okr",
    "label": "目标",
    "scopes": [
      "okr:okr.comment.delete",
      "okr:okr.comment.readonly",
      "okr:okr.comment.writeonly",
      "okr:okr.content:readonly",
      "okr:okr.content:writeonly",
      "okr:okr.period:readonly",
      "okr:okr.progress.file:upload",
      "okr:okr.progress:delete",
      "okr:okr.progress:readonly",
      "okr:okr.progress:writeonly",
      "okr:okr.setting:read"
    ]
  },
  {
    "id": "sheets",
    "label": "电子表格",
    "scopes": [
      "docs:document.media:upload",
      "docs:document:export",
      "docs:document:import",
      "drive:drive.metadata:readonly",
      "drive:file:upload",
      "sheets:spreadsheet.meta:read",
      "sheets:spreadsheet.meta:write_only",
      "sheets:spreadsheet:create",
      "sheets:spreadsheet:read",
      "sheets:spreadsheet:write_only"
    ]
  },
  {
    "id": "slides",
    "label": "幻灯片 API",
    "scopes": [
      "docs:document.media:download",
      "docs:document.media:upload",
      "drive:file:download",
      "slides:presentation:create",
      "slides:presentation:read",
      "slides:presentation:screenshot",
      "slides:presentation:update",
      "slides:presentation:write_only",
      "wiki:node:read"
    ]
  },
  {
    "id": "task",
    "label": "任务",
    "scopes": [
      "task:attachment:write",
      "task:comment:write",
      "task:custom_field:read",
      "task:custom_field:write",
      "task:section:read",
      "task:section:write",
      "task:task:read",
      "task:task:write",
      "task:tasklist:read",
      "task:tasklist:write"
    ]
  },
  {
    "id": "vc",
    "label": "会议",
    "scopes": [
      "vc:meeting.interaction:write",
      "vc:meeting.meetingevent:read",
      "vc:meeting.message:write",
      "vc:meeting.realtime:read",
      "vc:meeting.search:read",
      "vc:note:read",
      "vc:record:readonly"
    ]
  },
  {
    "id": "wiki",
    "label": "知识库",
    "scopes": [
      "space:document:move",
      "wiki:member:create",
      "wiki:member:retrieve",
      "wiki:member:update",
      "wiki:node:copy",
      "wiki:node:create",
      "wiki:node:move",
      "wiki:node:read",
      "wiki:node:retrieve",
      "wiki:space:read",
      "wiki:space:retrieve",
      "wiki:space:write_only"
    ]
  }
]);
export const FEISHU_BATCH_EXCLUDED_SCOPES = Object.freeze(["im:message.send_as_user"]);
