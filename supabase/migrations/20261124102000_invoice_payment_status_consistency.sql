-- Keep invoice status consistent with recorded payments.
--
-- platform_billing_record_payment() inserts a payment but leaves the invoice
-- as 'issued'. Health checks and tenant-detail aggregates count those invoices
-- as open/overdue forever, even though the billing UI shows them as paid.
-- A trigger fixes both the manual path and historic rows, independent of which
-- RPC wrote the payment.

create or replace function public.sync_platform_invoice_paid_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_invoice_id uuid;
  v_subtotal bigint;
  v_paid bigint;
begin
  if tg_op = 'DELETE' then
    v_invoice_id := old.invoice_id;
  else
    v_invoice_id := new.invoice_id;
  end if;

  select subtotal_minor into v_subtotal
  from public.platform_invoices
  where id = v_invoice_id;

  select coalesce(sum(amount_minor), 0) into v_paid
  from public.platform_invoice_payments
  where invoice_id = v_invoice_id
    and reversed_at is null;

  if v_subtotal is not null then
    if v_paid >= v_subtotal then
      update public.platform_invoices
      set status = 'paid'
      where id = v_invoice_id and status = 'issued';
    else
      update public.platform_invoices
      set status = 'issued'
      where id = v_invoice_id and status = 'paid';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.sync_platform_invoice_paid_status() from public, anon, authenticated;

drop trigger if exists trg_sync_platform_invoice_paid_status on public.platform_invoice_payments;

create trigger trg_sync_platform_invoice_paid_status
after insert or update or delete on public.platform_invoice_payments
for each row execute function public.sync_platform_invoice_paid_status();

-- Correct any historic rows.
update public.platform_invoices i
set status = 'paid'
where i.status = 'issued'
  and coalesce((
    select sum(p.amount_minor)
    from public.platform_invoice_payments p
    where p.invoice_id = i.id and p.reversed_at is null
  ), 0) >= i.subtotal_minor;

update public.platform_invoices i
set status = 'issued'
where i.status = 'paid'
  and coalesce((
    select sum(p.amount_minor)
    from public.platform_invoice_payments p
    where p.invoice_id = i.id and p.reversed_at is null
  ), 0) < i.subtotal_minor;
