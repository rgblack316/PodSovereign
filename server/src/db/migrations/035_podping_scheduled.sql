-- Podping when a live show is scheduled (not just when it goes live and ends).
ALTER TABLE podping_queue DROP CONSTRAINT IF EXISTS podping_queue_reason_check;
ALTER TABLE podping_queue ADD CONSTRAINT podping_queue_reason_check
  CHECK (reason IN ('update', 'live', 'liveEnd', 'scheduled'));
