# Profile comments

Comments on a player's profile page. Code: `support/profile-comments.js`. Migration: `supabase/migrations/20261101140000_profile_comments.sql`, held in `support/schema-bootstrap.js` until the owner approves it and a fresh backup exists. Until then every route answers 503, and the Comments tab and the setting stay hidden: the page asks `GET /api/profile-comments-status`, which checks that the table and the report column exist (cached for 60 seconds).

## Who can see and post

The owner picks `profileComments` in settings: `off`, `friends` or `everyone`. The default is `friends`.

| Mode | Who can read | Who can post |
| --- | --- | --- |
| off | Owner only (so they can still delete old comments) | Nobody |
| friends | Owner and accepted friends | Owner and accepted friends |
| everyone | Anyone who can open the profile, plus friends | Any signed-in player who can read |

A block in either direction between the owner and a signed-in viewer shuts that viewer out in every mode. A banned owner's profile takes no new comments, and the old ones stay visible to the same people.

Friends is the default because comments are written by other people about the owner. Nothing becomes public until the owner chooses it, and strangers cannot post on a profile the owner never looked at.

## Safety

- Banned players (`players.banned_at`) and chat-banned players (`ensureChatCanPost`) cannot post. Comments by banned or deleted players are hidden.
- A block in either direction stops posting (`chatSafety.assertContact`). Comments from players the owner or the viewer blocked are hidden.
- Bodies go through `moderateChatBody`: links, blocked terms and control characters are handled as in chat. 500 characters at most, measured on the filtered text that is stored, and the same text twice within 10 minutes is refused.
- Rate limits: 3 a minute, 50 a day, 3 on one profile every 10 minutes. Reports share the `chat-report:` limit (10 an hour).
- Report writes to `chat_user_reports` with `channel = 'profile'`, a copy of the comment text as evidence and `profile_comment_id`. It shows up in the existing moderator queue.
- One report per reporter and comment. The migration swaps the old table-wide `UNIQUE (reporter_id, target_id)` for two partial unique indexes: `chat_user_reports_chat_once` (reporter, target) where `channel <> 'profile'`, and `chat_user_reports_profile_once` (reporter, comment) where `channel = 'profile'`. A profile report and a chat report about the same person no longer block each other. Chat reports now name `ON CONFLICT (reporter_id,target_id) WHERE channel <> 'profile'`, which matches both the old key and the new index. Ship the code first, then run the migration.

**No rollback past this PR once the migration has run.** After the old `UNIQUE (reporter_id, target_id)` key is gone, code older than this PR fails every chat report: its `ON CONFLICT (reporter_id,target_id)` has no matching constraint (error 42P10). Rolling back to a deploy older than this PR would need the key added back first.

Apply by hand only as one transaction: `psql -1 -v ON_ERROR_STOP=1 -f supabase/migrations/20261101140000_profile_comments.sql`. The file has no BEGIN/COMMIT of its own because the migrate runner wraps it.
- Authors are shown by name, UID and avatar only. Steam IDs are never returned, and Discord CDN avatars (which carry the Discord ID) are left out.

## Deleting

The owner can delete any comment on their profile, the author can delete their own and chat moderators can delete any. Delete removes the comment row, so the text is gone straight away. A report keeps its own copy of the text as evidence, and that copy stays until the report is cleaned up. Account deletion removes comments by and on the account through `ACCOUNT_ID_COLUMNS`.

## Routes

- `GET /api/profile-comments/:uid?before=<id>` (sign-in optional)
- `POST /api/profile-comments/:uid` `{ body }`
- `DELETE /api/profile-comments/comment/:id`
- `POST /api/profile-comments/comment/:id/report` `{ category, details }`

The setting is saved through the existing `POST /api/settings`.
