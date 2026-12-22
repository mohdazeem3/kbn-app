-- ============================================================================
-- Migration 019: Edit Customer Opening Balance
-- Target Project: FruitWholesale Manager (xqtzcuydgsmadcauuiee)
-- Description:
--   1. Relaxes public.customer_opening_balances.amount CHECK constraint from
--      (> 0) to (>= 0) so an existing active customer opening balance can be
--      corrected down to 0 without creating duplicate rows or cancelling
--      historical records. Supplier opening balances are left untouched.
--   2. Adds public.edit_customer_opening_balance(...) RPC to safely update an
--      existing active opening balance in place (preserving its row id,
--      as_of_date unless supplied, and all linked bills, payments, discounts,
--      returns, and refunds), while preventing edits below already-settled
--      payment/discount allocations. For a customer without an active opening
--      balance, entering 0 preserves the existing no-record state, and > 0
--      creates the single active opening balance record.
-- DO NOT EXECUTE AGAINST PRODUCTION WITHOUT EXPLICIT APPROVAL.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Allow amount >= 0 on public.customer_opening_balances
--    (drop whatever inline/named CHECK constraint currently checks amount > 0)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_con_name text;
BEGIN
  FOR v_con_name IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'public'
       AND rel.relname = 'customer_opening_balances'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ~* '\yamount\y'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.customer_opening_balances DROP CONSTRAINT %I',
      v_con_name
    );
  END LOOP;
END;
$$;

ALTER TABLE public.customer_opening_balances
  ADD CONSTRAINT cob_amount_non_negative_check CHECK (amount >= 0);

-- ----------------------------------------------------------------------------
-- 2. RPC: public.edit_customer_opening_balance
--    Updates only the customer's opening balance record (never bills/payments).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.edit_customer_opening_balance(
  p_customer_id uuid,
  p_amount      numeric,
  p_as_of_date  date DEFAULT NULL,
  p_note        text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_active  boolean;
  v_amount  numeric(12,2);
  v_ob      record;
  v_paid    numeric(12,2) := 0;
  v_disc    numeric(12,2) := 0;
  v_settled numeric(12,2) := 0;
  v_id      uuid;
BEGIN
  IF NOT public.is_authorized_user() THEN
    RAISE EXCEPTION 'Not authorized. Please log in again.';
  END IF;

  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'Customer ID is required.';
  END IF;

  IF p_amount IS NULL THEN
    RAISE EXCEPTION 'Opening balance amount is required.';
  END IF;

  v_amount := ROUND(p_amount, 2);
  IF v_amount < 0 THEN
    RAISE EXCEPTION 'Opening balance cannot be negative.';
  END IF;

  -- Lock parent customer row to serialize concurrent opening-balance edits/sets
  SELECT active INTO v_active
    FROM public.customers
   WHERE id = p_customer_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer not found.';
  END IF;

  -- Lock existing active opening balance if present (partial unique index ensures at most 1)
  SELECT id, amount, as_of_date, note
    INTO v_ob
    FROM public.customer_opening_balances
   WHERE customer_id = p_customer_id
     AND status = 'active'
     FOR UPDATE;

  IF FOUND THEN
    SELECT COALESCE(SUM(cpa.amount), 0)::numeric(12,2)
      INTO v_paid
      FROM public.customer_payment_allocations cpa
      JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
     WHERE cpa.opening_balance_id = v_ob.id
       AND cpa.status = 'active'
       AND cp.status = 'active';

    SELECT COALESCE(SUM(cpda.amount), 0)::numeric(12,2)
      INTO v_disc
      FROM public.customer_payment_discount_allocations cpda
      JOIN public.customer_payment_discounts cpd ON cpd.id = cpda.customer_payment_discount_id
     WHERE cpda.opening_balance_id = v_ob.id
       AND cpda.status = 'active'
       AND cpd.status = 'active';

    v_settled := v_paid + v_disc;
    IF v_amount < v_settled THEN
      RAISE EXCEPTION 'Opening balance cannot be less than % already settled by active payments or discounts. Cancel those entries first.', v_settled;
    END IF;

    UPDATE public.customer_opening_balances
       SET amount     = v_amount,
           as_of_date = COALESCE(p_as_of_date, v_ob.as_of_date),
           note       = CASE
                          WHEN p_note IS NULL THEN v_ob.note
                          ELSE NULLIF(btrim(p_note), '')
                        END
     WHERE id = v_ob.id;

    RETURN v_ob.id;
  END IF;

  -- No active opening balance exists: setting 0 preserves existing no-opening-balance state
  IF v_amount = 0 THEN
    RETURN NULL;
  END IF;

  IF NOT v_active THEN
    RAISE EXCEPTION 'Cannot set an opening balance for an inactive customer.';
  END IF;

  INSERT INTO public.customer_opening_balances (customer_id, amount, as_of_date, note)
  VALUES (
    p_customer_id,
    v_amount,
    COALESCE(p_as_of_date, public.shop_today()),
    NULLIF(btrim(p_note), '')
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.edit_customer_opening_balance(uuid, numeric, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_customer_opening_balance(uuid, numeric, date, text) TO authenticated;

COMMIT;
