-- ============================================================================
-- Migration: 015_fix_process_bill_return_ambiguity.sql
-- Description: Fix PostgREST RPC Ambiguity for process_bill_return and
--              incorporate discount-aware proportional return calculations.
-- 1. Drops the accidental overload with UUID idempotency_key (OID 19345).
-- 2. Updates the canonical function (OID 19256) with:
--    - Text idempotency_key ('ret_<bill_id>_<timestamp>').
--    - Proportional discount allocation for partial returns.
--    - Exact remaining balance matching for full/final returns (preventing rounding drifts).
--    - Net return amount for bill_returns.total_amount, customer balances, and refunds.
--    - Gross line_total on bill_return_items for batch stock traceability.
-- 3. Sets strict permissions for authenticated users.
-- ============================================================================

-- Step 1: Drop the accidental overload with UUID idempotency_key (OID 19345)
BEGIN;

DROP FUNCTION IF EXISTS public.process_bill_return(
  p_bill_id uuid,
  p_items jsonb,
  p_refund_mode text,
  p_refund_date date,
  p_reason text,
  p_idempotency_key uuid
);

-- Step 2: Replace canonical function with discount-aware logic and text idempotency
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

  -- 2. Lock active customer payments allocated to this bill in deterministic order
  PERFORM 1
     FROM public.customer_payments cp
     JOIN public.customer_payment_allocations cpa ON cpa.customer_payment_id = cp.id
    WHERE cpa.bill_id = p_bill_id
      AND cpa.status = 'active'
      AND cp.status = 'active'
    ORDER BY cp.id
      FOR UPDATE OF cp;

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

    -- Calculate already returned boxes for this item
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

  -- Total original boxes on the bill
  SELECT COALESCE(SUM(boxes), 0)::integer INTO v_total_original_boxes
    FROM public.bill_items
   WHERE bill_id = p_bill_id;

  -- Total boxes already returned in prior return records for this bill
  SELECT COALESCE(SUM(bri.boxes), 0)::integer INTO v_all_returned_boxes
    FROM public.bill_return_items bri
    JOIN public.bill_returns br ON br.id = bri.return_id
   WHERE br.bill_id = p_bill_id;

  -- Previous returns net amount already recorded on this bill
  SELECT COALESCE(SUM(br.total_amount), 0)::numeric(12,2)
    INTO v_prev_returns_amount
    FROM public.bill_returns br
   WHERE br.bill_id = p_bill_id;

  -- Calculate discount-aware net return amount:
  IF (v_all_returned_boxes + v_total_returned_boxes) >= v_total_original_boxes THEN
    -- Full return (either in one shot or cumulative final return):
    -- Sets return amount to exact remaining discounted bill value, absorbing rounding differences
    v_total_return_amount := GREATEST(0, v_bill.final_total - v_prev_returns_amount);
    v_return_discount     := v_total_return_gross - v_total_return_amount;
  ELSIF v_bill.subtotal > 0 AND COALESCE(v_bill.discount, 0) > 0 THEN
    -- Partial return: allocate bill discount proportionally across returned gross value
    v_return_discount     := ROUND(v_total_return_gross * (v_bill.discount / v_bill.subtotal), 2);
    v_total_return_amount := GREATEST(0, v_total_return_gross - v_return_discount);

    -- Safety clamp: ensure cumulative returns cannot exceed final_total
    IF (v_prev_returns_amount + v_total_return_amount) > v_bill.final_total THEN
      v_total_return_amount := GREATEST(0, v_bill.final_total - v_prev_returns_amount);
      v_return_discount     := v_total_return_gross - v_total_return_amount;
    END IF;
  ELSE
    -- No discount on bill
    v_return_discount     := 0;
    v_total_return_amount := v_total_return_gross;

    IF (v_prev_returns_amount + v_total_return_amount) > v_bill.final_total THEN
      v_total_return_amount := GREATEST(0, v_bill.final_total - v_prev_returns_amount);
    END IF;
  END IF;

  -- Active unrefunded payment currently allocated to this bill
  SELECT COALESCE(SUM(cpa.amount), 0)::numeric(12,2)
    INTO v_active_paid
    FROM public.customer_payment_allocations cpa
    JOIN public.customer_payments cp ON cp.id = cpa.customer_payment_id
   WHERE cpa.bill_id = p_bill_id
     AND cpa.status = 'active'
     AND cp.status = 'active';

  -- New net bill value after applying this return against discount-aware final_total
  v_new_net_subtotal := GREATEST(0, v_bill.final_total - (v_prev_returns_amount + v_total_return_amount));

  -- Surplus cash held above new net bill value is the refund eligible to customer
  v_eligible_refund := GREATEST(0, v_active_paid - v_new_net_subtotal);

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

    -- Record customer refund transaction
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

    -- Reverse allocated payments for this bill up to v_actual_refund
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

  -- Create bill_returns record (total_amount is net discounted return value)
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

  -- Process line items & restore stock to original batch allocations
  -- (line_total on bill_return_items is gross goods value for batch/unit traceability)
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

  -- If all boxes on the bill have now been returned, mark bill as cancelled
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

-- Step 3: Set strict permissions
REVOKE ALL ON FUNCTION public.process_bill_return(uuid, jsonb, text, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_bill_return(uuid, jsonb, text, date, text, text) TO authenticated;

COMMIT;
