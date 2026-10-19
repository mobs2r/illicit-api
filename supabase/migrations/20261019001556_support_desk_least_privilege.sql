-- Override inherited default grants; support has no transcript-edit or delete endpoint.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omerta_app') THEN
    REVOKE ALL ON support_desk_tickets, support_desk_messages FROM omerta_app;
    REVOKE ALL ON SEQUENCE support_desk_messages_id_seq FROM omerta_app;
    GRANT SELECT, INSERT, UPDATE ON support_desk_tickets TO omerta_app;
    GRANT SELECT, INSERT ON support_desk_messages TO omerta_app;
    GRANT USAGE, SELECT ON SEQUENCE support_desk_messages_id_seq TO omerta_app;
  END IF;
END $$;
