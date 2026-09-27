DO $server_access$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['chat_stream_rooms','chat_room_bans','chat_moderation_audit','chat_user_blocks','chat_user_reports'] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO atlantis_runtime', table_name);
    EXECUTE format('DROP POLICY IF EXISTS atlantis_server_access ON public.%I', table_name);
    EXECUTE format('CREATE POLICY atlantis_server_access ON public.%I TO atlantis_runtime USING (true) WITH CHECK (true)', table_name);
  END LOOP;
END $server_access$;
GRANT USAGE, SELECT ON SEQUENCE public.chat_user_reports_id_seq, public.chat_moderation_audit_id_seq TO atlantis_runtime;
