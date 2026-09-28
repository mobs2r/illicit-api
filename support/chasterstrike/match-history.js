'use strict';

const LOCK_HISTORY_SQL = `SELECT id, player_name, map_name, preset, stats, action_status, analyzed_at,
  planned_actions, applied_actions, applied_at,
  SUM((SELECT COALESCE(SUM(CASE
    WHEN action->>'name' IN ('add_time', 'remove_time') AND jsonb_typeof(action->'seconds') = 'number'
    THEN (CASE WHEN action->>'name' = 'add_time' THEN 1 ELSE -1 END)
      * LEAST(31536000, GREATEST(0, (action->>'seconds')::numeric))
    ELSE 0 END), 0)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(applied_actions) = 'array' THEN applied_actions ELSE '[]'::jsonb END) AS action
  )) OVER () AS lock_net_seconds,
  COUNT(*) FILTER (WHERE action_status IN ('failed', 'partial', 'processing')) OVER () AS unconfirmed_changes
  FROM chasterstrike_demo_logs
  WHERE chaster_lock_id = $1
  ORDER BY analyzed_at DESC LIMIT 30`;

module.exports = { LOCK_HISTORY_SQL };
