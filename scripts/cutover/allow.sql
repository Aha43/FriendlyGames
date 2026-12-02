-- Undo the cutover (#133): legacy immediate starts are allowed again. Changes nothing else.
update public.api_settings set value = 'allowed', updated_at = now()
 where key = 'legacy_starts' and value <> 'allowed'
returning key, value, updated_at;
