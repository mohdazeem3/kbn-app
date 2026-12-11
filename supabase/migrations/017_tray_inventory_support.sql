-- ============================================================================
-- Migration 017: Tray Inventory Support (20 kg Trays Alongside Box Inventory)
-- Target Project: KBN Fruits and Traders
--
-- Prerequisites:
--   - Live production schema (Dec 8 baseline) + Migration 016 applied.
--   - Strictly preserves all existing Box formulas, records, and workflows.
--   - Zero Box-to-kg conversion (Boxes have unit = 'box', kg_per_tray = NULL).
--   - Only Trays carry 20 kg/tray (unit = 'tray', kg_per_tray = 20).
--   - Tray amount = trays * 20 * price_per_kg (Purchase & Sale & Return).
--   - Preserves all Migration 016 discount & reversal behavior cleanly.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Drop view dependent on stock_batches.purchase_amount before column rebuild
-- ----------------------------------------------------------------------------
DROP VIEW IF EXISTS public.available_stock_batches;

-- ----------------------------------------------------------------------------
-- 2. Extend inventory & delivery tables with unit separation and kg_per_tray
-- ----------------------------------------------------------------------------
ALTER TABLE public.stock_batches
  ADD COLUMN IF NOT EXISTS unit text NOT NULL DEFAULT 'box',
  ADD COLUMN IF NOT EXISTS kg_per_tray integer NULL;

ALTER TABLE public.stock_batches
  DROP CONSTRAINT IF EXISTS stock_batches_unit_check,
  DROP CONSTRAINT IF EXISTS stock_batches_unit_weight_check;

ALTER TABLE public.stock_batches
  ADD CONSTRAINT stock_batches_unit_check
    CHECK (unit IN ('box', 'tray')),
  ADD CONSTRAINT stock_batches_unit_weight_check
    CHECK (
      (unit = 'box' AND kg_per_tray IS NULL)
      OR
      (unit = 'tray' AND kg_per_tray IS NOT NULL AND kg_per_tray = 20)
    );

-- Rebuild generated column purchase_amount:
-- Box branch remains verbatim identical: ROUND(boxes_received::numeric * purchase_rate, 2)
-- Tray branch applies exact 20 kg/tray multiplier: ROUND((boxes_received::numeric * kg_per_tray) * purchase_rate, 2)
ALTER TABLE public.stock_batches
  DROP COLUMN IF EXISTS purchase_amount;

ALTER TABLE public.stock_batches
  ADD COLUMN purchase_amount numeric(12,2) GENERATED ALWAYS AS (
    CASE
      WHEN unit = 'tray' THEN ROUND(((boxes_received::numeric * kg_per_tray) * purchase_rate), 2)
      ELSE ROUND((boxes_received::numeric * purchase_rate), 2)
    END
  ) STORED;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'stock_batches_id_fruit_variety_unit_uidx'
       AND conrelid = 'public.stock_batches'::regclass
  ) THEN
    ALTER TABLE public.stock_batches
      ADD CONSTRAINT stock_batches_id_fruit_variety_unit_uidx
      UNIQUE (id, fruit_id, variety_id, unit);
  END IF;
END;
$$;

ALTER TABLE public.stock_deliveries
  ADD COLUMN IF NOT EXISTS total_trays integer NOT NULL DEFAULT 0;

ALTER TABLE public.stock_deliveries
  DROP CONSTRAINT IF EXISTS stock_deliveries_total_trays_check;

ALTER TABLE public.stock_deliveries
  ADD CONSTRAINT stock_deliveries_total_trays_check
    CHECK (total_trays >= 0);

ALTER TABLE public.stock_delivery_corrections
  ADD COLUMN IF NOT EXISTS previous_total_trays integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS new_total_trays integer NOT NULL DEFAULT 0;

ALTER TABLE public.stock_delivery_corrections
  DROP CONSTRAINT IF EXISTS stock_delivery_corrections_previous_total_trays_check,
  DROP CONSTRAINT IF EXISTS stock_delivery_corrections_new_total_trays_check;

ALTER TABLE public.stock_delivery_corrections
  ADD CONSTRAINT stock_delivery_corrections_previous_total_trays_check
    CHECK (previous_total_trays >= 0),
  ADD CONSTRAINT stock_delivery_corrections_new_total_trays_check
    CHECK (new_total_trays >= 0);

-- ----------------------------------------------------------------------------
-- 3. Extend sales, allocation, and return tables with strict unit isolation
-- ----------------------------------------------------------------------------
ALTER TABLE public.bill_items
  ADD COLUMN IF NOT EXISTS unit text NOT NULL DEFAULT 'box',
  ADD COLUMN IF NOT EXISTS kg_per_tray integer NULL;

ALTER TABLE public.bill_items
  DROP CONSTRAINT IF EXISTS bill_items_unit_check,
  DROP CONSTRAINT IF EXISTS bill_items_unit_weight_check;

ALTER TABLE public.bill_items
  ADD CONSTRAINT bill_items_unit_check
    CHECK (unit IN ('box', 'tray')),
  ADD CONSTRAINT bill_items_unit_weight_check
    CHECK (
      (unit = 'box' AND kg_per_tray IS NULL)
      OR
      (unit = 'tray' AND kg_per_tray IS NOT NULL AND kg_per_tray = 20)
    );

-- Rebuild generated column line_total:
-- Box branch remains verbatim identical: ROUND(boxes::numeric * sell_rate, 2)
-- Tray branch applies exact 20 kg/tray multiplier: ROUND((boxes::numeric * kg_per_tray) * sell_rate, 2)
ALTER TABLE public.bill_items
  DROP COLUMN IF EXISTS line_total;

ALTER TABLE public.bill_items
  ADD COLUMN line_total numeric(12,2) GENERATED ALWAYS AS (
    CASE
      WHEN unit = 'tray' THEN ROUND(((boxes::numeric * kg_per_tray) * sell_rate), 2)
      ELSE ROUND((boxes::numeric * sell_rate), 2)
    END
  ) STORED;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'bill_items_id_fruit_variety_unit_uidx'
       AND conrelid = 'public.bill_items'::regclass
  ) THEN
    ALTER TABLE public.bill_items
      ADD CONSTRAINT bill_items_id_fruit_variety_unit_uidx
      UNIQUE (id, fruit_id, variety_id, unit);
  END IF;
END;
$$;

ALTER TABLE public.bill_item_batch_allocations
  ADD COLUMN IF NOT EXISTS unit text NOT NULL DEFAULT 'box';

ALTER TABLE public.bill_item_batch_allocations
  DROP CONSTRAINT IF EXISTS bill_item_batch_allocations_unit_check,
  DROP CONSTRAINT IF EXISTS biba_batch_fkey,
  DROP CONSTRAINT IF EXISTS biba_item_fkey;

ALTER TABLE public.bill_item_batch_allocations
  ADD CONSTRAINT bill_item_batch_allocations_unit_check
    CHECK (unit IN ('box', 'tray')),
  ADD CONSTRAINT biba_batch_fkey
    FOREIGN KEY (batch_id, fruit_id, variety_id, unit)
    REFERENCES public.stock_batches(id, fruit_id, variety_id, unit),
  ADD CONSTRAINT biba_item_fkey
    FOREIGN KEY (bill_item_id, fruit_id, variety_id, unit)
    REFERENCES public.bill_items(id, fruit_id, variety_id, unit) ON DELETE CASCADE;

ALTER TABLE public.bill_returns
  ADD COLUMN IF NOT EXISTS total_trays integer NOT NULL DEFAULT 0;

ALTER TABLE public.bill_returns
  DROP CONSTRAINT IF EXISTS bill_returns_total_boxes_check,
  DROP CONSTRAINT IF EXISTS bill_returns_total_trays_check,
  DROP CONSTRAINT IF EXISTS bill_returns_total_packages_check;

ALTER TABLE public.bill_returns
  ADD CONSTRAINT bill_returns_total_boxes_check
    CHECK (total_boxes >= 0),
  ADD CONSTRAINT bill_returns_total_trays_check
    CHECK (total_trays >= 0),
  ADD CONSTRAINT bill_returns_total_packages_check
    CHECK ((total_boxes + total_trays) > 0);

ALTER TABLE public.bill_return_items
  ADD COLUMN IF NOT EXISTS unit text NOT NULL DEFAULT 'box',
  ADD COLUMN IF NOT EXISTS kg_per_tray integer NULL;

ALTER TABLE public.bill_return_items
  DROP CONSTRAINT IF EXISTS bill_return_items_unit_check,
  DROP CONSTRAINT IF EXISTS bill_return_items_unit_weight_check;

ALTER TABLE public.bill_return_items
  ADD CONSTRAINT bill_return_items_unit_check
    CHECK (unit IN ('box', 'tray')),
  ADD CONSTRAINT bill_return_items_unit_weight_check
    CHECK (
      (unit = 'box' AND kg_per_tray IS NULL)
      OR
      (unit = 'tray' AND kg_per_tray IS NOT NULL AND kg_per_tray = 20)
    );

-- ----------------------------------------------------------------------------
-- 4. Recreate/Update Views (preserve exact existing column order, append new)
-- ----------------------------------------------------------------------------
CREATE VIEW public.available_stock_batches
WITH (security_invoker = true) AS
SELECT
  sb.id                                        AS batch_id,
  sb.delivery_id,
  sd.delivery_no,
  sd.received_date,
  sb.line_no,
  sb.fruit_id,
  f.name                                       AS fruit_name,
  sb.variety_id,
  fv.name                                      AS variety_name,
  fv.default_sell_rate,
  sd.supplier_id,
  s.name                                       AS supplier_name,
  s.active                                     AS supplier_active,
  sb.boxes_received,
  sb.boxes_remaining,
  (sb.boxes_received - sb.boxes_remaining)     AS boxes_sold,
  sb.purchase_rate,
  sb.purchase_amount,
  CASE
    WHEN sb.unit = 'tray' THEN ROUND(((sb.boxes_remaining::numeric * sb.kg_per_tray) * sb.purchase_rate), 2)
    ELSE ROUND((sb.boxes_remaining::numeric * sb.purchase_rate), 2)
  END                                          AS remaining_stock_value,
  sd.note                                      AS delivery_note,
  sb.created_at,
  sb.unit,
  sb.kg_per_tray,
  CASE
    WHEN sb.unit = 'tray' THEN (sb.boxes_received * sb.kg_per_tray)::integer
    ELSE NULL::integer
  END                                          AS received_kg,
  CASE
    WHEN sb.unit = 'tray' THEN (sb.boxes_remaining * sb.kg_per_tray)::integer
    ELSE NULL::integer
  END                                          AS remaining_kg
