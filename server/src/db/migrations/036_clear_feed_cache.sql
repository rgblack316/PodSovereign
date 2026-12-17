-- Feeds are cached until a show changes. Clear them once so every show
-- is rebuilt with the show's people on its episodes.
UPDATE podcasts SET feed_cache_xml = NULL, feed_cache_etag = NULL;
