-- Read-only: whether legacy immediate starts are allowed or refused (#133).
select key, value, updated_at from public.api_settings where key = 'legacy_starts';