FROM public.stock_batches sb
JOIN public.stock_deliveries sd ON sd.id = sb.delivery_id
JOIN public.fruits f            ON f.id  = sb.fruit_id
JOIN public.fruit_varieties fv  ON fv.id = sb.variety_id
JOIN public.suppliers s         ON s.id  = sd.supplier_id
WHERE sd.status = 'active';

CREATE OR REPLACE VIEW public.delivery_balances
WITH (security_invoker = true) AS
WITH delivery_paid AS (
  SELECT
    spa.delivery_id,
    COALESCE(SUM(spa.amount), 0)::numeric(12,2) AS amount_paid
  FROM public.supplier_payment_allocations spa
  JOIN public.supplier_payments sp ON sp.id = spa.supplier_payment_id
  WHERE spa.delivery_id IS NOT NULL
    AND spa.status = 'active'
    AND sp.status = 'active'
  GROUP BY spa.delivery_id
),
delivery_stock AS (
  SELECT
    sb.delivery_id,
    COALESCE(SUM(sb.boxes_remaining) FILTER (WHERE sb.unit = 'box'), 0)::integer  AS boxes_remaining,
    COALESCE(SUM(sb.boxes_remaining) FILTER (WHERE sb.unit = 'tray'), 0)::integer AS trays_remaining
  FROM public.stock_batches sb
  GROUP BY sb.delivery_id
),
delivery_fruits_raw AS (
  SELECT sb.delivery_id, sb.fruit_id, f.name AS fruit_name
  FROM public.stock_batches sb
  JOIN public.fruits f ON f.id = sb.fruit_id
  UNION
  SELECT sd_1.id AS delivery_id, sd_1.fruit_id, f.name AS fruit_name
  FROM public.stock_deliveries sd_1
  JOIN public.fruits f ON f.id = sd_1.fruit_id
  WHERE sd_1.fruit_id IS NOT NULL
),
delivery_fruits AS (
  SELECT
    dfr.delivery_id,
    (array_agg(dfr.fruit_id ORDER BY dfr.fruit_name))[1]     AS primary_fruit_id,
    array_agg(dfr.fruit_id ORDER BY dfr.fruit_name)          AS fruit_ids,
    string_agg(dfr.fruit_name, ', ' ORDER BY dfr.fruit_name) AS fruit_names,
    COUNT(dfr.fruit_id)::integer                             AS fruit_count
  FROM delivery_fruits_raw dfr
  GROUP BY dfr.delivery_id
)
SELECT
  sd.id                                                                 AS delivery_id,
  sd.delivery_no,
  sd.supplier_id,
  s.name                                                                AS supplier_name,
  s.active                                                              AS supplier_active,
  CASE
    WHEN COALESCE(df.fruit_count, 0) = 1 THEN df.primary_fruit_id
    ELSE NULL::uuid
  END                                                                   AS fruit_id,
  COALESCE(df.fruit_names, 'Unknown fruit')                             AS fruit_name,
  sd.received_date,
  sd.total_boxes                                                        AS boxes_received,
  COALESCE(ds.boxes_remaining, 0)                                       AS boxes_remaining,
  sd.total_amount                                                       AS purchase_amount,
  COALESCE(dp.amount_paid, 0)::numeric(12,2)                            AS amount_paid,
  CASE
    WHEN sd.status = 'active'
      THEN (sd.total_amount - COALESCE(dp.amount_paid, 0))::numeric(12,2)
    ELSE 0::numeric(12,2)
  END                                                                   AS outstanding_amount,
  CASE
    WHEN sd.status = 'cancelled'                            THEN 'cancelled'
    WHEN COALESCE(dp.amount_paid, 0) >= sd.total_amount     THEN 'paid'
    WHEN COALESCE(dp.amount_paid, 0) = 0                    THEN 'unpaid'
    ELSE 'partial'
  END                                                                   AS payment_status,
  sd.status,
  sd.cancelled_at,
  sd.cancel_reason,
  sd.note,
  sd.created_at,
  COALESCE(df.fruit_ids, ARRAY[]::uuid[])                               AS fruit_ids,
  COALESCE(df.fruit_count, 0)::integer                                  AS fruit_count,
  sd.total_trays                                                        AS trays_received,
  COALESCE(ds.trays_remaining, 0)::integer                              AS trays_remaining,
  (sd.total_trays * 20)::integer                                        AS received_tray_kg,
  (COALESCE(ds.trays_remaining, 0) * 20)::integer                       AS remaining_tray_kg
FROM public.stock_deliveries sd
JOIN public.suppliers s       ON s.id = sd.supplier_id
LEFT JOIN delivery_fruits df  ON df.delivery_id = sd.id
LEFT JOIN delivery_paid dp    ON dp.delivery_id = sd.id
LEFT JOIN delivery_stock ds   ON ds.delivery_id = sd.id;

CREATE OR REPLACE VIEW public.supplier_balances
WITH (security_invoker = true) AS
WITH ob_paid AS (
  SELECT
    spa.opening_balance_id,
    COALESCE(SUM(spa.amount), 0)::numeric(12,2) AS amount_paid
  FROM public.supplier_payment_allocations spa
  JOIN public.supplier_payments sp ON sp.id = spa.supplier_payment_id
  WHERE spa.opening_balance_id IS NOT NULL
    AND spa.status = 'active'
    AND sp.status = 'active'
  GROUP BY spa.opening_balance_id
),
ob_agg AS (
  SELECT
    sob.supplier_id,
    sob.id                                     AS opening_balance_id,
    sob.amount                                 AS opening_balance,
    COALESCE(op.amount_paid, 0)::numeric(12,2) AS opening_balance_paid
  FROM public.supplier_opening_balances sob
  LEFT JOIN ob_paid op ON op.opening_balance_id = sob.id
  WHERE sob.status = 'active'
),
del_agg AS (
  SELECT
    db.supplier_id,
    COUNT(*)::integer                                      AS active_deliveries_count,
    COALESCE(SUM(db.boxes_received), 0)::integer           AS total_boxes_received,
    COALESCE(SUM(db.purchase_amount), 0)::numeric(12,2)    AS deliveries_total,
    COALESCE(SUM(db.amount_paid), 0)::numeric(12,2)        AS deliveries_paid,
    COALESCE(SUM(db.outstanding_amount), 0)::numeric(12,2) AS deliveries_outstanding,
    COALESCE(SUM(db.trays_received), 0)::integer           AS total_trays_received
  FROM public.delivery_balances db
  WHERE db.status = 'active'
  GROUP BY db.supplier_id
),
fruits_raw AS (
  SELECT sf.supplier_id, sf.fruit_id, f.name AS fruit_name
  FROM public.supplier_fruits sf
  JOIN public.fruits f ON f.id = sf.fruit_id
  UNION
  SELECT s_1.id AS supplier_id, s_1.fruit_id, f.name AS fruit_name
  FROM public.suppliers s_1
  JOIN public.fruits f ON f.id = s_1.fruit_id
  WHERE s_1.fruit_id IS NOT NULL
),
fruits_agg AS (
  SELECT
    fr.supplier_id,
    (array_agg(fr.fruit_id ORDER BY fr.fruit_name))[1]       AS primary_fruit_id,
    array_agg(fr.fruit_id ORDER BY fr.fruit_name)            AS fruit_ids,
    string_agg(fr.fruit_name, ', ' ORDER BY fr.fruit_name)   AS fruit_names,
    COUNT(fr.fruit_id)::integer                              AS fruit_count
  FROM fruits_raw fr
  GROUP BY fr.supplier_id
)
SELECT
  s.id                                                                            AS supplier_id,
  s.name,
  s.phone,
  CASE
    WHEN COALESCE(fa.fruit_count, 0) = 1 THEN fa.primary_fruit_id
    ELSE NULL::uuid
  END                                                                             AS fruit_id,
  COALESCE(fa.fruit_names, 'No fruits linked')                                    AS fruit_name,
  s.active,
  ob.opening_balance_id,
  COALESCE(ob.opening_balance, 0)::numeric(12,2)                                  AS opening_balance,
  COALESCE(ob.opening_balance_paid, 0)::numeric(12,2)                             AS opening_balance_paid,
  (COALESCE(ob.opening_balance, 0) - COALESCE(ob.opening_balance_paid, 0))::numeric(12,2) AS opening_balance_outstanding,
  COALESCE(da.active_deliveries_count, 0)                                         AS active_deliveries_count,
  COALESCE(da.total_boxes_received, 0)                                            AS total_boxes_received,
  COALESCE(da.deliveries_total, 0)::numeric(12,2)                                 AS deliveries_total,
  COALESCE(da.deliveries_paid, 0)::numeric(12,2)                                  AS deliveries_paid,
  COALESCE(da.deliveries_outstanding, 0)::numeric(12,2)                           AS deliveries_outstanding,
  (
    (COALESCE(ob.opening_balance, 0) - COALESCE(ob.opening_balance_paid, 0))
    + COALESCE(da.deliveries_outstanding, 0)
  )::numeric(12,2)                                                                AS outstanding_balance,
  COALESCE(fa.fruit_ids, ARRAY[]::uuid[])                                         AS fruit_ids,
  COALESCE(fa.fruit_count, 0)                                                     AS fruit_count,
  COALESCE(da.total_trays_received, 0)                                            AS total_trays_received
FROM public.suppliers s
LEFT JOIN fruits_agg fa ON fa.supplier_id = s.id
LEFT JOIN ob_agg ob     ON ob.supplier_id = s.id
LEFT JOIN del_agg da    ON da.supplier_id = s.id;

REVOKE ALL ON TABLE
  public.available_stock_batches,
  public.delivery_balances,
  public.supplier_balances
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.available_stock_batches,
  public.delivery_balances,
  public.supplier_balances
TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Update RPC: receive_stock_delivery (exact 9-arg signature preserved)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.receive_stock_delivery(
  p_supplier_id     uuid,
  p_received_date   date,
  p_items           jsonb,
  p_note            text DEFAULT NULL::text,
  p_paid_cash       numeric DEFAULT 0,
  p_paid_upi        numeric DEFAULT 0,
  p_payment_note    text DEFAULT NULL::text,
  p_idempotency_key uuid DEFAULT NULL::uuid,
  p_fruit_id        uuid DEFAULT NULL::uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_existing_id        uuid;
  v_date               date := COALESCE(p_received_date, public.shop_today());
  v_year               integer;
  v_num                integer;
  v_prefix             text;
  v_delivery_no        text;
  v_delivery_id        uuid;
  v_total_boxes        integer := 0;
  v_total_trays        integer := 0;
  v_total_amount       numeric(12,2) := 0;
  v_paid_cash          numeric(12,2) := ROUND(COALESCE(p_paid_cash, 0), 2);
  v_paid_upi           numeric(12,2) := ROUND(COALESCE(p_paid_upi, 0), 2);
  v_payment_id         uuid;
  v_line_amount        numeric(12,2);
  v_boxes_text         text;
  v_boxes              integer;
  v_rate               numeric(12,2);
  v_line_fruit_id      uuid;
  v_variety_id         uuid;
  v_unit               text;
  v_kg_per_tray        integer;
  v_first_fruit_id     uuid := NULL;
  v_distinct_fruits    integer := 0;
  v_header_fruit_id    uuid := NULL;
  r                    record;
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('receive_stock_delivery:' || p_idempotency_key::text, 0));
    SELECT id INTO v_existing_id
      FROM public.stock_deliveries
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN v_existing_id;
    END IF;
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one variety line to the delivery.';
  END IF;

  IF v_paid_cash < 0 OR v_paid_upi < 0 THEN
    RAISE EXCEPTION 'Paid cash and UPI amounts cannot be negative.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.suppliers
     WHERE id = p_supplier_id AND active = true
  ) THEN
    RAISE EXCEPTION 'Selected supplier is inactive or does not exist.';
  END IF;

  BEGIN
    SELECT
      COUNT(DISTINCT resolved_fruit)::integer,
      (array_agg(DISTINCT resolved_fruit))[1]
    INTO
      v_distinct_fruits,
      v_first_fruit_id
    FROM (
      SELECT
        COALESCE(
          NULLIF(btrim(COALESCE(x.elem ->> 'fruit_id', '')), '')::uuid,
          p_fruit_id
        ) AS resolved_fruit
      FROM jsonb_array_elements(p_items) AS x(elem)
    ) sub
    WHERE resolved_fruit IS NOT NULL;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'One or more variety lines contain an invalid fruit ID.';
  END;

  IF v_distinct_fruits = 1 THEN
    v_header_fruit_id := v_first_fruit_id;
  ELSE
    v_header_fruit_id := NULL;
  END IF;

  v_year := EXTRACT(YEAR FROM v_date)::integer;
  SELECT COALESCE(delivery_prefix, 'DEL') INTO v_prefix
    FROM public.shop_profile WHERE id = true;
  v_prefix := COALESCE(v_prefix, 'DEL');

  INSERT INTO public.delivery_counters (year, last_number)
  VALUES (v_year, 1)
  ON CONFLICT (year) DO UPDATE
    SET last_number = public.delivery_counters.last_number + 1
  RETURNING last_number INTO v_num;

  v_delivery_no := v_prefix || '-' || v_year || '-' || lpad(v_num::text, 6, '0');

  INSERT INTO public.stock_deliveries (
    delivery_no, supplier_id, fruit_id, received_date, note, idempotency_key
  )
  VALUES (
    v_delivery_no, p_supplier_id, v_header_fruit_id, v_date, NULLIF(btrim(p_note), ''), p_idempotency_key
  )
  RETURNING id INTO v_delivery_id;

  FOR r IN
    SELECT e.ord, e.value
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(value, ord)
     ORDER BY e.ord
  LOOP
    IF jsonb_typeof(r.value) <> 'object' THEN
      RAISE EXCEPTION 'Invalid item format on line %.', r.ord;
    END IF;

    BEGIN
      v_line_fruit_id := COALESCE(
        NULLIF(btrim(COALESCE(r.value ->> 'fruit_id', '')), '')::uuid,
        p_fruit_id
      );
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid fruit ID on line %.', r.ord;
    END;

    IF v_line_fruit_id IS NULL THEN
      RAISE EXCEPTION 'Fruit category is required for batch line %.', r.ord;
    END IF;

    BEGIN
      v_variety_id := (r.value ->> 'variety_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid variety selected on line %.', r.ord;
    END;

    IF v_variety_id IS NULL THEN
      RAISE EXCEPTION 'Variety is required on line %.', r.ord;
    END IF;

    v_unit := LOWER(COALESCE(NULLIF(btrim(r.value ->> 'unit'), ''), 'box'));
    IF v_unit NOT IN ('box', 'tray') THEN
      RAISE EXCEPTION 'Unit on line % must be box or tray.', r.ord;
    END IF;
    v_kg_per_tray := CASE WHEN v_unit = 'tray' THEN 20 ELSE NULL END;

    IF NOT EXISTS (SELECT 1 FROM public.fruits WHERE id = v_line_fruit_id AND active = true) THEN
      RAISE EXCEPTION 'Fruit category on line % is inactive or does not exist.', r.ord;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.fruit_varieties
       WHERE id = v_variety_id
         AND fruit_id = v_line_fruit_id
         AND active = true
    ) THEN
      RAISE EXCEPTION 'Variety on line % is inactive or does not belong to the selected fruit.', r.ord;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.supplier_fruits
       WHERE supplier_id = p_supplier_id
         AND fruit_id = v_line_fruit_id
    ) THEN
      RAISE EXCEPTION 'Selected supplier is not registered to supply this fruit category on line %.', r.ord;
    END IF;

    v_boxes_text := btrim(COALESCE(r.value ->> 'boxes', ''));
    IF v_boxes_text !~ '^[1-9][0-9]*$' THEN
      RAISE EXCEPTION '% on line % must be a whole number greater than zero.',
        CASE WHEN v_unit = 'tray' THEN 'Trays' ELSE 'Boxes' END, r.ord;
    END IF;
    BEGIN
      v_boxes := v_boxes_text::integer;
    EXCEPTION WHEN numeric_value_out_of_range THEN
      RAISE EXCEPTION '% on line % is too large.',
        CASE WHEN v_unit = 'tray' THEN 'Trays' ELSE 'Boxes' END, r.ord;
    END;

    BEGIN
      v_rate := ROUND((r.value ->> 'purchase_rate')::numeric, 2);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Invalid purchase rate on line %.', r.ord;
    END;

    IF v_rate IS NULL OR v_rate <= 0 THEN
      RAISE EXCEPTION 'Purchase rate on line % is required and must be greater than zero.', r.ord;
    END IF;

    INSERT INTO public.stock_batches (
      delivery_id, line_no, fruit_id, variety_id,
      boxes_received, boxes_remaining, purchase_rate, unit, kg_per_tray
    )
    VALUES (
      v_delivery_id, r.ord::integer, v_line_fruit_id, v_variety_id,
      v_boxes, v_boxes, v_rate, v_unit, v_kg_per_tray
    )
    RETURNING purchase_amount INTO v_line_amount;

    IF v_unit = 'tray' THEN
      v_total_trays := v_total_trays + v_boxes;
    ELSE
      v_total_boxes := v_total_boxes + v_boxes;
    END IF;
    v_total_amount := v_total_amount + v_line_amount;
  END LOOP;

  UPDATE public.stock_deliveries
     SET total_boxes  = v_total_boxes,
         total_trays  = v_total_trays,
         total_amount = v_total_amount
   WHERE id = v_delivery_id;

  IF (v_paid_cash + v_paid_upi) > v_total_amount THEN
    RAISE EXCEPTION 'Immediate payment (%) cannot exceed delivery purchase total (%).',
      (v_paid_cash + v_paid_upi), v_total_amount;
  END IF;

  IF v_paid_cash > 0 THEN
    INSERT INTO public.supplier_payments (
      supplier_id, payment_origin, amount, mode, payment_date, note
    )
    VALUES (
      p_supplier_id, 'delivery_receipt', v_paid_cash, 'cash', v_date,
      COALESCE(NULLIF(btrim(p_payment_note), ''), 'Immediate payment for ' || v_delivery_no)
    )
    RETURNING id INTO v_payment_id;

    INSERT INTO public.supplier_payment_allocations (
      supplier_payment_id, delivery_id, amount
    )
    VALUES (
      v_payment_id, v_delivery_id, v_paid_cash
    );
  END IF;

  IF v_paid_upi > 0 THEN
    INSERT INTO public.supplier_payments (
      supplier_id, payment_origin, amount, mode, payment_date, note
    )
    VALUES (
      p_supplier_id, 'delivery_receipt', v_paid_upi, 'upi', v_date,
      COALESCE(NULLIF(btrim(p_payment_note), ''), 'Immediate payment for ' || v_delivery_no)
    )
    RETURNING id INTO v_payment_id;

    INSERT INTO public.supplier_payment_allocations (
      supplier_payment_id, delivery_id, amount
    )
    VALUES (
      v_payment_id, v_delivery_id, v_paid_upi
    );
  END IF;

  RETURN v_delivery_id;
END;
$$;

