-- =============================================================
-- EHDOTUS (EI AJETTU): kestävä rate limit -laskuri Netlify-funktioille
-- Käyttäjät: just-projektin netlify/lib/ratelimit.js (chat, extract-pricing, admin-api, send-email).
-- Aja Supabase SQL Editorissa VASTA kun olet katsonut sen läpi (jaettu Supabase-projekti!).
-- Ilman tätä funktiot toimivat, mutta rate limit on vain muistilaskuri (heikko, nollautuu kontin vaihtuessa).
-- Taulussa ei ole IP-osoitteita, vain SHA-256-tiivisteitä ja laskureita; vanhat rivit siivotaan satunnaisesti.
-- =============================================================

create table if not exists public.rate_limits (
  key          text        not null,
  window_start timestamptz not null,
  count        integer     not null default 0,
  primary key (key, window_start)
);

-- RLS päälle ilman policyja: anon/authenticated eivät näe eivätkä muuta; service role ohittaa RLS:n.
alter table public.rate_limits enable row level security;
revoke all on public.rate_limits from anon, authenticated;

create or replace function public.rate_limit_check(
  p_key             text,
  p_limit           integer,
  p_window_seconds  integer,
  p_increment       boolean default true
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  w timestamptz;
  c integer;
begin
  if p_window_seconds < 1 or p_limit < 1 or length(p_key) > 200 then
    raise exception 'invalid rate limit arguments';
  end if;

  w := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  if p_increment then
    insert into public.rate_limits as r (key, window_start, count)
    values (p_key, w, 1)
    on conflict (key, window_start) do update set count = r.count + 1
    returning r.count into c;
  else
    select r.count into c from public.rate_limits r where r.key = p_key and r.window_start = w;
    c := coalesce(c, 0);
  end if;

  if random() < 0.01 then
    delete from public.rate_limits where window_start < now() - interval '2 days';
  end if;

  -- increment=true: tämä kutsu laskettiin, sallittu jos laskuri <= raja.
  -- increment=false: pelkkä luku, sallittu jos tilaa vielä yhdelle (laskuri < raja).
  return jsonb_build_object(
    'allowed', case when p_increment then c <= p_limit else c < p_limit end,
    'count', c
  );
end;
$$;

revoke all on function public.rate_limit_check(text, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.rate_limit_check(text, integer, integer, boolean) to service_role;
