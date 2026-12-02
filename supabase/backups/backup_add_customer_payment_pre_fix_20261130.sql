-- BACKUP TAKEN BEFORE APPLYING 014_fix_add_customer_payment_ambiguity.sql
-- DATE: 2026-11-30
-- CONTAINS EXACT FUNCTION DEFINITIONS OF BOTH OVERLOADS PRESENT IN SUPABASE

-- 1. OID 18527 (Canonical signature, queries subtotal):
CREATE OR REPLACE FUNCTION public.add_customer_payment(p_customer_id uuid, p_amount numeric, p_mode text, p_payment_date date, p_allocations jsonb, p_note text DEFAULT NULL::text, p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_existing_id    uuid;

  v_date           date := COALESCE(p_payment_date, public.shop_today());

  v_amount         numeric(12,2) := ROUND(COALESCE(p_amount, 0), 2);

  v_cust_name      text;

  v_payment_id     uuid;

  v_alloc_sum      numeric(12,2) := 0;

  v_bill_ids       uuid[] := ARRAY[]::uuid[];

  v_ob_ids         uuid[] := ARRAY[]::uuid[];

  v_bill_id        uuid;

  v_ob_id          uuid;

  v_alloc_amt      numeric(12,2);

  v_target_tot     numeric(12,2);

  v_target_returns numeric(12,2);

  v_net_target_tot numeric(12,2);

  v_target_paid    numeric(12,2);

  v_target_stat    text;

  v_target_cust    uuid;

  r                record;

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

  END IF;



  IF p_customer_id IS NULL THEN

    RAISE EXCEPTION 'Select a registered customer for payment collection.';

  END IF;

  IF v_amount <= 0 THEN

    RAISE EXCEPTION 'Payment amount must be greater than zero.';

  END IF;

  IF p_mode IS NULL OR p_mode NOT IN ('cash', 'upi') THEN

    RAISE EXCEPTION 'Choose Cash or UPI.';

  END IF;

  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0 THEN

    RAISE EXCEPTION 'Allocate this payment to at least one bill or opening balance.';

  END IF;



  SELECT name INTO v_cust_name

    FROM public.customers

   WHERE id = p_customer_id;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'Customer not found.';

  END IF;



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



  -- Lock targets in global deterministic order

  IF cardinality(v_ob_ids) > 0 THEN

    PERFORM 1 FROM public.customer_opening_balances WHERE id = ANY(v_ob_ids) ORDER BY id FOR UPDATE;

  END IF;

  IF cardinality(v_bill_ids) > 0 THEN

    PERFORM 1 FROM public.bills WHERE id = ANY(v_bill_ids) ORDER BY id FOR UPDATE;

  END IF;



  INSERT INTO public.customer_payments (

    customer_id, customer_name_snapshot, payment_origin,

    amount, mode, payment_date, note, idempotency_key

  )

  VALUES (

    p_customer_id, v_cust_name, 'collection',

    v_amount, p_mode, v_date, NULLIF(btrim(p_note), ''), p_idempotency_key

  )

  RETURNING id INTO v_payment_id;



  FOR r IN

    SELECT e.value FROM jsonb_array_elements(p_allocations) AS e(value)

  LOOP

    v_bill_id   := NULLIF(btrim(COALESCE(r.value ->> 'bill_id', '')), '')::uuid;

    v_ob_id     := NULLIF(btrim(COALESCE(r.value ->> 'opening_balance_id', '')), '')::uuid;

    v_alloc_amt := ROUND((r.value ->> 'amount')::numeric, 2);



    IF v_bill_id IS NOT NULL THEN

      SELECT customer_id, subtotal, status

        INTO v_target_cust, v_target_tot, v_target_stat

        FROM public.bills WHERE id = v_bill_id;

      IF NOT FOUND OR v_target_cust IS DISTINCT FROM p_customer_id THEN

        RAISE EXCEPTION 'Target bill does not belong to this customer.';

      END IF;

      IF v_target_stat <> 'active' THEN

        RAISE EXCEPTION 'Cannot allocate payment to a cancelled bill.';

      END IF;



      -- Subtract existing returns from bill total

      SELECT COALESCE(SUM(br.total_amount), 0)::numeric(12,2)

        INTO v_target_returns

        FROM public.bill_returns br

       WHERE br.bill_id = v_bill_id;



      v_net_target_tot := GREATEST(0, v_target_tot - v_target_returns);



      SELECT COALESCE(SUM(cpa.amount), 0)::numeric(12,2)

        INTO v_target_paid

        FROM public.customer_payment_allocations cpa

        JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id

       WHERE cpa.bill_id = v_bill_id

         AND cpa.status = 'active'

         AND cp.status = 'active';



      IF (v_target_paid + v_alloc_amt) > v_net_target_tot THEN

        RAISE EXCEPTION 'Allocation (%) exceeds remaining bill balance (%).',

          v_alloc_amt, (v_net_target_tot - v_target_paid);

      END IF;



      INSERT INTO public.customer_payment_allocations (

        customer_payment_id, bill_id, amount

      )

      VALUES (v_payment_id, v_bill_id, v_alloc_amt);



    ELSE

      SELECT customer_id, amount, status

        INTO v_target_cust, v_target_tot, v_target_stat

        FROM public.customer_opening_balances WHERE id = v_ob_id;

      IF NOT FOUND OR v_target_cust IS DISTINCT FROM p_customer_id THEN

        RAISE EXCEPTION 'Target opening balance does not belong to this customer.';

      END IF;

      IF v_target_stat <> 'active' THEN

        RAISE EXCEPTION 'Cannot allocate payment to a cancelled opening balance.';

      END IF;



      SELECT COALESCE(SUM(cpa.amount), 0)::numeric(12,2)

        INTO v_target_paid

        FROM public.customer_payment_allocations cpa

        JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id

       WHERE cpa.opening_balance_id = v_ob_id

         AND cpa.status = 'active'

         AND cp.status = 'active';



      IF (v_target_paid + v_alloc_amt) > v_target_tot THEN

        RAISE EXCEPTION 'Allocation (%) exceeds remaining opening balance (%).',

          v_alloc_amt, (v_target_tot - v_target_paid);

      END IF;



      INSERT INTO public.customer_payment_allocations (

        customer_payment_id, opening_balance_id, amount

      )

      VALUES (v_payment_id, v_ob_id, v_alloc_amt);

    END IF;

  END LOOP;



  RETURN v_payment_id;

END;

$function$
;

-- Permissions for 18527:
REVOKE ALL ON FUNCTION public.add_customer_payment(uuid, numeric, text, date, jsonb, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_customer_payment(uuid, numeric, text, date, jsonb, text, uuid) TO authenticated;

-- 2. OID 19343 (Swapped signature, queries final_total):
CREATE OR REPLACE FUNCTION public.add_customer_payment(p_customer_id uuid, p_amount numeric, p_mode text, p_allocations jsonb, p_payment_date date DEFAULT NULL::date, p_note text DEFAULT NULL::text, p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_existing_id    uuid;
  v_date           date := COALESCE(p_payment_date, public.shop_today());
  v_amount         numeric(12,2) := ROUND(COALESCE(p_amount, 0), 2);
  v_cust_name      text;
  v_payment_id     uuid;
  v_alloc_sum      numeric(12,2) := 0;
  v_bill_ids       uuid[] := ARRAY[]::uuid[];
  v_ob_ids         uuid[] := ARRAY[]::uuid[];
  v_bill_id        uuid;
  v_ob_id          uuid;
  v_alloc_amt      numeric(12,2);
  v_target_tot     numeric(12,2);
  v_target_returns numeric(12,2);
  v_net_target_tot numeric(12,2);
  v_target_paid    numeric(12,2);
  v_target_stat    text;
  v_target_cust    uuid;
  r                record;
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
  END IF;

  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'Select a registered customer for payment collection.';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('cash', 'upi') THEN
    RAISE EXCEPTION 'Choose Cash or UPI.';
  END IF;
  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0 THEN
    RAISE EXCEPTION 'Allocate this payment to at least one bill or opening balance.';
  END IF;

  SELECT name INTO v_cust_name
    FROM public.customers
   WHERE id = p_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer not found.';
  END IF;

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

  -- Lock targets in global deterministic order
  IF cardinality(v_ob_ids) > 0 THEN
    PERFORM 1 FROM public.customer_opening_balances WHERE id = ANY(v_ob_ids) ORDER BY id FOR UPDATE;
  END IF;
  IF cardinality(v_bill_ids) > 0 THEN
    PERFORM 1 FROM public.bills WHERE id = ANY(v_bill_ids) ORDER BY id FOR UPDATE;
  END IF;

  INSERT INTO public.customer_payments (
    customer_id, customer_name_snapshot, payment_origin,
    amount, mode, payment_date, note, idempotency_key
  )
  VALUES (
    p_customer_id, v_cust_name, 'collection',
    v_amount, p_mode, v_date, NULLIF(btrim(p_note), ''), p_idempotency_key
  )
  RETURNING id INTO v_payment_id;

  FOR r IN
    SELECT e.value FROM jsonb_array_elements(p_allocations) AS e(value)
  LOOP
    v_bill_id   := NULLIF(btrim(COALESCE(r.value ->> 'bill_id', '')), '')::uuid;
    v_ob_id     := NULLIF(btrim(COALESCE(r.value ->> 'opening_balance_id', '')), '')::uuid;
    v_alloc_amt := ROUND((r.value ->> 'amount')::numeric, 2);

    IF v_bill_id IS NOT NULL THEN
      SELECT customer_id, final_total, status
        INTO v_target_cust, v_target_tot, v_target_stat
        FROM public.bills WHERE id = v_bill_id;
      IF NOT FOUND OR v_target_cust IS DISTINCT FROM p_customer_id THEN
        RAISE EXCEPTION 'Target bill does not belong to this customer.';
      END IF;
      IF v_target_stat <> 'active' THEN
        RAISE EXCEPTION 'Cannot allocate payment to a cancelled bill.';
      END IF;

      -- Subtract existing returns from bill total
      SELECT COALESCE(SUM(br.total_amount), 0)::numeric(12,2)
        INTO v_target_returns
        FROM public.bill_returns br
       WHERE br.bill_id = v_bill_id;

      v_net_target_tot := GREATEST(0, v_target_tot - v_target_returns);

      SELECT COALESCE(SUM(cpa.amount), 0)::numeric(12,2)
        INTO v_target_paid
        FROM public.customer_payment_allocations cpa
        JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
       WHERE cpa.bill_id = v_bill_id
         AND cpa.status = 'active'
         AND cp.status = 'active';

      IF (v_target_paid + v_alloc_amt) > v_net_target_tot THEN
        RAISE EXCEPTION 'Allocation (%) exceeds remaining bill balance (%).',
          v_alloc_amt, (v_net_target_tot - v_target_paid);
      END IF;

      INSERT INTO public.customer_payment_allocations (
        customer_payment_id, bill_id, amount
      )
      VALUES (v_payment_id, v_bill_id, v_alloc_amt);

    ELSE
      SELECT customer_id, amount, status
        INTO v_target_cust, v_target_tot, v_target_stat
        FROM public.customer_opening_balances WHERE id = v_ob_id;
      IF NOT FOUND OR v_target_cust IS DISTINCT FROM p_customer_id THEN
        RAISE EXCEPTION 'Target opening balance does not belong to this customer.';
      END IF;
      IF v_target_stat <> 'active' THEN
        RAISE EXCEPTION 'Cannot allocate payment to a cancelled opening balance.';
      END IF;

      SELECT COALESCE(SUM(cpa.amount), 0)::numeric(12,2)
        INTO v_target_paid
        FROM public.customer_payment_allocations cpa
        JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
       WHERE cpa.opening_balance_id = v_ob_id
         AND cpa.status = 'active'
         AND cp.status = 'active';

      IF (v_target_paid + v_alloc_amt) > v_target_tot THEN
        RAISE EXCEPTION 'Allocation (%) exceeds remaining opening balance (%).',
          v_alloc_amt, (v_target_tot - v_target_paid);
      END IF;

      INSERT INTO public.customer_payment_allocations (
        customer_payment_id, opening_balance_id, amount
      )
      VALUES (v_payment_id, v_ob_id, v_alloc_amt);
    END IF;
  END LOOP;

  RETURN v_payment_id;
END;
$function$
;
