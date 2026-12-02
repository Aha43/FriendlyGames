-- The owner's cutover (#133): from the moment this commits, a legacy immediate start that would
-- create a new game is refused. The update waits for every such start already under way (each
-- holds a shared lock on this row until it commits), so none can slip past it.
update public.api_settings set value = 'refused', updated_at = now()
 where key = 'legacy_starts' and value <> 'refused'
returning key, value, updated_at;