REVOKE ALL ON FUNCTION public.receive_stock_delivery(uuid, date, jsonb, text, numeric, numeric, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_stock_delivery(uuid, date, jsonb, text, numeric, numeric, text, uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Update RPC: edit_stock_delivery (exact 4-arg signature preserved)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.edit_stock_delivery(
  p_delivery_id       uuid,
  p_items             jsonb,
  p_note              text DEFAULT NULL::text,
  p_correction_reason text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $$
DECLARE
  v_delivery            record;
  v_corrected_by        uuid;
  v_reason              text := NULLIF(btrim(p_correction_reason), '');
  v_previous_items      jsonb;
  v_new_items           jsonb;
  v_active_paid         numeric(12,2) := 0;

  r                     record;
  v_item_batch_id       uuid;
  v_line_fruit_id       uuid;
  v_variety_id          uuid;
  v_unit                text;
  v_kg_per_tray         integer;
  v_boxes_text          text;
  v_boxes               integer;
  v_rate                numeric(12,2);

  v_submitted_batch_ids uuid[] := ARRAY[]::uuid[];
  v_existing_batch      record;
  v_sold_boxes          integer;
  v_has_allocations     boolean;
  v_new_total_boxes     integer := 0;
  v_new_total_trays     integer := 0;
  v_new_total_amount    numeric(12,2) := 0;
  v_distinct_fruits     integer;
  v_first_fruit_id      uuid;
  v_header_fruit_id     uuid;
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  v_corrected_by := COALESCE(auth.uid(), (SELECT user_id FROM public.profiles WHERE active = true LIMIT 1));
  IF v_corrected_by IS NULL THEN
    RAISE EXCEPTION 'Active user session required for audit logging.';
  END IF;

  IF p_delivery_id IS NULL THEN
    RAISE EXCEPTION 'Delivery ID is required.';
  END IF;

  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Correction reason is required.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Delivery must contain at least one batch item.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('stock_delivery:' || p_delivery_id::text, 0));

  SELECT id, delivery_no, supplier_id, fruit_id, received_date, total_boxes, total_trays, total_amount, note, status
    INTO v_delivery
    FROM public.stock_deliveries
   WHERE id = p_delivery_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stock delivery not found.';
  END IF;

  IF v_delivery.status = 'cancelled' THEN
    RAISE EXCEPTION 'Delivery % is cancelled and cannot be edited.', v_delivery.delivery_no;
  END IF;

  IF v_delivery.status <> 'active' THEN
    RAISE EXCEPTION 'Delivery % is not active and cannot be edited.', v_delivery.delivery_no;
  END IF;

  PERFORM 1
    FROM public.stock_batches
   WHERE delivery_id = p_delivery_id
   ORDER BY id
     FOR UPDATE;

  PERFORM 1
    FROM public.supplier_payments sp
   WHERE sp.id IN (
     SELECT DISTINCT spa.supplier_payment_id
       FROM public.supplier_payment_allocations spa
      WHERE spa.delivery_id = p_delivery_id
        AND spa.status = 'active'
   )
   ORDER BY sp.id
     FOR UPDATE;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'batch_id', sb.id,
      'line_no', sb.line_no,
      'fruit_id', sb.fruit_id,
      'fruit_name', f.name,
      'variety_id', sb.variety_id,
      'variety_name', fv.name,
      'unit', sb.unit,
      'kg_per_tray', sb.kg_per_tray,
      'boxes_received', sb.boxes_received,
      'boxes_remaining', sb.boxes_remaining,
      'boxes_sold', (sb.boxes_received - sb.boxes_remaining),
      'purchase_rate', sb.purchase_rate,
      'purchase_amount', sb.purchase_amount
    ) ORDER BY sb.line_no
  ), '[]'::jsonb)
  INTO v_previous_items
  FROM public.stock_batches sb
  JOIN public.fruits f ON f.id = sb.fruit_id
  JOIN public.fruit_varieties fv ON fv.id = sb.variety_id
  WHERE sb.delivery_id = p_delivery_id;

  FOR r IN
    SELECT e.ord, e.value
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(value, ord)
  LOOP
    IF jsonb_typeof(r.value) <> 'object' THEN
      RAISE EXCEPTION 'Invalid item format on line %.', r.ord;
    END IF;

    BEGIN
      v_item_batch_id := NULLIF(btrim(COALESCE(r.value ->> 'batch_id', '')), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid batch ID on line %.', r.ord;
    END;

    IF v_item_batch_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.stock_batches
         WHERE id = v_item_batch_id AND delivery_id = p_delivery_id
      ) THEN
        RAISE EXCEPTION 'Batch % on line % does not belong to delivery %.',
          v_item_batch_id, r.ord, v_delivery.delivery_no;
      END IF;

      IF v_item_batch_id = ANY(v_submitted_batch_ids) THEN
        RAISE EXCEPTION 'Duplicate batch % submitted on line %.', v_item_batch_id, r.ord;
      END IF;

      v_submitted_batch_ids := array_append(v_submitted_batch_ids, v_item_batch_id);
    END IF;
  END LOOP;

  FOR v_existing_batch IN
    SELECT sb.id, sb.line_no, sb.fruit_id, sb.variety_id, sb.boxes_received, sb.boxes_remaining,
           fv.name AS variety_name
      FROM public.stock_batches sb
      JOIN public.fruit_varieties fv ON fv.id = sb.variety_id
     WHERE sb.delivery_id = p_delivery_id
  LOOP
    IF NOT (v_existing_batch.id = ANY(v_submitted_batch_ids)) THEN
      IF EXISTS (
        SELECT 1 FROM public.bill_item_batch_allocations
         WHERE batch_id = v_existing_batch.id
      ) THEN
        RAISE EXCEPTION 'Cannot remove batch (line %, %) because historical sales allocations exist for it (even if the bill was later cancelled). Quantities may be corrected, but this batch cannot be deleted.',
          v_existing_batch.line_no, v_existing_batch.variety_name;
      END IF;

      DELETE FROM public.stock_batches WHERE id = v_existing_batch.id;
    END IF;
  END LOOP;

  UPDATE public.stock_batches
     SET line_no = 10000 + line_no
   WHERE delivery_id = p_delivery_id;

  FOR r IN
    SELECT e.ord, e.value
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(value, ord)
     ORDER BY e.ord
  LOOP
    BEGIN
      v_item_batch_id := NULLIF(btrim(COALESCE(r.value ->> 'batch_id', '')), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid batch ID on line %.', r.ord;
    END;

    BEGIN
      v_line_fruit_id := NULLIF(btrim(COALESCE(r.value ->> 'fruit_id', '')), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid fruit ID on line %.', r.ord;
    END;

    IF v_line_fruit_id IS NULL THEN
      RAISE EXCEPTION 'Fruit category is required on line %.', r.ord;
    END IF;

    BEGIN
      v_variety_id := NULLIF(btrim(COALESCE(r.value ->> 'variety_id', '')), '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid variety ID on line %.', r.ord;
    END;

    IF v_variety_id IS NULL THEN
      RAISE EXCEPTION 'Variety is required on line %.', r.ord;
    END IF;

    v_unit := LOWER(COALESCE(NULLIF(btrim(r.value ->> 'unit'), ''), 'box'));
    IF v_unit NOT IN ('box', 'tray') THEN
      RAISE EXCEPTION 'Unit on line % must be box or tray.', r.ord;
    END IF;
    v_kg_per_tray := CASE WHEN v_unit = 'tray' THEN 20 ELSE NULL END;

    IF NOT EXISTS (SELECT 1 FROM public.fruits WHERE id = v_line_fruit_id AND active = true) THEN
      IF NOT (v_item_batch_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.stock_batches WHERE id = v_item_batch_id AND fruit_id = v_line_fruit_id)) THEN
        RAISE EXCEPTION 'Fruit category on line % is inactive or invalid.', r.ord;
      END IF;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.fruit_varieties
       WHERE id = v_variety_id
         AND fruit_id = v_line_fruit_id
         AND active = true
    ) THEN
      IF NOT (v_item_batch_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.stock_batches WHERE id = v_item_batch_id AND variety_id = v_variety_id AND fruit_id = v_line_fruit_id)) THEN
        RAISE EXCEPTION 'Variety on line % is inactive or does not belong to selected fruit.', r.ord;
      END IF;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.supplier_fruits
       WHERE supplier_id = v_delivery.supplier_id
         AND fruit_id = v_line_fruit_id
    ) THEN
      RAISE EXCEPTION 'Supplier is not registered to supply % on line %.',
        (SELECT name FROM public.fruits WHERE id = v_line_fruit_id), r.ord;
    END IF;

    v_boxes_text := btrim(COALESCE(r.value ->> 'boxes', ''));
    IF v_boxes_text !~ '^[1-9][0-9]*$' THEN
      RAISE EXCEPTION '% on line % must be a whole number greater than zero.',
        CASE WHEN v_unit = 'tray' THEN 'Trays' ELSE 'Boxes' END, r.ord;
    END IF;
    BEGIN
      v_boxes := v_boxes_text::integer;
    EXCEPTION WHEN numeric_value_out_of_range THEN
      RAISE EXCEPTION '% on line % is too large.',
        CASE WHEN v_unit = 'tray' THEN 'Trays' ELSE 'Boxes' END, r.ord;
    END;

    BEGIN
      v_rate := ROUND((r.value ->> 'purchase_rate')::numeric, 2);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Invalid purchase rate on line %.', r.ord;
    END;

    IF v_rate IS NULL OR v_rate <= 0 THEN
      RAISE EXCEPTION 'Purchase rate on line % is required and must be greater than zero.', r.ord;
    END IF;

    IF v_item_batch_id IS NOT NULL THEN
      SELECT sb.fruit_id, sb.variety_id, sb.unit, sb.boxes_received, sb.boxes_remaining, fv.name AS variety_name
        INTO v_existing_batch
        FROM public.stock_batches sb
        JOIN public.fruit_varieties fv ON fv.id = sb.variety_id
       WHERE sb.id = v_item_batch_id;

      v_sold_boxes := v_existing_batch.boxes_received - v_existing_batch.boxes_remaining;

      SELECT EXISTS (
        SELECT 1 FROM public.bill_item_batch_allocations
         WHERE batch_id = v_item_batch_id
      ) INTO v_has_allocations;

      IF v_has_allocations THEN
        IF v_line_fruit_id <> v_existing_batch.fruit_id
           OR v_variety_id <> v_existing_batch.variety_id
           OR v_unit <> v_existing_batch.unit THEN
          RAISE EXCEPTION 'Cannot change fruit, variety, or unit for batch % (%) because historical bill allocations exist for it.',
            v_existing_batch.variety_name, v_item_batch_id;
        END IF;
      END IF;

      IF v_boxes < v_sold_boxes THEN
        RAISE EXCEPTION 'Cannot reduce % received (% %) below active sold % (% %) for % (batch %).',
          CASE WHEN v_unit = 'tray' THEN 'trays' ELSE 'boxes' END,
          v_boxes,
          CASE WHEN v_unit = 'tray' THEN 'trays' ELSE 'boxes' END,
          CASE WHEN v_unit = 'tray' THEN 'trays' ELSE 'boxes' END,
          v_sold_boxes,
          CASE WHEN v_unit = 'tray' THEN 'trays' ELSE 'boxes' END,
          v_existing_batch.variety_name,
          v_item_batch_id;
      END IF;

      UPDATE public.stock_batches
         SET line_no         = r.ord::integer,
             fruit_id        = v_line_fruit_id,
             variety_id      = v_variety_id,
             unit            = v_unit,
             kg_per_tray     = v_kg_per_tray,
             boxes_received  = v_boxes,
             boxes_remaining = (v_boxes - v_sold_boxes),
             purchase_rate   = v_rate
       WHERE id = v_item_batch_id;
    ELSE
      INSERT INTO public.stock_batches (
        delivery_id, line_no, fruit_id, variety_id,
        boxes_received, boxes_remaining, purchase_rate, unit, kg_per_tray
      )
      VALUES (
        p_delivery_id, r.ord::integer, v_line_fruit_id, v_variety_id,
        v_boxes, v_boxes, v_rate, v_unit, v_kg_per_tray
      );
    END IF;
  END LOOP;

  SELECT
    COALESCE(SUM(boxes_received) FILTER (WHERE unit = 'box'), 0)::integer,
    COALESCE(SUM(boxes_received) FILTER (WHERE unit = 'tray'), 0)::integer,
    COALESCE(SUM(purchase_amount), 0)::numeric(12,2),
    COUNT(DISTINCT fruit_id)::integer,
    (array_agg(DISTINCT fruit_id))[1]
  INTO
    v_new_total_boxes,
    v_new_total_trays,
    v_new_total_amount,
    v_distinct_fruits,
    v_first_fruit_id
  FROM public.stock_batches
  WHERE delivery_id = p_delivery_id;

  IF v_distinct_fruits = 1 THEN
    v_header_fruit_id := v_first_fruit_id;
  ELSE
    v_header_fruit_id := NULL;
  END IF;

  SELECT COALESCE(SUM(spa.amount), 0)::numeric(12,2)
    INTO v_active_paid
    FROM public.supplier_payment_allocations spa
    JOIN public.supplier_payments sp ON sp.id = spa.supplier_payment_id
   WHERE spa.delivery_id = p_delivery_id
     AND spa.status = 'active'
     AND sp.status = 'active';

  IF v_new_total_amount < v_active_paid THEN
    RAISE EXCEPTION 'Corrected delivery purchase total (₹%) cannot be less than the amount already paid against this delivery (₹%). Please reallocate the excess payment or cancel the payment in the Payments tab before editing.',
      v_new_total_amount, v_active_paid;
  END IF;

  UPDATE public.stock_deliveries
     SET total_boxes  = v_new_total_boxes,
         total_trays  = v_new_total_trays,
         total_amount = v_new_total_amount,
         fruit_id     = v_header_fruit_id,
         note         = NULLIF(btrim(p_note), '')
   WHERE id = p_delivery_id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'batch_id', sb.id,
      'line_no', sb.line_no,
      'fruit_id', sb.fruit_id,
      'fruit_name', f.name,
      'variety_id', sb.variety_id,
      'variety_name', fv.name,
      'unit', sb.unit,
      'kg_per_tray', sb.kg_per_tray,
      'boxes_received', sb.boxes_received,
      'boxes_remaining', sb.boxes_remaining,
      'boxes_sold', (sb.boxes_received - sb.boxes_remaining),
      'purchase_rate', sb.purchase_rate,
      'purchase_amount', sb.purchase_amount
    ) ORDER BY sb.line_no
  ), '[]'::jsonb)
  INTO v_new_items
  FROM public.stock_batches sb
  JOIN public.fruits f ON f.id = sb.fruit_id
  JOIN public.fruit_varieties fv ON fv.id = sb.variety_id
  WHERE sb.delivery_id = p_delivery_id;

  INSERT INTO public.stock_delivery_corrections (
    delivery_id,
    delivery_no,
    corrected_by,
    correction_reason,
    previous_items,
    new_items,
    previous_total_boxes,
    new_total_boxes,
    previous_total_trays,
    new_total_trays,
    previous_total_amount,
    new_total_amount
  )
  VALUES (
    p_delivery_id,
    v_delivery.delivery_no,
    v_corrected_by,
    v_reason,
    v_previous_items,
    v_new_items,
    v_delivery.total_boxes,
    v_new_total_boxes,
    v_delivery.total_trays,
    v_new_total_trays,
    v_delivery.total_amount,
    v_new_total_amount
  );

  RETURN jsonb_build_object(
    'delivery_id', p_delivery_id,
    'delivery_no', v_delivery.delivery_no,
    'total_boxes', v_new_total_boxes,
    'total_trays', v_new_total_trays,
    'total_amount', v_new_total_amount,
    'amount_paid', v_active_paid,
    'outstanding_amount', (v_new_total_amount - v_active_paid)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.edit_stock_delivery(uuid, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_stock_delivery(uuid, jsonb, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Update RPC: cancel_stock_delivery (exact 5-arg signature preserved)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_stock_delivery(
  p_delivery_id uuid,
  p_reason      text DEFAULT NULL::text,
  p_refund_mode text DEFAULT NULL::text,
  p_refund_date date DEFAULT NULL::date,
  p_refund_note text DEFAULT NULL::text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_delivery    record;
  v_sold_boxes  integer;
  v_sold_trays  integer;
  v_active_paid numeric(12,2);
  v_refund_id   uuid;
  v_reason      text := NULLIF(btrim(p_reason), '');
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  SELECT id, supplier_id, status
    INTO v_delivery
    FROM public.stock_deliveries
   WHERE id = p_delivery_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Stock delivery not found.';
  END IF;
  IF v_delivery.status = 'cancelled' THEN
    RAISE EXCEPTION 'This delivery is already cancelled.';
  END IF;

  PERFORM 1
    FROM public.stock_batches
   WHERE delivery_id = p_delivery_id
   ORDER BY id
     FOR UPDATE;

  SELECT
    COALESCE(SUM(boxes_received - boxes_remaining) FILTER (WHERE unit = 'box'), 0)::integer,
    COALESCE(SUM(boxes_received - boxes_remaining) FILTER (WHERE unit = 'tray'), 0)::integer
  INTO v_sold_boxes, v_sold_trays
  FROM public.stock_batches
  WHERE delivery_id = p_delivery_id;

  IF v_sold_boxes > 0 OR v_sold_trays > 0 THEN
    RAISE EXCEPTION 'Cannot cancel delivery: % box(es) and % tray(s) have already been sold on active bill(s). Cancel the affected bill(s) first.',
      v_sold_boxes, v_sold_trays;
  END IF;

  PERFORM 1
    FROM public.supplier_payments sp
   WHERE sp.id IN (
     SELECT DISTINCT spa.supplier_payment_id
       FROM public.supplier_payment_allocations spa
      WHERE spa.delivery_id = p_delivery_id
        AND spa.status = 'active'
   )
   ORDER BY sp.id
     FOR UPDATE;

  SELECT COALESCE(SUM(spa.amount), 0)::numeric(12,2)
    INTO v_active_paid
    FROM public.supplier_payment_allocations spa
    JOIN public.supplier_payments sp ON sp.id = spa.supplier_payment_id
   WHERE spa.delivery_id = p_delivery_id
     AND spa.status = 'active'
     AND sp.status = 'active';

  IF v_active_paid > 0 THEN
    IF p_refund_mode IS NULL OR p_refund_mode NOT IN ('cash', 'upi') THEN
      RAISE EXCEPTION 'This delivery has % paid to supplier. Provide refund mode (cash/upi) to record supplier refund, or cancel/reallocate a mistaken payment first.', v_active_paid;
    END IF;

    INSERT INTO public.supplier_refunds (
      delivery_id, supplier_id, amount, mode, refund_date, note
    )
    VALUES (
      p_delivery_id, v_delivery.supplier_id, v_active_paid, p_refund_mode,
      COALESCE(p_refund_date, public.shop_today()),
      COALESCE(NULLIF(btrim(p_refund_note), ''), v_reason)
    )
    RETURNING id INTO v_refund_id;

    UPDATE public.supplier_payment_allocations spa
       SET status          = 'refunded',
           refund_id       = v_refund_id,
           reversed_at     = now(),
           reversal_reason = COALESCE(v_reason, 'Delivery cancelled with supplier refund')
      FROM public.supplier_payments sp
     WHERE spa.supplier_payment_id = sp.id
       AND spa.delivery_id = p_delivery_id
       AND spa.status = 'active'
       AND sp.status = 'active';
  END IF;

  UPDATE public.stock_batches
     SET boxes_remaining = 0
   WHERE delivery_id = p_delivery_id;

  UPDATE public.stock_deliveries
     SET status        = 'cancelled',
         cancelled_at  = now(),
         cancel_reason = v_reason
   WHERE id = p_delivery_id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_stock_delivery(uuid, text, text, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_stock_delivery(uuid, text, text, date, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 8. Update RPC: create_bill (exact 8-arg signature preserved)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_bill(
  p_customer_id     uuid,
  p_bill_date       date,
  p_items           jsonb,
  p_paid_cash       numeric DEFAULT 0,
  p_paid_upi        numeric DEFAULT 0,
  p_note            text DEFAULT NULL::text,
  p_idempotency_key uuid DEFAULT NULL::uuid,
  p_discount        numeric DEFAULT 0
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_existing_id    uuid;
  v_date           date := COALESCE(p_bill_date, public.shop_today());
  v_paid_cash      numeric(12,2) := ROUND(COALESCE(p_paid_cash, 0), 2);
  v_paid_upi       numeric(12,2) := ROUND(COALESCE(p_paid_upi, 0), 2);
  v_discount       numeric(12,2) := ROUND(COALESCE(p_discount, 0), 2);
  v_cust_name      text := 'Cash Customer';
  v_cust_active    boolean;
  v_year           integer;
  v_num            integer;
  v_prefix         text;
  v_bill_no        text;
  v_bill_id        uuid;
  v_subtotal       numeric(12,2) := 0;
  v_final_total    numeric(12,2) := 0;
  v_line_total     numeric(12,2);
  v_bill_item_id   uuid;
  v_payment_id     uuid;
  v_fruit_id       uuid;
  v_variety_id     uuid;
  v_fruit_name     text;
  v_variety_name   text;
  v_unit           text;
  v_kg_per_tray    integer;
  v_line_boxes     integer;
  v_alloc_sum      integer;
  v_sell_rate      numeric(12,2);
  v_batch_id       uuid;
  v_alloc_boxes    integer;
  v_batch_rec      record;
  v_item_rec       record;
  v_alloc_rec      record;
  v_batch_ids      uuid[] := ARRAY[]::uuid[];
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('create_bill:' || p_idempotency_key::text, 0));
    SELECT id INTO v_existing_id
      FROM public.bills
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN v_existing_id;
    END IF;
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one item to the bill.';
  END IF;

  IF v_paid_cash < 0 OR v_paid_upi < 0 THEN
    RAISE EXCEPTION 'Paid cash and UPI amounts cannot be negative.';
  END IF;

  IF v_discount < 0 THEN
    RAISE EXCEPTION 'Discount amount cannot be negative.';
  END IF;

  FOR v_item_rec IN
    SELECT e.ord, e.value
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(value, ord)
     ORDER BY e.ord
  LOOP
    IF jsonb_typeof(v_item_rec.value) <> 'object' THEN
      RAISE EXCEPTION 'Invalid item format on line %.', v_item_rec.ord;
    END IF;
    IF v_item_rec.value -> 'allocations' IS NULL
       OR jsonb_typeof(v_item_rec.value -> 'allocations') <> 'array'
       OR jsonb_array_length(v_item_rec.value -> 'allocations') = 0 THEN
      RAISE EXCEPTION 'Select stock batch allocation(s) for line %.', v_item_rec.ord;
    END IF;

    FOR v_alloc_rec IN
      SELECT a.value
        FROM jsonb_array_elements(v_item_rec.value -> 'allocations') AS a(value)
    LOOP
      IF jsonb_typeof(v_alloc_rec.value) <> 'object' THEN
        RAISE EXCEPTION 'Invalid batch allocation format on line %.', v_item_rec.ord;
      END IF;
      BEGIN
        v_batch_id := (v_alloc_rec.value ->> 'batch_id')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Invalid batch ID in line %.', v_item_rec.ord;
      END;
      IF v_batch_id IS NULL THEN
        RAISE EXCEPTION 'Batch ID is required in line %.', v_item_rec.ord;
      END IF;
      v_batch_ids := array_append(v_batch_ids, v_batch_id);
    END LOOP;
  END LOOP;

  -- Lock all distinct referenced batches in deterministic UUID order
  PERFORM 1
    FROM public.stock_batches
   WHERE id = ANY(v_batch_ids)
   ORDER BY id
     FOR UPDATE;

  IF p_customer_id IS NOT NULL THEN
    SELECT name, active
      INTO v_cust_name, v_cust_active
      FROM public.customers
     WHERE id = p_customer_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected customer does not exist.';
    END IF;
    IF NOT v_cust_active THEN
      RAISE EXCEPTION 'Selected customer is inactive.';
    END IF;
  END IF;

  v_year := EXTRACT(YEAR FROM v_date)::integer;
  SELECT COALESCE(bill_prefix, 'KBN') INTO v_prefix
    FROM public.shop_profile WHERE id = true;
  v_prefix := COALESCE(v_prefix, 'KBN');

  INSERT INTO public.bill_counters (year, last_number)
  VALUES (v_year, 1)
  ON CONFLICT (year) DO UPDATE
    SET last_number = public.bill_counters.last_number + 1
  RETURNING last_number INTO v_num;

  v_bill_no := v_prefix || '-' || v_year || '-' || lpad(v_num::text, 6, '0');

  INSERT INTO public.bills (
    bill_no, customer_id, customer_name_snapshot, bill_date, note, idempotency_key
  )
  VALUES (
    v_bill_no, p_customer_id, v_cust_name, v_date, NULLIF(btrim(p_note), ''), p_idempotency_key
  )
  RETURNING id INTO v_bill_id;

  FOR v_item_rec IN
    SELECT e.ord, e.value
      FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(value, ord)
     ORDER BY e.ord
  LOOP
    BEGIN
      v_fruit_id   := (v_item_rec.value ->> 'fruit_id')::uuid;
      v_variety_id := (v_item_rec.value ->> 'variety_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid fruit or variety selected on line %.', v_item_rec.ord;
    END;

    v_unit := LOWER(COALESCE(NULLIF(btrim(v_item_rec.value ->> 'unit'), ''), 'box'));
    IF v_unit NOT IN ('box', 'tray') THEN
      RAISE EXCEPTION 'Unit on line % must be box or tray.', v_item_rec.ord;
    END IF;
    v_kg_per_tray := CASE WHEN v_unit = 'tray' THEN 20 ELSE NULL END;

    IF btrim(COALESCE(v_item_rec.value ->> 'boxes', '')) !~ '^[1-9][0-9]*$' THEN
      RAISE EXCEPTION '% on line % must be a whole number greater than zero.',
        CASE WHEN v_unit = 'tray' THEN 'Trays' ELSE 'Boxes' END, v_item_rec.ord;
    END IF;
    BEGIN
      v_line_boxes := btrim(v_item_rec.value ->> 'boxes')::integer;
    EXCEPTION WHEN numeric_value_out_of_range THEN
      RAISE EXCEPTION '% on line % is too large.',
        CASE WHEN v_unit = 'tray' THEN 'Trays' ELSE 'Boxes' END, v_item_rec.ord;
    END;

    BEGIN
      v_sell_rate := ROUND((v_item_rec.value ->> 'sell_rate')::numeric, 2);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Invalid selling rate on line %.', v_item_rec.ord;
    END;
    IF v_sell_rate IS NULL OR v_sell_rate <= 0 THEN
      RAISE EXCEPTION 'Selling rate on line % must be greater than zero.', v_item_rec.ord;
    END IF;

    SELECT f.name, fv.name
      INTO v_fruit_name, v_variety_name
      FROM public.fruit_varieties fv
      JOIN public.fruits f ON f.id = fv.fruit_id
     WHERE fv.id = v_variety_id
       AND fv.fruit_id = v_fruit_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Fruit/variety mismatch on line %.', v_item_rec.ord;
    END IF;

    INSERT INTO public.bill_items (
      bill_id, line_no, fruit_id, variety_id,
      fruit_name_snapshot, variety_name_snapshot, boxes, sell_rate, unit, kg_per_tray
    )
    VALUES (
      v_bill_id, v_item_rec.ord::integer, v_fruit_id, v_variety_id,
      v_fruit_name, v_variety_name, v_line_boxes, v_sell_rate, v_unit, v_kg_per_tray
    )
    RETURNING id, line_total INTO v_bill_item_id, v_line_total;

    v_alloc_sum := 0;
    FOR v_alloc_rec IN
      SELECT a.value
        FROM jsonb_array_elements(v_item_rec.value -> 'allocations') AS a(value)
    LOOP
      v_batch_id := (v_alloc_rec.value ->> 'batch_id')::uuid;
      IF btrim(COALESCE(v_alloc_rec.value ->> 'boxes', '')) !~ '^[1-9][0-9]*$' THEN
        RAISE EXCEPTION 'Allocated quantity on line % must be a whole number greater than zero.', v_item_rec.ord;
      END IF;
      BEGIN
        v_alloc_boxes := btrim(v_alloc_rec.value ->> 'boxes')::integer;
      EXCEPTION WHEN numeric_value_out_of_range THEN
        RAISE EXCEPTION 'Allocated quantity on line % is too large.', v_item_rec.ord;
      END;

      SELECT sb.id, sb.fruit_id, sb.variety_id, sb.unit, sb.boxes_remaining, sd.status AS delivery_status
        INTO v_batch_rec
        FROM public.stock_batches sb
        JOIN public.stock_deliveries sd ON sd.id = sb.delivery_id
       WHERE sb.id = v_batch_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Stock batch not found on line %.', v_item_rec.ord;
      END IF;
      IF v_batch_rec.delivery_status <> 'active' THEN
        RAISE EXCEPTION 'Cannot allocate stock from a cancelled delivery on line %.', v_item_rec.ord;
      END IF;
      IF v_batch_rec.fruit_id <> v_fruit_id OR v_batch_rec.variety_id <> v_variety_id THEN
        RAISE EXCEPTION 'Selected batch does not match % (%) on line %.', v_fruit_name, v_variety_name, v_item_rec.ord;
      END IF;
      IF v_batch_rec.unit <> v_unit THEN
        RAISE EXCEPTION 'Unit mismatch on line %: % stock cannot be sold as %.',
          v_item_rec.ord,
          CASE WHEN v_batch_rec.unit = 'tray' THEN 'Tray' ELSE 'Box' END,
          CASE WHEN v_unit = 'tray' THEN 'Trays' ELSE 'Boxes' END;
      END IF;
      IF v_alloc_boxes > v_batch_rec.boxes_remaining THEN
        RAISE EXCEPTION 'Not enough stock in selected batch for % (%): only % % remaining, requested %.',
          v_fruit_name,
          v_variety_name,
          v_batch_rec.boxes_remaining,
          CASE WHEN v_unit = 'tray' THEN 'tray(s)' ELSE 'box(es)' END,
          v_alloc_boxes;
      END IF;

      UPDATE public.stock_batches
         SET boxes_remaining = boxes_remaining - v_alloc_boxes
       WHERE id = v_batch_id;

      INSERT INTO public.bill_item_batch_allocations (
        bill_item_id, batch_id, fruit_id, variety_id, boxes, unit
      )
      VALUES (
        v_bill_item_id, v_batch_id, v_fruit_id, v_variety_id, v_alloc_boxes, v_unit
      );

      v_alloc_sum := v_alloc_sum + v_alloc_boxes;
    END LOOP;

    IF v_alloc_sum <> v_line_boxes THEN
      RAISE EXCEPTION 'Batch allocations (% %) must equal line quantity (% %) on line %.',
        v_alloc_sum,
        CASE WHEN v_unit = 'tray' THEN 'trays' ELSE 'boxes' END,
        v_line_boxes,
        CASE WHEN v_unit = 'tray' THEN 'trays' ELSE 'boxes' END,
        v_item_rec.ord;
    END IF;

    v_subtotal := v_subtotal + v_line_total;
  END LOOP;

  IF v_discount > v_subtotal THEN
    RAISE EXCEPTION 'Discount (₹%) cannot exceed subtotal (₹%).', v_discount, v_subtotal;
  END IF;

  v_final_total := v_subtotal - v_discount;

  IF (v_paid_cash + v_paid_upi) > v_final_total THEN
    RAISE EXCEPTION 'Paid amount (%) exceeds bill total (%). Record collections for older bills separately.',
      (v_paid_cash + v_paid_upi), v_final_total;
  END IF;

  IF p_customer_id IS NULL AND (v_paid_cash + v_paid_upi) <> v_final_total THEN
    RAISE EXCEPTION 'Cash Customer bills must be paid in full (%). Select a registered customer to allow credit.', v_final_total;
  END IF;

  UPDATE public.bills
     SET subtotal = v_subtotal,
         discount = v_discount
   WHERE id = v_bill_id;

  IF v_paid_cash > 0 THEN
    INSERT INTO public.customer_payments (
      customer_id, customer_name_snapshot, payment_origin, amount, mode, payment_date, note
    )
    VALUES (
      p_customer_id, v_cust_name, 'bill_sale', v_paid_cash, 'cash', v_date,
      'Immediate payment for ' || v_bill_no
    )
    RETURNING id INTO v_payment_id;

    INSERT INTO public.customer_payment_allocations (
      customer_payment_id, bill_id, amount
    )
    VALUES (
      v_payment_id, v_bill_id, v_paid_cash
    );
  END IF;

  IF v_paid_upi > 0 THEN
    INSERT INTO public.customer_payments (
      customer_id, customer_name_snapshot, payment_origin, amount, mode, payment_date, note
    )
    VALUES (
      p_customer_id, v_cust_name, 'bill_sale', v_paid_upi, 'upi', v_date,
      'Immediate payment for ' || v_bill_no
    )
    RETURNING id INTO v_payment_id;

    INSERT INTO public.customer_payment_allocations (
      customer_payment_id, bill_id, amount
    )
    VALUES (
      v_payment_id, v_bill_id, v_paid_upi
    );
  END IF;

  RETURN v_bill_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_bill(uuid, date, jsonb, numeric, numeric, text, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_bill(uuid, date, jsonb, numeric, numeric, text, uuid, numeric) TO authenticated;

-- ----------------------------------------------------------------------------
-- 9. Update RPC: process_bill_return (preserves ALL Migration 016 discount &
--    reversal logic + adds Tray 20 kg pricing and separated package totals)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_bill_return(
  p_bill_id         uuid,
  p_items           jsonb,
  p_refund_mode     text DEFAULT NULL::text,
  p_refund_date     date DEFAULT NULL::date,
  p_reason          text DEFAULT NULL::text,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_bill                         record;
  v_existing_return              record;
  v_existing_bill_status         text;
  v_return_id                    uuid;
  v_return_no                    text;
  v_year                         integer;
  v_num                          integer;
  v_date                         date := COALESCE(p_refund_date, public.shop_today());
  v_reason                       text := NULLIF(btrim(p_reason), '');
  v_total_returned_boxes         integer := 0;
  v_total_returned_trays         integer := 0;
  v_total_return_gross           numeric(12,2) := 0;
  v_return_discount              numeric(12,2) := 0;
  v_total_return_amount          numeric(12,2) := 0;
  v_item_elem                    jsonb;
  v_bill_item_id                 uuid;
  v_req_boxes                    integer;
  v_item                         record;
  v_already_returned             integer;
  v_returnable_boxes             integer;
  v_line_return_amount           numeric(12,2);
  v_remaining_to_restore         integer;
  v_alloc                        record;
  v_restore_for_alloc            integer;
  v_alloc_already_returned       integer;
  v_alloc_avail_to_return        integer;
  v_active_paid                  numeric(12,2) := 0;
  v_active_settle_disc           numeric(12,2) := 0;
  v_settle_disc_to_reverse       numeric(12,2) := 0;
  v_remaining_settle_disc        numeric(12,2) := 0;
  v_bill_val_before_return       numeric(12,2) := 0;
  v_prop_disc_reverse            numeric(12,2) := 0;
  v_min_disc_reverse             numeric(12,2) := 0;
  v_remaining_disc_to_reverse    numeric(12,2) := 0;
  v_cpda                         record;
  v_alloc_disc_reverse_amt       numeric(12,2);
  v_prev_returns_amount          numeric(12,2) := 0;
  v_new_net_subtotal             numeric(12,2) := 0;
  v_eligible_refund              numeric(12,2) := 0;
  v_actual_refund                numeric(12,2) := 0;
  v_refund_id                    uuid := NULL;
  v_total_original_boxes         integer := 0;
  v_total_original_trays         integer := 0;
  v_all_returned_boxes           integer := 0;
  v_all_returned_trays           integer := 0;
  v_is_full_return               boolean := false;
  v_cpa                          record;
  v_remaining_refund_to_allocate numeric(12,2);
  v_alloc_refund_amount          numeric(12,2);
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  -- Idempotency Replay Check
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('process_bill_return:' || p_idempotency_key, 0));
    SELECT id, return_no, total_boxes, total_trays, total_amount, refund_amount, refund_mode, bill_id
      INTO v_existing_return
      FROM public.bill_returns
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      SELECT status INTO v_existing_bill_status
        FROM public.bills
       WHERE id = v_existing_return.bill_id;

      RETURN jsonb_build_object(
        'success', true,
        'return_id', v_existing_return.id,
        'return_no', v_existing_return.return_no,
        'returned_boxes', v_existing_return.total_boxes,
        'returned_trays', v_existing_return.total_trays,
        'returned_tray_kg', (v_existing_return.total_trays * 20),
        'return_amount', v_existing_return.total_amount,
        'refund_amount', v_existing_return.refund_amount,
        'refund_mode', v_existing_return.refund_mode,
        'is_full_return', (v_existing_bill_status = 'cancelled'),
        'idempotent_replay', true
      );
    END IF;
  END IF;

  -- 1. Lock bill and retrieve subtotal, discount, final_total
  SELECT id, bill_no, customer_id, customer_name_snapshot, subtotal, discount, final_total, status
    INTO v_bill
    FROM public.bills
   WHERE id = p_bill_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bill not found.';
  END IF;

  IF v_bill.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot process returns on an already cancelled bill.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Select at least one item and quantity to return.';
  END IF;

  -- 2. Lock active customer payments & settlement discounts allocated to this bill
  PERFORM 1
     FROM public.customer_payments cp
     JOIN public.customer_payment_allocations cpa ON cpa.customer_payment_id = cp.id
    WHERE cpa.bill_id = p_bill_id
      AND cpa.status = 'active'
      AND cp.status = 'active'
    ORDER BY cp.id
      FOR UPDATE OF cp;

  PERFORM 1
     FROM public.customer_payment_discounts cpd
     JOIN public.customer_payment_discount_allocations cpda ON cpda.customer_payment_discount_id = cpd.id
    WHERE cpda.bill_id = p_bill_id
      AND cpda.status = 'active'
      AND cpd.status = 'active'
    ORDER BY cpd.id
      FOR UPDATE OF cpd;

  -- 3. Lock stock batches allocated to this bill's items in deterministic order
  PERFORM 1
     FROM public.stock_batches sb
    WHERE sb.id IN (
      SELECT DISTINCT biba.batch_id
        FROM public.bill_items bi
        JOIN public.bill_item_batch_allocations biba ON biba.bill_item_id = bi.id
       WHERE bi.bill_id = p_bill_id
    )
    ORDER BY sb.id
      FOR UPDATE;

  -- Validate return quantities and compute gross return amount
  FOR v_item_elem IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(v_item_elem) <> 'object' THEN
      RAISE EXCEPTION 'Invalid return item format.';
    END IF;

    BEGIN
      v_bill_item_id := (v_item_elem ->> 'bill_item_id')::uuid;
      v_req_boxes    := (v_item_elem ->> 'boxes')::integer;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Invalid item ID or return quantity in return payload.';
    END;

    IF v_req_boxes IS NULL OR v_req_boxes < 0 THEN
      RAISE EXCEPTION 'Returned quantity must be non-negative.';
    END IF;

    IF v_req_boxes = 0 THEN
      CONTINUE;
    END IF;

    SELECT bi.id, bi.fruit_id, bi.variety_id, bi.fruit_name_snapshot,
           bi.variety_name_snapshot, bi.boxes, bi.sell_rate, bi.unit, bi.kg_per_tray
      INTO v_item
      FROM public.bill_items bi
     WHERE bi.id = v_bill_item_id
       AND bi.bill_id = p_bill_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Bill line item % does not belong to this bill.', v_bill_item_id;
    END IF;

    SELECT COALESCE(SUM(bri.boxes), 0)::integer
      INTO v_already_returned
      FROM public.bill_return_items bri
     WHERE bri.bill_item_id = v_bill_item_id;

    v_returnable_boxes := v_item.boxes - v_already_returned;

    IF v_req_boxes > v_returnable_boxes THEN
      RAISE EXCEPTION 'Cannot return % % of %. Only % % are returnable (% sold, % already returned).',
        v_req_boxes,
        CASE WHEN v_item.unit = 'tray' THEN 'tray(s)' ELSE 'box(es)' END,
        v_item.fruit_name_snapshot,
        v_returnable_boxes,
        CASE WHEN v_item.unit = 'tray' THEN 'tray(s)' ELSE 'box(es)' END,
        v_item.boxes,
        v_already_returned;
    END IF;

    v_line_return_amount := CASE
      WHEN v_item.unit = 'tray' THEN ROUND(((v_req_boxes::numeric * v_item.kg_per_tray) * v_item.sell_rate), 2)
      ELSE ROUND((v_req_boxes::numeric * v_item.sell_rate), 2)
    END;

    IF v_item.unit = 'tray' THEN
      v_total_returned_trays := v_total_returned_trays + v_req_boxes;
    ELSE
      v_total_returned_boxes := v_total_returned_boxes + v_req_boxes;
    END IF;

    v_total_return_gross := v_total_return_gross + v_line_return_amount;
  END LOOP;

  IF (v_total_returned_boxes + v_total_returned_trays) <= 0 THEN
    RAISE EXCEPTION 'No boxes or trays selected for return.';
  END IF;

  SELECT
    COALESCE(SUM(boxes) FILTER (WHERE unit = 'box'), 0)::integer,
    COALESCE(SUM(boxes) FILTER (WHERE unit = 'tray'), 0)::integer
  INTO v_total_original_boxes, v_total_original_trays
  FROM public.bill_items
  WHERE bill_id = p_bill_id;

  SELECT
    COALESCE(SUM(bri.boxes) FILTER (WHERE bri.unit = 'box'), 0)::integer,
    COALESCE(SUM(bri.boxes) FILTER (WHERE bri.unit = 'tray'), 0)::integer
  INTO v_all_returned_boxes, v_all_returned_trays
  FROM public.bill_return_items bri
  JOIN public.bill_returns br ON br.id = bri.return_id
  WHERE br.bill_id = p_bill_id;

  v_is_full_return :=
    ((v_all_returned_boxes + v_total_returned_boxes) >= v_total_original_boxes)
    AND ((v_all_returned_trays + v_total_returned_trays) >= v_total_original_trays);

  SELECT COALESCE(SUM(br.total_amount), 0)::numeric(12,2)
    INTO v_prev_returns_amount
    FROM public.bill_returns br
   WHERE br.bill_id = p_bill_id;

  -- Calculate discount-aware net return amount (New Sale bill discount):
  IF v_is_full_return THEN
    v_total_return_amount := GREATEST(0, v_bill.final_total - v_prev_returns_amount);
    v_return_discount     := v_total_return_gross - v_total_return_amount;
  ELSIF v_bill.subtotal > 0 AND COALESCE(v_bill.discount, 0) > 0 THEN
    v_return_discount     := ROUND(v_total_return_gross * (v_bill.discount / v_bill.subtotal), 2);
    v_total_return_amount := GREATEST(0, v_total_return_gross - v_return_discount);

    IF (v_prev_returns_amount + v_total_return_amount) > v_bill.final_total THEN
      v_total_return_amount := GREATEST(0, v_bill.final_total - v_prev_returns_amount);
      v_return_discount     := v_total_return_gross - v_total_return_amount;
    END IF;
  ELSE
    v_return_discount     := 0;
    v_total_return_amount := v_total_return_gross;

    IF (v_prev_returns_amount + v_total_return_amount) > v_bill.final_total THEN
      v_total_return_amount := GREATEST(0, v_bill.final_total - v_prev_returns_amount);
    END IF;
  END IF;

  -- Active unrefunded cash/UPI payment currently allocated to this bill
  SELECT COALESCE(SUM(cpa.amount), 0)::numeric(12,2)
    INTO v_active_paid
    FROM public.customer_payment_allocations cpa
    JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
   WHERE cpa.bill_id = p_bill_id
     AND cpa.status = 'active'
     AND cp.status = 'active';

  -- Active Record Payment settlement discount currently allocated to this bill
  SELECT COALESCE(SUM(cpda.amount), 0)::numeric(12,2)
    INTO v_active_settle_disc
    FROM public.customer_payment_discount_allocations cpda
    JOIN public.customer_payment_discounts cpd ON cpd.id = cpda.customer_payment_discount_id
   WHERE cpda.bill_id = p_bill_id
     AND cpda.status = 'active'
     AND cpd.status = 'active';

  v_bill_val_before_return := GREATEST(0, v_bill.final_total - v_prev_returns_amount);
  v_new_net_subtotal       := GREATEST(0, v_bill.final_total - (v_prev_returns_amount + v_total_return_amount));

  -- Adjust settlement discount if return is full OR impinges on settled balance
  IF v_active_settle_disc > 0 THEN
    IF v_is_full_return OR v_new_net_subtotal <= 0 THEN
      v_settle_disc_to_reverse := v_active_settle_disc;
    ELSIF (v_active_paid + v_active_settle_disc) > v_new_net_subtotal THEN
      v_prop_disc_reverse      := ROUND(v_active_settle_disc * (v_total_return_amount / NULLIF(v_bill_val_before_return, 0)), 2);
      v_min_disc_reverse       := GREATEST(0, v_active_settle_disc - v_new_net_subtotal);
      v_settle_disc_to_reverse := LEAST(v_active_settle_disc, GREATEST(v_min_disc_reverse, COALESCE(v_prop_disc_reverse, 0)));
    ELSE
      v_settle_disc_to_reverse := 0;
    END IF;
  END IF;

  v_remaining_settle_disc := v_active_settle_disc - v_settle_disc_to_reverse;

  -- Cash refund cannot exceed active cash/UPI paid (discount is never refunded as cash)
  v_eligible_refund := GREATEST(0, v_active_paid - GREATEST(0, v_new_net_subtotal - v_remaining_settle_disc));

  v_year := EXTRACT(YEAR FROM v_date)::integer;
  INSERT INTO public.return_counters (year, last_number)
  VALUES (v_year, 1)
  ON CONFLICT (year) DO UPDATE
    SET last_number = public.return_counters.last_number + 1
  RETURNING last_number INTO v_num;

  v_return_no := 'RET-' || v_year || '-' || LPAD(v_num::text, 6, '0');

  IF v_eligible_refund > 0 THEN
    IF p_refund_mode IS NULL OR p_refund_mode NOT IN ('cash', 'upi') THEN
      RAISE EXCEPTION 'A refund of ₹% is due. Please select a valid refund payment mode (cash or upi).',
        v_eligible_refund;
    END IF;

    v_actual_refund := v_eligible_refund;

    INSERT INTO public.customer_refunds (
      bill_id, customer_id, customer_name_snapshot, amount, mode, refund_date, note
    )
    VALUES (
      p_bill_id,
      v_bill.customer_id,
      v_bill.customer_name_snapshot,
      v_actual_refund,
      p_refund_mode,
      v_date,
      COALESCE(v_reason, 'Refund for bill return ' || v_return_no)
    )
    RETURNING id INTO v_refund_id;

    v_remaining_refund_to_allocate := v_actual_refund;

    FOR v_cpa IN
      SELECT cpa.id, cpa.customer_payment_id, cpa.amount
        FROM public.customer_payment_allocations cpa
        JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
       WHERE cpa.bill_id = p_bill_id
         AND cpa.status = 'active'
         AND cp.status = 'active'
       ORDER BY cpa.created_at DESC, cpa.id DESC
    LOOP
      IF v_remaining_refund_to_allocate <= 0 THEN
        EXIT;
      END IF;

      IF v_cpa.amount <= v_remaining_refund_to_allocate THEN
        UPDATE public.customer_payment_allocations
           SET status          = 'refunded',
               refund_id       = v_refund_id,
               reversed_at     = now(),
               reversal_reason = COALESCE(v_reason, 'Refunded on return ' || v_return_no)
         WHERE id = v_cpa.id;

        v_remaining_refund_to_allocate := v_remaining_refund_to_allocate - v_cpa.amount;
      ELSE
        v_alloc_refund_amount := v_remaining_refund_to_allocate;

        UPDATE public.customer_payment_allocations
           SET amount = amount - v_alloc_refund_amount
         WHERE id = v_cpa.id;

        INSERT INTO public.customer_payment_allocations (
          customer_payment_id, bill_id, amount, status,
          refund_id, reversed_at, reversal_reason
        )
        SELECT customer_payment_id, bill_id, v_alloc_refund_amount, 'refunded',
               v_refund_id, now(), COALESCE(v_reason, 'Refunded on return ' || v_return_no)
          FROM public.customer_payment_allocations
         WHERE id = v_cpa.id;

        v_remaining_refund_to_allocate := 0;
      END IF;
    END LOOP;
  ELSE
    v_actual_refund := 0;
  END IF;

  INSERT INTO public.bill_returns (
    bill_id, return_no, customer_id, customer_name_snapshot,
    return_date, total_boxes, total_trays, total_amount, refund_amount,
    refund_mode, refund_id, reason, idempotency_key
  )
  VALUES (
    p_bill_id, v_return_no, v_bill.customer_id, v_bill.customer_name_snapshot,
    v_date, v_total_returned_boxes, v_total_returned_trays, v_total_return_amount, v_actual_refund,
    CASE WHEN v_actual_refund > 0 THEN p_refund_mode ELSE NULL END,
    v_refund_id, v_reason, p_idempotency_key
  )
  RETURNING id INTO v_return_id;

  -- Reverse/split active settlement discount allocations on this bill (if any)
  IF v_settle_disc_to_reverse > 0 THEN
    v_remaining_disc_to_reverse := v_settle_disc_to_reverse;

    FOR v_cpda IN
      SELECT cpda.id, cpda.customer_payment_discount_id, cpda.amount
        FROM public.customer_payment_discount_allocations cpda
        JOIN public.customer_payment_discounts cpd ON cpd.id = cpda.customer_payment_discount_id
       WHERE cpda.bill_id = p_bill_id
         AND cpda.status = 'active'
         AND cpd.status = 'active'
       ORDER BY cpda.created_at DESC, cpda.id DESC
    LOOP
      IF v_remaining_disc_to_reverse <= 0 THEN
        EXIT;
      END IF;

      IF v_cpda.amount <= v_remaining_disc_to_reverse THEN
        UPDATE public.customer_payment_discount_allocations
           SET status          = 'reversed',
               return_id       = v_return_id,
               reversed_at     = now(),
               reversal_reason = COALESCE(v_reason, 'Settlement discount reversed on return ' || v_return_no)
         WHERE id = v_cpda.id;

        v_remaining_disc_to_reverse := v_remaining_disc_to_reverse - v_cpda.amount;
      ELSE
        v_alloc_disc_reverse_amt := v_remaining_disc_to_reverse;

        UPDATE public.customer_payment_discount_allocations
           SET amount = amount - v_alloc_disc_reverse_amt
         WHERE id = v_cpda.id;

        INSERT INTO public.customer_payment_discount_allocations (
          customer_payment_discount_id, bill_id, amount, status,
          return_id, reversed_at, reversal_reason
        )
        SELECT customer_payment_discount_id, bill_id, v_alloc_disc_reverse_amt, 'reversed',
               v_return_id, now(), COALESCE(v_reason, 'Settlement discount reversed on return ' || v_return_no)
          FROM public.customer_payment_discount_allocations
         WHERE id = v_cpda.id;

        v_remaining_disc_to_reverse := 0;
      END IF;
    END LOOP;
  END IF;

  -- Restore stock to original batch allocations
  FOR v_item_elem IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_bill_item_id := (v_item_elem ->> 'bill_item_id')::uuid;
    v_req_boxes    := (v_item_elem ->> 'boxes')::integer;

    IF v_req_boxes <= 0 THEN
      CONTINUE;
    END IF;

    SELECT bi.id, bi.fruit_id, bi.variety_id, bi.fruit_name_snapshot,
           bi.variety_name_snapshot, bi.boxes, bi.sell_rate, bi.unit, bi.kg_per_tray
      INTO v_item
      FROM public.bill_items bi
     WHERE bi.id = v_bill_item_id;

    v_remaining_to_restore := v_req_boxes;

    FOR v_alloc IN
      SELECT biba.batch_id, biba.boxes AS original_alloc_boxes
        FROM public.bill_item_batch_allocations biba
       WHERE biba.bill_item_id = v_bill_item_id
       ORDER BY biba.boxes DESC
    LOOP
      IF v_remaining_to_restore <= 0 THEN
        EXIT;
      END IF;

      SELECT COALESCE(SUM(bri.boxes), 0)::integer
        INTO v_alloc_already_returned
        FROM public.bill_return_items bri
       WHERE bri.bill_item_id = v_bill_item_id
         AND bri.batch_id = v_alloc.batch_id;

      v_alloc_avail_to_return := v_alloc.original_alloc_boxes - v_alloc_already_returned;
      IF v_alloc_avail_to_return <= 0 THEN
        CONTINUE;
      END IF;

      v_restore_for_alloc := LEAST(v_remaining_to_restore, v_alloc_avail_to_return);

      UPDATE public.stock_batches
         SET boxes_remaining = boxes_remaining + v_restore_for_alloc
       WHERE id = v_alloc.batch_id;

      INSERT INTO public.bill_return_items (
        return_id, bill_item_id, batch_id, fruit_id, variety_id,
        fruit_name_snapshot, variety_name_snapshot, boxes, sell_rate, line_total,
        unit, kg_per_tray
      )
      VALUES (
        v_return_id, v_bill_item_id, v_alloc.batch_id, v_item.fruit_id, v_item.variety_id,
        v_item.fruit_name_snapshot, v_item.variety_name_snapshot,
        v_restore_for_alloc, v_item.sell_rate,
        CASE
          WHEN v_item.unit = 'tray' THEN ROUND(((v_restore_for_alloc::numeric * v_item.kg_per_tray) * v_item.sell_rate), 2)
          ELSE ROUND((v_restore_for_alloc::numeric * v_item.sell_rate), 2)
        END,
        v_item.unit,
        v_item.kg_per_tray
      );

      v_remaining_to_restore := v_remaining_to_restore - v_restore_for_alloc;
    END LOOP;

    IF v_remaining_to_restore > 0 THEN
      RAISE EXCEPTION 'Could not allocate restored quantity to original batches for item %.', v_item.fruit_name_snapshot;
    END IF;
  END LOOP;

  IF v_is_full_return THEN
    UPDATE public.bills
       SET status        = 'cancelled',
           cancelled_at  = now(),
           cancel_reason = COALESCE(v_reason, 'All items returned (' || v_return_no || ')')
     WHERE id = p_bill_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'return_id', v_return_id,
    'return_no', v_return_no,
    'returned_boxes', v_total_returned_boxes,
    'returned_trays', v_total_returned_trays,
    'returned_tray_kg', (v_total_returned_trays * 20),
    'return_amount', v_total_return_amount,
    'refund_amount', v_actual_refund,
    'refund_mode', CASE WHEN v_actual_refund > 0 THEN p_refund_mode ELSE NULL END,
    'is_full_return', v_is_full_return
  );
END;
$$;

REVOKE ALL ON FUNCTION public.process_bill_return(uuid, jsonb, text, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_bill_return(uuid, jsonb, text, date, text, text) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
