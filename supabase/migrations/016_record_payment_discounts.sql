-- ============================================================================
-- Migration: 016_record_payment_discounts.sql
-- Description: Support settlement discounts in Record Customer Payment.
--   1. Adds public.customer_payment_discounts and
--      public.customer_payment_discount_allocations (SELECT-only RLS).
--   2. Updates public.bill_balances and public.customer_balances (appending
--      new columns at the end to preserve existing view column ordering).
--      Leaves public.dashboard_overview unchanged (discounts never count as cash/UPI).
--   3. Atomically replaces public.add_customer_payment with discount support
--      and dual idempotency protection (no overload ambiguity).
--   4. Updates public.cancel_customer_payment, adds
--      public.cancel_customer_payment_discount, and updates public.cancel_bill
--      and public.process_bill_return to reverse settlement discounts without
--      ever refunding a discount as cash.
-- DO NOT APPLY WITHOUT EXPLICIT APPROVAL.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Settlement discount tables & allocation validation
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.customer_payment_discounts (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id            uuid NOT NULL REFERENCES public.customers(id),
  customer_name_snapshot text NOT NULL CHECK (btrim(customer_name_snapshot) <> ''),
  customer_payment_id    uuid NULL REFERENCES public.customer_payments(id),
  amount                 numeric(12,2) NOT NULL CHECK (amount > 0),
  discount_date          date NOT NULL DEFAULT public.shop_today(),
  note                   text NULL,
  status                 text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancelled_at           timestamptz NULL,
  cancel_reason          text NULL,
  idempotency_key        uuid NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cpd_cancel_consistency_check CHECK (
    (status = 'active' AND cancelled_at IS NULL)
    OR (status = 'cancelled' AND cancelled_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS cpd_idempotency_uidx
  ON public.customer_payment_discounts (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS cpd_customer_status_idx
  ON public.customer_payment_discounts (customer_id, status);

CREATE INDEX IF NOT EXISTS cpd_payment_idx
  ON public.customer_payment_discounts (customer_payment_id)
  WHERE customer_payment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS cpd_date_status_idx
  ON public.customer_payment_discounts (discount_date, status);

CREATE TABLE IF NOT EXISTS public.customer_payment_discount_allocations (
  id                           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_payment_discount_id uuid NOT NULL REFERENCES public.customer_payment_discounts(id) ON DELETE CASCADE,
  bill_id                      uuid NULL REFERENCES public.bills(id),
  opening_balance_id           uuid NULL REFERENCES public.customer_opening_balances(id),
  amount                       numeric(12,2) NOT NULL CHECK (amount > 0),
  status                       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'reversed')),
  return_id                    uuid NULL REFERENCES public.bill_returns(id),
  reversed_at                  timestamptz NULL,
  reversal_reason              text NULL,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cpda_single_target_xor_check CHECK (
    (bill_id IS NOT NULL)::integer + (opening_balance_id IS NOT NULL)::integer = 1
  ),
  CONSTRAINT cpda_status_consistency_check CHECK (
    (status = 'active' AND reversed_at IS NULL AND return_id IS NULL)
    OR (status = 'cancelled' AND reversed_at IS NOT NULL AND return_id IS NULL)
    OR (status = 'reversed' AND reversed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS cpda_active_discount_bill_uidx
  ON public.customer_payment_discount_allocations (customer_payment_discount_id, bill_id)
  WHERE bill_id IS NOT NULL AND status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS cpda_active_discount_ob_uidx
  ON public.customer_payment_discount_allocations (customer_payment_discount_id, opening_balance_id)
  WHERE opening_balance_id IS NOT NULL AND status = 'active';

CREATE INDEX IF NOT EXISTS cpda_bill_status_idx
  ON public.customer_payment_discount_allocations (bill_id, status)
  WHERE bill_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS cpda_ob_status_idx
  ON public.customer_payment_discount_allocations (opening_balance_id, status)
  WHERE opening_balance_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS cpda_discount_status_idx
  ON public.customer_payment_discount_allocations (customer_payment_discount_id, status);

CREATE OR REPLACE FUNCTION public.validate_customer_payment_discount_allocation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_disc_customer   uuid;
  v_target_customer uuid;
BEGIN
  SELECT customer_id INTO v_disc_customer
    FROM public.customer_payment_discounts
   WHERE id = NEW.customer_payment_discount_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer payment discount not found.';
  END IF;

  IF NEW.bill_id IS NOT NULL THEN
    SELECT customer_id INTO v_target_customer
      FROM public.bills
     WHERE id = NEW.bill_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target bill not found.';
    END IF;
    IF v_disc_customer IS DISTINCT FROM v_target_customer THEN
      RAISE EXCEPTION 'Discount customer does not match target bill customer.';
    END IF;
  ELSE
    SELECT customer_id INTO v_target_customer
      FROM public.customer_opening_balances
     WHERE id = NEW.opening_balance_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target customer opening balance not found.';
    END IF;
    IF v_disc_customer IS DISTINCT FROM v_target_customer THEN
      RAISE EXCEPTION 'Discount customer does not match opening balance customer.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_customer_payment_discount_allocation() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_validate_cpda ON public.customer_payment_discount_allocations;
CREATE TRIGGER trg_validate_cpda
  BEFORE INSERT OR UPDATE ON public.customer_payment_discount_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_customer_payment_discount_allocation();

ALTER TABLE public.customer_payment_discounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_payment_discount_allocations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cpd_select ON public.customer_payment_discounts;
CREATE POLICY cpd_select ON public.customer_payment_discounts
  FOR SELECT TO authenticated USING (public.is_authorized_user());

DROP POLICY IF EXISTS cpda_select ON public.customer_payment_discount_allocations;
CREATE POLICY cpda_select ON public.customer_payment_discount_allocations
  FOR SELECT TO authenticated USING (public.is_authorized_user());

REVOKE ALL ON TABLE
  public.customer_payment_discounts,
  public.customer_payment_discount_allocations
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.customer_payment_discounts,
  public.customer_payment_discount_allocations
TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Update public.bill_balances and public.customer_balances views
--    Preserve exact column order 1..19 on bill_balances and 1..13 on
--    customer_balances; append settlement discount columns at the end.
--    dashboard_overview remains untouched (discounts never count as cash/UPI).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.bill_balances
WITH (security_invoker = true) AS
WITH bill_paid AS (
  SELECT
    cpa.bill_id,
    COALESCE(SUM(cpa.amount), 0)::numeric(12,2) AS amount_paid
  FROM public.customer_payment_allocations cpa
  JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
  WHERE cpa.bill_id IS NOT NULL
    AND cpa.status = 'active'
    AND cp.status = 'active'
  GROUP BY cpa.bill_id
),
bill_returned AS (
  SELECT
    br.bill_id,
    COALESCE(SUM(br.total_amount), 0)::numeric(12,2) AS total_returned,
    COALESCE(SUM(br.total_boxes), 0)::integer        AS total_returned_boxes
  FROM public.bill_returns br
  GROUP BY br.bill_id
),
bill_discounted AS (
  SELECT
    cpda.bill_id,
    COALESCE(SUM(cpda.amount), 0)::numeric(12,2) AS discount_amount
  FROM public.customer_payment_discount_allocations cpda
  JOIN public.customer_payment_discounts cpd ON cpd.id = cpda.customer_payment_discount_id
  WHERE cpda.bill_id IS NOT NULL
    AND cpda.status = 'active'
    AND cpd.status = 'active'
  GROUP BY cpda.bill_id
)
SELECT
  b.id                                                               AS bill_id,
  b.bill_no,
  b.customer_id,
  (b.customer_id IS NULL)                                            AS is_cash_customer,
  b.customer_name_snapshot,
  b.bill_date,
  b.subtotal,
  COALESCE(bp.amount_paid, 0)::numeric(12,2)                         AS amount_paid,
  CASE
    WHEN b.status = 'active' THEN
      GREATEST(
        0::numeric,
        (b.final_total - COALESCE(br.total_returned, 0))
        - COALESCE(bp.amount_paid, 0)
        - COALESCE(bd.discount_amount, 0)
      )::numeric(12,2)
    ELSE 0::numeric(12,2)
  END                                                                AS outstanding_amount,
  CASE
    WHEN b.status = 'cancelled' THEN 'cancelled'
    WHEN (COALESCE(bp.amount_paid, 0) + COALESCE(bd.discount_amount, 0))
         >= (b.final_total - COALESCE(br.total_returned, 0)) THEN 'paid'
    WHEN (COALESCE(bp.amount_paid, 0) + COALESCE(bd.discount_amount, 0)) = 0 THEN 'unpaid'
    ELSE 'partial'
  END                                                                AS payment_status,
  b.status,
  b.cancelled_at,
  b.cancel_reason,
  b.note,
  b.created_at,
  COALESCE(br.total_returned, 0)::numeric(12,2)                      AS total_returned,
  (b.final_total - COALESCE(br.total_returned, 0))::numeric(12,2)  AS net_subtotal,
  b.discount,
  b.final_total,
  COALESCE(bd.discount_amount, 0)::numeric(12,2)                     AS settlement_discount
FROM public.bills b
LEFT JOIN bill_paid bp       ON bp.bill_id = b.id
LEFT JOIN bill_returned br   ON br.bill_id = b.id
LEFT JOIN bill_discounted bd ON bd.bill_id = b.id;

CREATE OR REPLACE VIEW public.customer_balances
WITH (security_invoker = true) AS
WITH ob_paid AS (
  SELECT
    cpa.opening_balance_id,
    COALESCE(SUM(cpa.amount), 0)::numeric(12,2) AS amount_paid
  FROM public.customer_payment_allocations cpa
  JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
  WHERE cpa.opening_balance_id IS NOT NULL
    AND cpa.status = 'active'
    AND cp.status = 'active'
  GROUP BY cpa.opening_balance_id
),
ob_discounted AS (
  SELECT
    cpda.opening_balance_id,
    COALESCE(SUM(cpda.amount), 0)::numeric(12,2) AS discount_amount
  FROM public.customer_payment_discount_allocations cpda
  JOIN public.customer_payment_discounts cpd ON cpd.id = cpda.customer_payment_discount_id
  WHERE cpda.opening_balance_id IS NOT NULL
    AND cpda.status = 'active'
    AND cpd.status = 'active'
  GROUP BY cpda.opening_balance_id
),
ob_agg AS (
  SELECT
    cob.customer_id,
    cob.id                                                 AS opening_balance_id,
    cob.amount                                             AS opening_balance,
    COALESCE(op.amount_paid, 0)::numeric(12,2)             AS opening_balance_paid,
    COALESCE(od.discount_amount, 0)::numeric(12,2)         AS opening_balance_discount
  FROM public.customer_opening_balances cob
  LEFT JOIN ob_paid op       ON op.opening_balance_id = cob.id
  LEFT JOIN ob_discounted od ON od.opening_balance_id = cob.id
  WHERE cob.status = 'active'
),
bill_agg AS (
  SELECT
    bb.customer_id,
    COUNT(*)::integer                                      AS active_bills_count,
    COALESCE(SUM(bb.net_subtotal), 0)::numeric(12,2)       AS bills_total,
    COALESCE(SUM(bb.amount_paid), 0)::numeric(12,2)        AS bills_paid,
    COALESCE(SUM(bb.outstanding_amount), 0)::numeric(12,2) AS bills_outstanding,
    COALESCE(SUM(bb.settlement_discount), 0)::numeric(12,2) AS bills_discount
  FROM public.bill_balances bb
  WHERE bb.customer_id IS NOT NULL
    AND bb.status = 'active'
  GROUP BY bb.customer_id
)
SELECT
  c.id                                                                            AS customer_id,
  c.name,
  c.phone,
  c.active,
  ob.opening_balance_id,
  COALESCE(ob.opening_balance, 0)::numeric(12,2)                                  AS opening_balance,
  COALESCE(ob.opening_balance_paid, 0)::numeric(12,2)                             AS opening_balance_paid,
  GREATEST(
    0::numeric,
    COALESCE(ob.opening_balance, 0)
    - COALESCE(ob.opening_balance_paid, 0)
    - COALESCE(ob.opening_balance_discount, 0)
  )::numeric(12,2)                                                                AS opening_balance_outstanding,
  COALESCE(ba.active_bills_count, 0)                                              AS active_bills_count,
  COALESCE(ba.bills_total, 0)::numeric(12,2)                                      AS bills_total,
  COALESCE(ba.bills_paid, 0)::numeric(12,2)                                       AS bills_paid,
  COALESCE(ba.bills_outstanding, 0)::numeric(12,2)                                AS bills_outstanding,
  (
    GREATEST(
      0::numeric,
      COALESCE(ob.opening_balance, 0)
      - COALESCE(ob.opening_balance_paid, 0)
      - COALESCE(ob.opening_balance_discount, 0)
    )
    + COALESCE(ba.bills_outstanding, 0)
  )::numeric(12,2)                                                                AS outstanding_balance,
  COALESCE(ob.opening_balance_discount, 0)::numeric(12,2)                         AS opening_balance_discount,
  COALESCE(ba.bills_discount, 0)::numeric(12,2)                                   AS bills_discount
FROM public.customers c
LEFT JOIN ob_agg ob   ON ob.customer_id = c.id
LEFT JOIN bill_agg ba ON ba.customer_id = c.id;

GRANT SELECT ON TABLE
  public.bill_balances,
  public.customer_balances
TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Drop old 7-parameter add_customer_payment and create canonical 9-parameter
--    signature supporting optional settlement discount + separate allocations.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.add_customer_payment(
  uuid,
  numeric,
  text,
  date,
  jsonb,
  text,
  uuid
);

CREATE OR REPLACE FUNCTION public.add_customer_payment(
  p_customer_id          uuid,
  p_amount               numeric,
  p_mode                 text,
  p_payment_date         date,
  p_allocations          jsonb,
  p_note                 text DEFAULT NULL,
  p_idempotency_key      uuid DEFAULT NULL,
  p_discount             numeric DEFAULT 0,
  p_discount_allocations jsonb DEFAULT '[]'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_existing_id        uuid;
  v_date               date := COALESCE(p_payment_date, public.shop_today());
  v_amount             numeric(12,2) := ROUND(COALESCE(p_amount, 0), 2);
  v_discount           numeric(12,2) := ROUND(COALESCE(p_discount, 0), 2);
  v_cust_name          text;
  v_payment_id         uuid := NULL;
  v_discount_id        uuid := NULL;
  v_alloc_sum          numeric(12,2) := 0;
  v_disc_alloc_sum     numeric(12,2) := 0;
  v_bill_ids           uuid[] := ARRAY[]::uuid[];
  v_ob_ids             uuid[] := ARRAY[]::uuid[];
  v_disc_bill_ids      uuid[] := ARRAY[]::uuid[];
  v_disc_ob_ids        uuid[] := ARRAY[]::uuid[];
  v_bill_id            uuid;
  v_ob_id              uuid;
  v_alloc_amt          numeric(12,2);
  v_ord_bill_ids       uuid[] := ARRAY[]::uuid[];
  v_ord_bill_dues      numeric(12,2)[] := ARRAY[]::numeric(12,2)[];
  v_ord_bill_pay       numeric(12,2)[] := ARRAY[]::numeric(12,2)[];
  v_ord_bill_disc      numeric(12,2)[] := ARRAY[]::numeric(12,2)[];
  v_bill_count         integer := 0;
  v_active_ob_id       uuid := NULL;
  v_active_ob_due      numeric(12,2) := 0;
  v_ob_pay             numeric(12,2) := 0;
  v_ob_disc            numeric(12,2) := 0;
  v_total_due          numeric(12,2) := 0;
  v_target_due         numeric(12,2) := 0;
  v_rem_pay            numeric(12,2) := 0;
  v_rem_disc           numeric(12,2) := 0;
  v_slice              numeric(12,2) := 0;
  v_exp_pay_count      integer := 0;
  v_exp_disc_count     integer := 0;
  v_match_amt          numeric(12,2);
  v_i                  integer;
  r                    record;
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('add_customer_payment:' || p_idempotency_key::text, 0));

    SELECT id INTO v_existing_id
      FROM public.customer_payments
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN v_existing_id;
    END IF;

    SELECT id INTO v_existing_id
      FROM public.customer_payment_discounts
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN v_existing_id;
    END IF;
  END IF;

  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'Select a registered customer for payment collection.';
  END IF;
  IF v_amount < 0 THEN
    RAISE EXCEPTION 'Payment amount cannot be negative.';
  END IF;
  IF v_discount < 0 THEN
    RAISE EXCEPTION 'Discount amount cannot be negative.';
  END IF;
  IF (v_amount + v_discount) <= 0 THEN
    RAISE EXCEPTION 'Enter a payment amount or discount greater than zero.';
  END IF;

  IF v_amount > 0 THEN
    IF p_mode IS NULL OR p_mode NOT IN ('cash', 'upi') THEN
      RAISE EXCEPTION 'Choose Cash or UPI.';
    END IF;
    IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0 THEN
      RAISE EXCEPTION 'Allocate this payment to at least one bill or opening balance.';
    END IF;
  ELSIF p_allocations IS NOT NULL AND jsonb_typeof(p_allocations) = 'array' AND jsonb_array_length(p_allocations) > 0 THEN
    RAISE EXCEPTION 'Payment allocations provided without a positive payment amount.';
  END IF;

  IF v_discount > 0 THEN
    IF p_discount_allocations IS NULL OR jsonb_typeof(p_discount_allocations) <> 'array' OR jsonb_array_length(p_discount_allocations) = 0 THEN
      RAISE EXCEPTION 'Allocate the discount to at least one bill or opening balance.';
    END IF;
  ELSIF p_discount_allocations IS NOT NULL AND jsonb_typeof(p_discount_allocations) = 'array' AND jsonb_array_length(p_discount_allocations) > 0 THEN
    RAISE EXCEPTION 'Discount allocations provided without a positive discount amount.';
  END IF;

  SELECT name INTO v_cust_name
    FROM public.customers
   WHERE id = p_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer not found.';
  END IF;

  -- Validate payment allocations payload shape, positivity, and uniqueness
  IF v_amount > 0 THEN
    FOR r IN
      SELECT e.ord, e.value
        FROM jsonb_array_elements(p_allocations) WITH ORDINALITY AS e(value, ord)
       ORDER BY e.ord
    LOOP
      IF jsonb_typeof(r.value) <> 'object' THEN
        RAISE EXCEPTION 'Invalid allocation format on line %.', r.ord;
      END IF;

      BEGIN
        v_bill_id := NULLIF(btrim(COALESCE(r.value ->> 'bill_id', '')), '')::uuid;
        v_ob_id   := NULLIF(btrim(COALESCE(r.value ->> 'opening_balance_id', '')), '')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Invalid bill or opening balance ID on allocation line %.', r.ord;
      END;

      BEGIN
        v_alloc_amt := ROUND((r.value ->> 'amount')::numeric, 2);
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        RAISE EXCEPTION 'Invalid allocation amount on line %.', r.ord;
      END;

      IF ((v_bill_id IS NOT NULL)::integer + (v_ob_id IS NOT NULL)::integer) <> 1 THEN
        RAISE EXCEPTION 'Allocation line % must specify either bill_id or opening_balance_id (not both).', r.ord;
      END IF;
      IF v_alloc_amt IS NULL OR v_alloc_amt <= 0 THEN
        RAISE EXCEPTION 'Allocation amount on line % must be greater than zero.', r.ord;
      END IF;

      IF v_bill_id IS NOT NULL THEN
        IF v_bill_id = ANY(v_bill_ids) THEN
          RAISE EXCEPTION 'Duplicate bill in payment allocations.';
        END IF;
        v_bill_ids := array_append(v_bill_ids, v_bill_id);
      ELSE
        IF v_ob_id = ANY(v_ob_ids) THEN
          RAISE EXCEPTION 'Duplicate opening balance in payment allocations.';
        END IF;
        v_ob_ids := array_append(v_ob_ids, v_ob_id);
      END IF;

      v_alloc_sum := v_alloc_sum + v_alloc_amt;
    END LOOP;

    IF v_alloc_sum <> v_amount THEN
      RAISE EXCEPTION 'Allocated total (%) must exactly match payment amount (%).', v_alloc_sum, v_amount;
    END IF;
  END IF;

  -- Validate discount allocations payload shape, positivity, and uniqueness
  IF v_discount > 0 THEN
    FOR r IN
      SELECT e.ord, e.value
        FROM jsonb_array_elements(p_discount_allocations) WITH ORDINALITY AS e(value, ord)
       ORDER BY e.ord
    LOOP
      IF jsonb_typeof(r.value) <> 'object' THEN
        RAISE EXCEPTION 'Invalid discount allocation format on line %.', r.ord;
      END IF;

      BEGIN
        v_bill_id := NULLIF(btrim(COALESCE(r.value ->> 'bill_id', '')), '')::uuid;
        v_ob_id   := NULLIF(btrim(COALESCE(r.value ->> 'opening_balance_id', '')), '')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Invalid bill or opening balance ID on discount line %.', r.ord;
      END;

      BEGIN
        v_alloc_amt := ROUND((r.value ->> 'amount')::numeric, 2);
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        RAISE EXCEPTION 'Invalid discount allocation amount on line %.', r.ord;
      END;

      IF ((v_bill_id IS NOT NULL)::integer + (v_ob_id IS NOT NULL)::integer) <> 1 THEN
        RAISE EXCEPTION 'Discount line % must specify either bill_id or opening_balance_id (not both).', r.ord;
      END IF;
      IF v_alloc_amt IS NULL OR v_alloc_amt <= 0 THEN
        RAISE EXCEPTION 'Discount allocation amount on line % must be greater than zero.', r.ord;
      END IF;

      IF v_bill_id IS NOT NULL THEN
        IF v_bill_id = ANY(v_disc_bill_ids) THEN
          RAISE EXCEPTION 'Duplicate bill in discount allocations.';
        END IF;
        v_disc_bill_ids := array_append(v_disc_bill_ids, v_bill_id);
      ELSE
        IF v_ob_id = ANY(v_disc_ob_ids) THEN
          RAISE EXCEPTION 'Duplicate opening balance in discount allocations.';
        END IF;
        v_disc_ob_ids := array_append(v_disc_ob_ids, v_ob_id);
      END IF;

      v_disc_alloc_sum := v_disc_alloc_sum + v_alloc_amt;
    END LOOP;

    IF v_disc_alloc_sum <> v_discount THEN
      RAISE EXCEPTION 'Allocated discount (%) must exactly match total discount (%).', v_disc_alloc_sum, v_discount;
    END IF;
  END IF;

  -- Lock all active targets for this customer in deterministic global lock order
  PERFORM 1
    FROM public.customer_opening_balances cob
   WHERE cob.customer_id = p_customer_id
     AND cob.status = 'active'
   ORDER BY cob.id
     FOR UPDATE;

  PERFORM 1
    FROM public.bills b
   WHERE b.customer_id = p_customer_id
     AND b.status = 'active'
   ORDER BY b.id
     FOR UPDATE;

  -- Compute eligible bill balances in required oldest-to-newest order
  FOR r IN
    SELECT
      b.id,
      b.final_total,
      COALESCE((
        SELECT SUM(br.total_amount)
          FROM public.bill_returns br
         WHERE br.bill_id = b.id
      ), 0)::numeric(12,2) AS total_returned,
      COALESCE((
        SELECT SUM(cpa.amount)
          FROM public.customer_payment_allocations cpa
          JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
         WHERE cpa.bill_id = b.id
           AND cpa.status = 'active'
           AND cp.status = 'active'
      ), 0)::numeric(12,2) AS active_paid,
      COALESCE((
        SELECT SUM(cpda.amount)
          FROM public.customer_payment_discount_allocations cpda
          JOIN public.customer_payment_discounts cpd ON cpd.id = cpda.customer_payment_discount_id
         WHERE cpda.bill_id = b.id
           AND cpda.status = 'active'
           AND cpd.status = 'active'
      ), 0)::numeric(12,2) AS active_disc
    FROM public.bills b
   WHERE b.customer_id = p_customer_id
     AND b.status = 'active'
   ORDER BY b.bill_date ASC, b.created_at ASC, b.id ASC
  LOOP
    v_target_due := GREATEST(0, (r.final_total - r.total_returned) - r.active_paid - r.active_disc);
    IF v_target_due > 0 THEN
      v_ord_bill_ids  := array_append(v_ord_bill_ids, r.id);
      v_ord_bill_dues := array_append(v_ord_bill_dues, v_target_due);
      v_total_due     := v_total_due + v_target_due;
    END IF;
  END LOOP;

  -- Compute eligible active opening balance (settled only after all eligible bills)
  SELECT
    cob.id,
    GREATEST(
      0,
      cob.amount
      - COALESCE((
          SELECT SUM(cpa.amount)
            FROM public.customer_payment_allocations cpa
            JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
           WHERE cpa.opening_balance_id = cob.id
             AND cpa.status = 'active'
             AND cp.status = 'active'
        ), 0)::numeric(12,2)
      - COALESCE((
          SELECT SUM(cpda.amount)
            FROM public.customer_payment_discount_allocations cpda
            JOIN public.customer_payment_discounts cpd ON cpd.id = cpda.customer_payment_discount_id
           WHERE cpda.opening_balance_id = cob.id
             AND cpda.status = 'active'
             AND cpd.status = 'active'
        ), 0)::numeric(12,2)
    )::numeric(12,2) AS ob_due
    INTO v_active_ob_id, v_active_ob_due
    FROM public.customer_opening_balances cob
   WHERE cob.customer_id = p_customer_id
     AND cob.status = 'active'
   ORDER BY cob.created_at ASC, cob.id ASC
   LIMIT 1;

  IF FOUND AND v_active_ob_due > 0 THEN
    v_total_due := v_total_due + v_active_ob_due;
  ELSE
    v_active_ob_id  := NULL;
    v_active_ob_due := 0;
  END IF;

  IF (v_amount + v_discount) > v_total_due THEN
    RAISE EXCEPTION 'Combined payment (%) and discount (%) exceeds total eligible outstanding balance (%).',
      v_amount, v_discount, v_total_due;
  END IF;

  -- Sequential 4-step allocation:
  -- 1. Discount -> Bills (oldest to newest)
  -- 2. Payment -> Remaining Bills (oldest to newest)
  -- 3. Leftover Discount -> Opening Balance (only if all bills settled)
  -- 4. Leftover Payment -> Opening Balance (only if all bills settled)
  v_rem_pay    := v_amount;
  v_rem_disc   := v_discount;
  v_bill_count := COALESCE(array_length(v_ord_bill_ids, 1), 0);

  IF v_bill_count > 0 THEN
    v_ord_bill_pay  := array_fill(0::numeric(12,2), ARRAY[v_bill_count]);
    v_ord_bill_disc := array_fill(0::numeric(12,2), ARRAY[v_bill_count]);

    FOR v_i IN 1..v_bill_count LOOP
      IF v_rem_disc <= 0 THEN
        EXIT;
      END IF;
      v_slice := LEAST(v_rem_disc, v_ord_bill_dues[v_i]);
      IF v_slice > 0 THEN
        v_ord_bill_disc[v_i] := v_slice;
        v_rem_disc           := v_rem_disc - v_slice;
        v_exp_disc_count     := v_exp_disc_count + 1;
      END IF;
    END LOOP;

    FOR v_i IN 1..v_bill_count LOOP
      IF v_rem_pay <= 0 THEN
        EXIT;
      END IF;
      v_slice := LEAST(v_rem_pay, v_ord_bill_dues[v_i] - v_ord_bill_disc[v_i]);
      IF v_slice > 0 THEN
        v_ord_bill_pay[v_i] := v_slice;
        v_rem_pay           := v_rem_pay - v_slice;
        v_exp_pay_count     := v_exp_pay_count + 1;
      END IF;
    END LOOP;
  END IF;

  IF v_rem_disc > 0 AND v_active_ob_id IS NOT NULL THEN
    v_ob_disc  := LEAST(v_rem_disc, v_active_ob_due);
    v_rem_disc := v_rem_disc - v_ob_disc;
    IF v_ob_disc > 0 THEN
      v_exp_disc_count := v_exp_disc_count + 1;
    END IF;
  END IF;

  IF v_rem_pay > 0 AND v_active_ob_id IS NOT NULL THEN
    v_ob_pay  := LEAST(v_rem_pay, v_active_ob_due - v_ob_disc);
    v_rem_pay := v_rem_pay - v_ob_pay;
    IF v_ob_pay > 0 THEN
      v_exp_pay_count := v_exp_pay_count + 1;
    END IF;
  END IF;

  -- Enforce that client-supplied allocations match server-computed sequential allocation
  IF v_amount > 0 THEN
    IF jsonb_array_length(p_allocations) <> v_exp_pay_count THEN
      RAISE EXCEPTION 'Payment allocations do not match oldest-to-newest sequential settlement order.';
    END IF;

    IF v_bill_count > 0 THEN
      FOR v_i IN 1..v_bill_count LOOP
        IF v_ord_bill_pay[v_i] > 0 THEN
          SELECT ROUND((e.value ->> 'amount')::numeric, 2)
            INTO v_match_amt
            FROM jsonb_array_elements(p_allocations) AS e(value)
           WHERE NULLIF(btrim(COALESCE(e.value ->> 'bill_id', '')), '')::uuid = v_ord_bill_ids[v_i];
          IF NOT FOUND OR v_match_amt IS DISTINCT FROM v_ord_bill_pay[v_i] THEN
            RAISE EXCEPTION 'Payment allocations must settle remaining bill balances oldest-to-newest before opening balance.';
          END IF;
        END IF;
      END LOOP;
    END IF;

    IF v_ob_pay > 0 THEN
      SELECT ROUND((e.value ->> 'amount')::numeric, 2)
        INTO v_match_amt
        FROM jsonb_array_elements(p_allocations) AS e(value)
       WHERE NULLIF(btrim(COALESCE(e.value ->> 'opening_balance_id', '')), '')::uuid = v_active_ob_id;
      IF NOT FOUND OR v_match_amt IS DISTINCT FROM v_ob_pay THEN
        RAISE EXCEPTION 'Payment allocation to opening balance must occur only after all eligible bills are settled.';
      END IF;
    END IF;
  END IF;

  IF v_discount > 0 THEN
    IF jsonb_array_length(p_discount_allocations) <> v_exp_disc_count THEN
      RAISE EXCEPTION 'Discount allocations do not match oldest-to-newest sequential settlement order.';
    END IF;

    IF v_bill_count > 0 THEN
      FOR v_i IN 1..v_bill_count LOOP
        IF v_ord_bill_disc[v_i] > 0 THEN
          SELECT ROUND((e.value ->> 'amount')::numeric, 2)
            INTO v_match_amt
            FROM jsonb_array_elements(p_discount_allocations) AS e(value)
           WHERE NULLIF(btrim(COALESCE(e.value ->> 'bill_id', '')), '')::uuid = v_ord_bill_ids[v_i];
          IF NOT FOUND OR v_match_amt IS DISTINCT FROM v_ord_bill_disc[v_i] THEN
            RAISE EXCEPTION 'Discount allocations must settle bills oldest-to-newest before opening balance.';
          END IF;
        END IF;
      END LOOP;
    END IF;

    IF v_ob_disc > 0 THEN
      SELECT ROUND((e.value ->> 'amount')::numeric, 2)
        INTO v_match_amt
        FROM jsonb_array_elements(p_discount_allocations) AS e(value)
       WHERE NULLIF(btrim(COALESCE(e.value ->> 'opening_balance_id', '')), '')::uuid = v_active_ob_id;
      IF NOT FOUND OR v_match_amt IS DISTINCT FROM v_ob_disc THEN
        RAISE EXCEPTION 'Discount allocation to opening balance must occur only after all eligible bills are settled.';
      END IF;
    END IF;
  END IF;

  -- Insert actual cash/UPI payment (if > 0)
  IF v_amount > 0 THEN
    INSERT INTO public.customer_payments (
      customer_id, customer_name_snapshot, payment_origin,
      amount, mode, payment_date, note, idempotency_key
    )
    VALUES (
      p_customer_id, v_cust_name, 'collection',
      v_amount, p_mode, v_date, NULLIF(btrim(p_note), ''), p_idempotency_key
    )
    RETURNING id INTO v_payment_id;

    IF v_bill_count > 0 THEN
      FOR v_i IN 1..v_bill_count LOOP
        IF v_ord_bill_pay[v_i] > 0 THEN
          INSERT INTO public.customer_payment_allocations (customer_payment_id, bill_id, amount)
          VALUES (v_payment_id, v_ord_bill_ids[v_i], v_ord_bill_pay[v_i]);
        END IF;
      END LOOP;
    END IF;

    IF v_ob_pay > 0 AND v_active_ob_id IS NOT NULL THEN
      INSERT INTO public.customer_payment_allocations (customer_payment_id, opening_balance_id, amount)
      VALUES (v_payment_id, v_active_ob_id, v_ob_pay);
    END IF;
  END IF;

  -- Insert settlement discount separately (if > 0)
  IF v_discount > 0 THEN
    INSERT INTO public.customer_payment_discounts (
      customer_id, customer_name_snapshot, customer_payment_id,
      amount, discount_date, note, idempotency_key
    )
    VALUES (
      p_customer_id, v_cust_name, v_payment_id,
      v_discount, v_date, NULLIF(btrim(p_note), ''), p_idempotency_key
    )
    RETURNING id INTO v_discount_id;

    IF v_bill_count > 0 THEN
      FOR v_i IN 1..v_bill_count LOOP
        IF v_ord_bill_disc[v_i] > 0 THEN
          INSERT INTO public.customer_payment_discount_allocations (customer_payment_discount_id, bill_id, amount)
          VALUES (v_discount_id, v_ord_bill_ids[v_i], v_ord_bill_disc[v_i]);
        END IF;
      END LOOP;
    END IF;

    IF v_ob_disc > 0 AND v_active_ob_id IS NOT NULL THEN
      INSERT INTO public.customer_payment_discount_allocations (customer_payment_discount_id, opening_balance_id, amount)
      VALUES (v_discount_id, v_active_ob_id, v_ob_disc);
    END IF;
  END IF;

  RETURN COALESCE(v_payment_id, v_discount_id);
END;
$$;

REVOKE ALL ON FUNCTION public.add_customer_payment(uuid, numeric, text, date, jsonb, text, uuid, numeric, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_customer_payment(uuid, numeric, text, date, jsonb, text, uuid, numeric, jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Update cancel_customer_payment and add cancel_customer_payment_discount
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_customer_payment(
  p_payment_id uuid,
  p_reason     text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_pay    record;
  v_disc   record;
  v_reason text := NULLIF(btrim(p_reason), '');
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  SELECT id, customer_id, status
    INTO v_pay
    FROM public.customer_payments
   WHERE id = p_payment_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer payment not found.';
  END IF;
  IF v_pay.status = 'cancelled' THEN
    RAISE EXCEPTION 'This payment is already cancelled.';
  END IF;

  -- Cash Customer bills cannot carry unpaid credit
  IF v_pay.customer_id IS NULL THEN
    RAISE EXCEPTION 'Cash Customer receipts cannot be cancelled independently while the bill is active. Cancel the Cash Customer bill instead.';
  END IF;

  -- Cannot cancel a payment after part/all of it was already refunded
  IF EXISTS (
    SELECT 1
      FROM public.customer_payment_allocations
     WHERE customer_payment_id = p_payment_id
       AND status = 'refunded'
  ) THEN
    RAISE EXCEPTION 'Cannot cancel this payment because a refund has already been issued against one of its allocated bills.';
  END IF;

  -- Lock any linked active settlement discount
  SELECT id
    INTO v_disc
    FROM public.customer_payment_discounts
   WHERE customer_payment_id = p_payment_id
     AND status = 'active'
     FOR UPDATE;

  IF FOUND THEN
    IF EXISTS (
      SELECT 1
        FROM public.customer_payment_discount_allocations
       WHERE customer_payment_discount_id = v_disc.id
         AND status = 'reversed'
    ) THEN
      RAISE EXCEPTION 'Cannot cancel this payment because a bill return has already adjusted its linked settlement discount.';
    END IF;

    UPDATE public.customer_payment_discount_allocations
       SET status          = 'cancelled',
           reversed_at     = now(),
           reversal_reason = COALESCE(v_reason, 'Linked customer payment cancelled')
     WHERE customer_payment_discount_id = v_disc.id
       AND status = 'active';

    UPDATE public.customer_payment_discounts
       SET status        = 'cancelled',
           cancelled_at  = now(),
           cancel_reason = COALESCE(v_reason, 'Linked customer payment cancelled')
     WHERE id = v_disc.id;
  END IF;

  UPDATE public.customer_payment_allocations
     SET status          = 'cancelled',
         reversed_at     = now(),
         reversal_reason = COALESCE(v_reason, 'Customer payment cancelled')
   WHERE customer_payment_id = p_payment_id
     AND status = 'active';

  UPDATE public.customer_payments
     SET status        = 'cancelled',
         cancelled_at  = now(),
         cancel_reason = v_reason
   WHERE id = p_payment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_customer_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_customer_payment(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_customer_payment_discount(
  p_discount_id uuid,
  p_reason      text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_disc   record;
  v_reason text := NULLIF(btrim(p_reason), '');
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  SELECT id, customer_payment_id, status
    INTO v_disc
    FROM public.customer_payment_discounts
   WHERE id = p_discount_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer payment discount not found.';
  END IF;
  IF v_disc.status = 'cancelled' THEN
    RAISE EXCEPTION 'This discount is already cancelled.';
  END IF;

  IF v_disc.customer_payment_id IS NOT NULL THEN
    RAISE EXCEPTION 'This discount is linked to a recorded payment. Cancel the payment instead so both entries reverse together.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.customer_payment_discount_allocations
     WHERE customer_payment_discount_id = p_discount_id
       AND status = 'reversed'
  ) THEN
    RAISE EXCEPTION 'Cannot cancel this discount because a bill return has already adjusted part of it.';
  END IF;

  UPDATE public.customer_payment_discount_allocations
     SET status          = 'cancelled',
         reversed_at     = now(),
         reversal_reason = COALESCE(v_reason, 'Settlement discount cancelled')
   WHERE customer_payment_discount_id = p_discount_id
     AND status = 'active';

  UPDATE public.customer_payment_discounts
     SET status        = 'cancelled',
         cancelled_at  = now(),
         cancel_reason = v_reason
   WHERE id = p_discount_id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_customer_payment_discount(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_customer_payment_discount(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_customer_opening_balance(
  p_opening_balance_id uuid,
  p_reason             text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_status text;
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  SELECT status INTO v_status
    FROM public.customer_opening_balances
   WHERE id = p_opening_balance_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer opening balance not found.';
  END IF;
  IF v_status = 'cancelled' THEN
    RAISE EXCEPTION 'This opening balance is already cancelled.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.customer_payment_allocations cpa
      JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
     WHERE cpa.opening_balance_id = p_opening_balance_id
       AND cpa.status = 'active'
       AND cp.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Cannot cancel opening balance while active customer payments are allocated to it. Cancel those payment(s) first.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.customer_payment_discount_allocations cpda
      JOIN public.customer_payment_discounts cpd ON cpd.id = cpda.customer_payment_discount_id
     WHERE cpda.opening_balance_id = p_opening_balance_id
       AND cpda.status = 'active'
       AND cpd.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Cannot cancel opening balance while active settlement discounts are allocated to it. Cancel those discount(s) first.';
  END IF;

  UPDATE public.customer_opening_balances
     SET status        = 'cancelled',
         cancelled_at  = now(),
         cancel_reason = NULLIF(btrim(p_reason), '')
   WHERE id = p_opening_balance_id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_customer_opening_balance(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_customer_opening_balance(uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Update cancel_bill and process_bill_return to reverse active settlement
--    discounts allocated to the bill without ever refunding a discount as cash.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_bill(
  p_bill_id     uuid,
  p_reason      text DEFAULT NULL,
  p_refund_mode text DEFAULT NULL,
  p_refund_date date DEFAULT NULL,
  p_refund_note text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_bill        record;
  v_active_paid numeric(12,2);
  v_refund_id   uuid;
  v_reason      text := NULLIF(btrim(p_reason), '');
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  SELECT id, bill_no, customer_id, customer_name_snapshot, status
    INTO v_bill
    FROM public.bills
   WHERE id = p_bill_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bill not found.';
  END IF;
  IF v_bill.status = 'cancelled' THEN
    RAISE EXCEPTION 'This bill is already cancelled.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.bill_returns WHERE bill_id = p_bill_id) THEN
    RAISE EXCEPTION 'Cannot cancel bill % because returns have already been recorded on it. Use Return / Refund to process any further item returns.', v_bill.bill_no;
  END IF;

  -- Harmonized Lock Order: 1. Bill (above), 2. Customer Payments & Discounts, 3. Stock Batches
  PERFORM 1
    FROM public.customer_payments cp
   WHERE cp.id IN (
     SELECT DISTINCT cpa.customer_payment_id
       FROM public.customer_payment_allocations cpa
      WHERE cpa.bill_id = p_bill_id
        AND cpa.status = 'active'
   )
   ORDER BY cp.id
     FOR UPDATE;

  PERFORM 1
    FROM public.customer_payment_discounts cpd
   WHERE cpd.id IN (
     SELECT DISTINCT cpda.customer_payment_discount_id
       FROM public.customer_payment_discount_allocations cpda
      WHERE cpda.bill_id = p_bill_id
        AND cpda.status = 'active'
   )
   ORDER BY cpd.id
     FOR UPDATE;

  PERFORM 1
    FROM public.stock_batches sb
   WHERE sb.id IN (
     SELECT DISTINCT biba.batch_id
       FROM public.bill_item_batch_allocations biba
       JOIN public.bill_items bi ON bi.id = biba.bill_item_id
      WHERE bi.bill_id = p_bill_id
   )
   ORDER BY sb.id
     FOR UPDATE;

  -- Check active customer receipts allocated to this bill (cash/UPI only; never discount)
  SELECT COALESCE(SUM(cpa.amount), 0)::numeric(12,2)
    INTO v_active_paid
    FROM public.customer_payment_allocations cpa
    JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
   WHERE cpa.bill_id = p_bill_id
     AND cpa.status = 'active'
     AND cp.status = 'active';

  IF v_active_paid > 0 THEN
    IF p_refund_mode IS NULL OR p_refund_mode NOT IN ('cash', 'upi') THEN
      RAISE EXCEPTION 'This bill has % received. Provide refund mode (cash/upi) to record the refund, or cancel a mistaken payment first if no money was actually received.', v_active_paid;
    END IF;

    INSERT INTO public.customer_refunds (
      bill_id, customer_id, customer_name_snapshot, amount, mode, refund_date, note
    )
    VALUES (
      p_bill_id, v_bill.customer_id, v_bill.customer_name_snapshot,
      v_active_paid, p_refund_mode,
      COALESCE(p_refund_date, public.shop_today()),
      COALESCE(NULLIF(btrim(p_refund_note), ''), v_reason)
    )
    RETURNING id INTO v_refund_id;

    UPDATE public.customer_payment_allocations cpa
       SET status          = 'refunded',
           refund_id       = v_refund_id,
           reversed_at     = now(),
           reversal_reason = COALESCE(v_reason, 'Bill cancelled with customer refund')
      FROM public.customer_payments cp
     WHERE cpa.customer_payment_id = cp.id
       AND cpa.bill_id = p_bill_id
       AND cpa.status = 'active'
       AND cp.status = 'active';
  END IF;

  -- Reverse any active settlement discount allocations on this cancelled bill
  UPDATE public.customer_payment_discount_allocations cpda
     SET status          = 'cancelled',
         reversed_at     = now(),
         reversal_reason = COALESCE(v_reason, 'Bill cancelled')
    FROM public.customer_payment_discounts cpd
   WHERE cpda.customer_payment_discount_id = cpd.id
     AND cpda.bill_id = p_bill_id
     AND cpda.status = 'active'
     AND cpd.status = 'active';

  -- Restore exact boxes to batches
  UPDATE public.stock_batches sb
     SET boxes_remaining = sb.boxes_remaining + x.total_boxes
    FROM (
      SELECT biba.batch_id, SUM(biba.boxes)::integer AS total_boxes
        FROM public.bill_item_batch_allocations biba
        JOIN public.bill_items bi ON bi.id = biba.bill_item_id
       WHERE bi.bill_id = p_bill_id
       GROUP BY biba.batch_id
    ) x
   WHERE sb.id = x.batch_id;

  UPDATE public.bills
     SET status        = 'cancelled',
         cancelled_at  = now(),
         cancel_reason = v_reason
   WHERE id = p_bill_id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_bill(uuid, text, text, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_bill(uuid, text, text, date, text) TO authenticated;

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
  v_all_returned_boxes           integer := 0;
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
    SELECT id, return_no, total_boxes, total_amount, refund_amount, refund_mode, bill_id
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
      RAISE EXCEPTION 'Invalid item ID or boxes quantity in return payload.';
    END;

    IF v_req_boxes IS NULL OR v_req_boxes < 0 THEN
      RAISE EXCEPTION 'Returned boxes must be non-negative.';
    END IF;

    IF v_req_boxes = 0 THEN
      CONTINUE;
    END IF;

    SELECT bi.id, bi.fruit_id, bi.variety_id, bi.fruit_name_snapshot,
           bi.variety_name_snapshot, bi.boxes, bi.sell_rate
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
      RAISE EXCEPTION 'Cannot return % boxes of %. Only % boxes are returnable (% sold, % already returned).',
        v_req_boxes, v_item.fruit_name_snapshot, v_returnable_boxes, v_item.boxes, v_already_returned;
    END IF;

    v_line_return_amount   := ROUND(v_req_boxes * v_item.sell_rate, 2);
    v_total_returned_boxes := v_total_returned_boxes + v_req_boxes;
    v_total_return_gross   := v_total_return_gross + v_line_return_amount;
  END LOOP;

  IF v_total_returned_boxes <= 0 THEN
    RAISE EXCEPTION 'No boxes selected for return.';
  END IF;

  SELECT COALESCE(SUM(boxes), 0)::integer INTO v_total_original_boxes
    FROM public.bill_items
   WHERE bill_id = p_bill_id;

  SELECT COALESCE(SUM(bri.boxes), 0)::integer INTO v_all_returned_boxes
    FROM public.bill_return_items bri
    JOIN public.bill_returns br ON br.id = bri.return_id
   WHERE br.bill_id = p_bill_id;

  SELECT COALESCE(SUM(br.total_amount), 0)::numeric(12,2)
    INTO v_prev_returns_amount
    FROM public.bill_returns br
   WHERE br.bill_id = p_bill_id;

  -- Calculate discount-aware net return amount (New Sale bill discount):
  IF (v_all_returned_boxes + v_total_returned_boxes) >= v_total_original_boxes THEN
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
    IF (v_all_returned_boxes + v_total_returned_boxes) >= v_total_original_boxes OR v_new_net_subtotal <= 0 THEN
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

  -- Generate return sequence number: RET-YYYY-XXXXXX via return_counters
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
    return_date, total_boxes, total_amount, refund_amount,
    refund_mode, refund_id, reason, idempotency_key
  )
  VALUES (
    p_bill_id, v_return_no, v_bill.customer_id, v_bill.customer_name_snapshot,
    v_date, v_total_returned_boxes, v_total_return_amount, v_actual_refund,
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
           bi.variety_name_snapshot, bi.boxes, bi.sell_rate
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
        fruit_name_snapshot, variety_name_snapshot, boxes, sell_rate, line_total
      )
      VALUES (
        v_return_id, v_bill_item_id, v_alloc.batch_id, v_item.fruit_id, v_item.variety_id,
        v_item.fruit_name_snapshot, v_item.variety_name_snapshot,
        v_restore_for_alloc, v_item.sell_rate,
        ROUND(v_restore_for_alloc * v_item.sell_rate, 2)
      );

      v_remaining_to_restore := v_remaining_to_restore - v_restore_for_alloc;
    END LOOP;

    IF v_remaining_to_restore > 0 THEN
      RAISE EXCEPTION 'Could not allocate restored boxes to original batches for item %.', v_item.fruit_name_snapshot;
    END IF;
  END LOOP;

  IF (v_all_returned_boxes + v_total_returned_boxes) >= v_total_original_boxes THEN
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
    'return_amount', v_total_return_amount,
    'refund_amount', v_actual_refund,
    'refund_mode', CASE WHEN v_actual_refund > 0 THEN p_refund_mode ELSE NULL END,
    'is_full_return', ((v_all_returned_boxes + v_total_returned_boxes) >= v_total_original_boxes)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.process_bill_return(uuid, jsonb, text, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_bill_return(uuid, jsonb, text, date, text, text) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
