-- Feature A (C011): eBay sales import. Additive only.
-- A sales row now records where it came from and which eBay sale it is, so a re-import is idempotent:
-- (ebay_item_id, ebay_transaction_id) is unique per user. Hand-entered sales keep these columns null.

alter table public.sales
  add column source text,
  add column ebay_item_id text,
  add column ebay_transaction_id text;

create unique index sales_ebay_sale_uidx
  on public.sales (user_id, ebay_item_id, ebay_transaction_id)
  where ebay_item_id is not null;

comment on column public.sales.source is 'null = entered by hand; ebay-import = created by the eBay sales import';
