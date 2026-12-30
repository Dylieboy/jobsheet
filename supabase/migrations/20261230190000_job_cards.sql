BEGIN;

CREATE TABLE IF NOT EXISTS public.job_cards (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{1,80}$'),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  job_number integer,
  status text NOT NULL DEFAULT 'working',
  payload jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS job_cards_updated_at_idx
  ON public.job_cards (updated_at DESC);

CREATE TABLE IF NOT EXISTS public.invoice_reservations (
  job_id text PRIMARY KEY CHECK (job_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  invoice text NOT NULL,
  reserved_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.job_store_migrations (
  name text PRIMARY KEY,
  completed_at timestamptz NOT NULL DEFAULT now(),
  record_count integer NOT NULL,
  reservation_count integer NOT NULL
);

ALTER TABLE public.job_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_store_migrations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.job_cards, public.invoice_reservations, public.job_store_migrations
  FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.job_cards, public.invoice_reservations
  TO service_role;

CREATE OR REPLACE FUNCTION public.save_job(p_job jsonb, p_expected_revision integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_id text;
  v_existing public.job_cards%ROWTYPE;
  v_revision integer;
  v_updated_at timestamptz := clock_timestamp();
  v_payload jsonb;
  v_job_number integer;
  v_status text;
BEGIN
  IF jsonb_typeof(p_job) <> 'object' THEN
    RAISE EXCEPTION 'Invalid Job Card payload.';
  END IF;

  v_id := p_job->>'id';
  IF v_id IS NULL OR v_id !~ '^[A-Za-z0-9_-]{1,80}$' OR p_expected_revision IS NULL OR p_expected_revision < 0 THEN
    RAISE EXCEPTION 'Invalid Job Card identity or revision.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_id, 0));
  SELECT * INTO v_existing
    FROM public.job_cards
    WHERE id = v_id
    FOR UPDATE;

  IF NOT FOUND THEN
    IF p_expected_revision <> 0 THEN
      RETURN jsonb_build_object('ok', false, 'revision', 0);
    END IF;
    v_revision := 1;
  ELSE
    IF v_existing.revision <> p_expected_revision THEN
      RETURN jsonb_build_object('ok', false, 'revision', v_existing.revision);
    END IF;
    v_revision := v_existing.revision + 1;
  END IF;

  v_payload := jsonb_set(p_job, '{revision}', to_jsonb(v_revision), true);
  v_payload := jsonb_set(v_payload, '{updatedAt}', to_jsonb(v_updated_at::text), true);
  v_status := COALESCE(NULLIF(v_payload->>'status', ''), 'working');
  IF COALESCE(v_payload->>'jobNumber', '') ~ '^[0-9]{1,10}$' THEN
    v_job_number := (v_payload->>'jobNumber')::integer;
  ELSE
    v_job_number := NULL;
  END IF;

  INSERT INTO public.job_cards (id, revision, updated_at, job_number, status, payload)
  VALUES (v_id, v_revision, v_updated_at, v_job_number, v_status, v_payload)
  ON CONFLICT (id) DO UPDATE
    SET revision = EXCLUDED.revision,
        updated_at = EXCLUDED.updated_at,
        job_number = EXCLUDED.job_number,
        status = EXCLUDED.status,
        payload = EXCLUDED.payload;

  DELETE FROM public.invoice_reservations WHERE job_id = v_id;
  RETURN jsonb_build_object('ok', true, 'job', v_payload);
END;
$function$;

CREATE OR REPLACE FUNCTION public.reserve_next_invoice(p_job_id text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_used integer[] := ARRAY[]::integer[];
  v_number integer;
  v_next integer := 1;
  v_prefix text := '';
  v_digits text;
  v_suffix text := '';
  v_width integer := 3;
  v_invoice text;
BEGIN
  IF p_job_id IS NULL OR p_job_id !~ '^[A-Za-z0-9_-]{1,80}$' THEN
    RAISE EXCEPTION 'Invalid Job Card ID.';
  END IF;

  PERFORM pg_advisory_xact_lock(61001);

  IF NOT EXISTS (SELECT 1 FROM public.job_cards WHERE id = p_job_id) THEN
    RAISE EXCEPTION 'Job Card draft must be saved before reserving an invoice number.';
  END IF;

  FOR v_number IN
    SELECT DISTINCT (parts[2])::integer
    FROM (
      SELECT payload #>> '{pages,new-submission.html,fields,invoice}' AS invoice
      FROM public.job_cards
      UNION ALL
      SELECT reservation.invoice
      FROM public.invoice_reservations AS reservation
      JOIN public.job_cards AS job ON job.id = reservation.job_id
    ) AS invoice_values
    CROSS JOIN LATERAL regexp_match(invoice, '^([^0-9]*)([0-9]+)([^0-9]*)$') AS matches(parts)
    WHERE invoice IS NOT NULL
  LOOP
    v_used := array_append(v_used, v_number);
  END LOOP;

  SELECT parts[1], parts[2], parts[3]
    INTO v_prefix, v_digits, v_suffix
    FROM (
      SELECT payload #>> '{pages,new-submission.html,fields,invoice}' AS invoice
      FROM public.job_cards
      UNION ALL
      SELECT reservation.invoice
      FROM public.invoice_reservations AS reservation
      JOIN public.job_cards AS job ON job.id = reservation.job_id
    ) AS invoice_values
    CROSS JOIN LATERAL regexp_match(invoice, '^([^0-9]*)([0-9]+)([^0-9]*)$') AS matches(parts)
    WHERE invoice IS NOT NULL
    ORDER BY (parts[2])::integer DESC
    LIMIT 1;

  IF v_digits IS NOT NULL THEN
    v_width := length(v_digits);
  END IF;

  WHILE v_next = ANY(v_used) LOOP
    v_next := v_next + 1;
  END LOOP;

  v_invoice := COALESCE(v_prefix, '') || lpad(v_next::text, v_width, '0') || COALESCE(v_suffix, '');
  INSERT INTO public.invoice_reservations (job_id, invoice)
  VALUES (p_job_id, v_invoice)
  ON CONFLICT (job_id) DO UPDATE
    SET invoice = EXCLUDED.invoice,
        reserved_at = clock_timestamp();

  RETURN v_invoice;
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_job(p_job_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF p_job_id IS NULL OR p_job_id !~ '^[A-Za-z0-9_-]{1,80}$' THEN
    RAISE EXCEPTION 'Invalid Job Card ID.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_job_id, 0));
  DELETE FROM public.invoice_reservations WHERE job_id = p_job_id;
  DELETE FROM public.job_cards WHERE id = p_job_id;
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.import_redis_snapshot(p_jobs jsonb, p_reservations jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_job jsonb;
  v_id text;
  v_revision integer;
  v_updated_at timestamptz;
  v_job_number integer;
  v_status text;
  v_count integer := 0;
  v_reservation_count integer := 0;
  v_reservation record;
BEGIN
  IF jsonb_typeof(p_jobs) <> 'array' OR jsonb_typeof(p_reservations) <> 'object' THEN
    RAISE EXCEPTION 'Invalid Redis snapshot format.';
  END IF;

  PERFORM pg_advisory_xact_lock(61002);

  IF EXISTS (SELECT 1 FROM public.job_store_migrations WHERE name = 'redis-production')
     OR EXISTS (SELECT 1 FROM public.job_cards) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'destination_not_empty');
  END IF;

  FOR v_job IN SELECT value FROM jsonb_array_elements(p_jobs) AS items(value)
  LOOP
    v_id := v_job->>'id';
    IF jsonb_typeof(v_job) <> 'object' OR v_id IS NULL OR v_id !~ '^[A-Za-z0-9_-]{1,80}$' THEN
      RAISE EXCEPTION 'Redis snapshot contains an invalid Job Card.';
    END IF;

    IF COALESCE(v_job->>'revision', '') ~ '^[0-9]{1,10}$' THEN
      v_revision := (v_job->>'revision')::integer;
    ELSE
      v_revision := 0;
    END IF;

    IF COALESCE(v_job->>'jobNumber', '') ~ '^[0-9]{1,10}$' THEN
      v_job_number := (v_job->>'jobNumber')::integer;
    ELSE
      v_job_number := NULL;
    END IF;

    v_status := COALESCE(NULLIF(v_job->>'status', ''), 'working');
    v_updated_at := COALESCE(NULLIF(v_job->>'updatedAt', '')::timestamptz, now());

    INSERT INTO public.job_cards (id, revision, updated_at, job_number, status, payload)
    VALUES (v_id, v_revision, v_updated_at, v_job_number, v_status, v_job);
    v_count := v_count + 1;
  END LOOP;

  FOR v_reservation IN
    SELECT key, value FROM jsonb_each_text(p_reservations)
  LOOP
    IF v_reservation.key !~ '^[A-Za-z0-9_-]{1,80}$' THEN
      RAISE EXCEPTION 'Redis snapshot contains an invalid invoice reservation.';
    END IF;
    INSERT INTO public.invoice_reservations (job_id, invoice)
    VALUES (v_reservation.key, v_reservation.value);
    v_reservation_count := v_reservation_count + 1;
  END LOOP;

  INSERT INTO public.job_store_migrations (name, record_count, reservation_count)
  VALUES ('redis-production', v_count, v_reservation_count);

  RETURN jsonb_build_object(
    'ok', true,
    'record_count', v_count,
    'reservation_count', v_reservation_count
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.save_job(jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_next_invoice(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_job(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.import_redis_snapshot(jsonb, jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.save_job(jsonb, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_next_invoice(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_job(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.import_redis_snapshot(jsonb, jsonb) TO service_role;

COMMIT;
