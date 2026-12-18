-- S27h: imported eBay listings bring their own photo. cards.photo_url holds the listing's gallery image;
-- the scan-flow photos (front.jpg/back.jpg in the photo store) keep priority in the UI.
alter table public.cards add column if not exists photo_url text;
comment on column public.cards.photo_url is 'Gallery image of the eBay listing this card was imported from (or a hand-set URL); scan-flow photos take priority';
