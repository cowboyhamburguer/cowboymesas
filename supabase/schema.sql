-- ============================================================
-- CONTROLE DE MESAS E CAIXA COWBOY BURGER
-- Rode este arquivo inteiro no SQL Editor do Supabase.
-- Pode rodar de novo sem duplicar o cardápio.
-- ============================================================

create table if not exists public.settings (
  id int primary key check (id = 1),
  table_count int not null default 12 check (table_count between 1 and 200),
  updated_at timestamptz not null default now()
);

create table if not exists public.menu_items (
  id bigint generated always as identity primary key,
  name text not null,
  category text not null check (category in ('burgers','porcoes','bebidas')),
  price_cents int not null check (price_cents >= 0),
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (name, category)
);

create table if not exists public.addons (
  id bigint generated always as identity primary key,
  name text not null unique,
  price_cents int not null check (price_cents >= 0),
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.comandas (
  id bigint generated always as identity primary key,
  table_number int not null check (table_number >= 1),
  joined_tables int[] not null default '{}',
  status text not null default 'open' check (status in ('open','closed')),
  business_date date not null,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  people int not null default 1 check (people >= 1),
  subtotal_cents int not null default 0,
  discount_cents int not null default 0,
  service_cents int not null default 0,
  total_cents int not null default 0,
  is_courtesy boolean not null default false,
  created_at timestamptz not null default now()
);

-- Trava: só uma comanda aberta por mesa principal.
create unique index if not exists comandas_one_open_per_table
  on public.comandas (table_number) where status = 'open';
create index if not exists comandas_business_date_idx on public.comandas (business_date, status);
create index if not exists comandas_closed_idx on public.comandas (closed_at desc) where status = 'closed';

create table if not exists public.comanda_items (
  id bigint generated always as identity primary key,
  comanda_id bigint not null references public.comandas(id) on delete cascade,
  menu_item_id bigint references public.menu_items(id) on delete set null,
  name text not null,
  category text,
  unit_price_cents int not null check (unit_price_cents >= 0),
  qty int not null default 1 check (qty between 1 and 99),
  addons jsonb not null default '[]'::jsonb,
  observation text,
  created_at timestamptz not null default now()
);
create index if not exists comanda_items_comanda_idx on public.comanda_items (comanda_id);

create table if not exists public.payments (
  id bigint generated always as identity primary key,
  comanda_id bigint not null references public.comandas(id) on delete cascade,
  method text not null check (method in ('pix','dinheiro','cartao','outro','cortesia')),
  amount_cents int not null check (amount_cents >= 0),
  received_cents int,
  change_cents int,
  created_at timestamptz not null default now()
);
create index if not exists payments_comanda_idx on public.payments (comanda_id);

create table if not exists public.cash_entries (
  id bigint generated always as identity primary key,
  business_date date not null,
  kind text not null check (kind in ('fundo','sangria','despesa')),
  description text,
  amount_cents int not null check (amount_cents > 0),
  payment_method text not null default 'dinheiro' check (payment_method in ('pix','dinheiro','cartao','outro')),
  created_at timestamptz not null default now()
);
create index if not exists cash_entries_date_idx on public.cash_entries (business_date);

create table if not exists public.day_closings (
  business_date date primary key,
  expected_cents int not null,
  counted_cents int not null,
  difference_cents int not null,
  total_sales_cents int not null default 0,
  cash_sales_cents int not null default 0,
  float_cents int not null default 0,
  withdrawals_cents int not null default 0,
  expenses_cash_cents int not null default 0,
  stale boolean not null default false,
  snapshot jsonb,
  closed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Segurança: RLS ligado com acesso público (sem login).
alter table public.settings enable row level security;
alter table public.menu_items enable row level security;
alter table public.addons enable row level security;
alter table public.comandas enable row level security;
alter table public.comanda_items enable row level security;
alter table public.payments enable row level security;
alter table public.cash_entries enable row level security;
alter table public.day_closings enable row level security;

do $$
declare t text;
begin
  foreach t in array array['settings','menu_items','addons','comandas','comanda_items','payments','cash_entries','day_closings']
  loop
    execute format('drop policy if exists "authenticated full access" on public.%I', t);
    execute format('drop policy if exists "public full access" on public.%I', t);
    execute format('create policy "public full access" on public.%I for all to anon, authenticated using (true) with check (true)', t);
  end loop;
end $$;

-- Configuração inicial: 12 mesas (a cliente ajusta no botão + Mesas).
insert into public.settings (id, table_count) values (1, 12)
on conflict (id) do nothing;

-- Cardápio real da Cowboy Burger (43 itens).
insert into public.menu_items (name, category, price_cents, sort_order) values
  ('COWBOY BURGER', 'burgers', 4100, 1),
  ('FORASTEIRO BURGER', 'burgers', 3200, 2),
  ('MUSTANG BURGER', 'burgers', 2500, 3),
  ('TEXAS BURGER', 'burgers', 2900, 4),
  ('XERIFE BURGER', 'burgers', 5400, 5),
  ('Anel de Cebola', 'porcoes', 2000, 6),
  ('Batata frita recheada grande', 'porcoes', 3600, 7),
  ('Batata frita recheada pequena', 'porcoes', 1800, 8),
  ('Batata frita simples grande', 'porcoes', 3000, 9),
  ('Batata frita simples pequena', 'porcoes', 1500, 10),
  ('Frango KFC', 'porcoes', 4000, 11),
  ('Água com Gás', 'bebidas', 500, 12),
  ('Água sem Gás', 'bebidas', 500, 13),
  ('Água Tônica', 'bebidas', 600, 14),
  ('H2O Limoneto', 'bebidas', 600, 15),
  ('Antárctica 300ml', 'bebidas', 600, 16),
  ('Brahma 300ml', 'bebidas', 600, 17),
  ('Original 300ml', 'bebidas', 700, 18),
  ('Budweiser Long Neck', 'bebidas', 900, 19),
  ('Corona Long Neck', 'bebidas', 1000, 20),
  ('Heineken Long Neck', 'bebidas', 1100, 21),
  ('Suco 1 Litro Abacaxi com Hortelã', 'bebidas', 1500, 22),
  ('Suco 1 Litro Maracujá', 'bebidas', 1500, 23),
  ('Suco 1 Litro Laranja', 'bebidas', 1500, 24),
  ('Refrigerante Lata Coca-Cola', 'bebidas', 600, 25),
  ('Refrigerante Lata Coca Zero', 'bebidas', 600, 26),
  ('Refrigerante Lata Fanta Laranja', 'bebidas', 600, 27),
  ('Refrigerante Lata Fanta Uva', 'bebidas', 600, 28),
  ('Refrigerante Lata Sprite', 'bebidas', 600, 29),
  ('Refrigerante Lata Guaraná Antarctica', 'bebidas', 600, 30),
  ('Refrigerante Lata Schweppes Citrus', 'bebidas', 600, 31),
  ('Refrigerante 1 Litro Coca-Cola', 'bebidas', 1000, 32),
  ('Refrigerante 1 Litro Coca Zero', 'bebidas', 1000, 33),
  ('Refrigerante 1 Litro Fanta Laranja', 'bebidas', 900, 34),
  ('Refrigerante 1 Litro Fanta Uva', 'bebidas', 900, 35),
  ('Refrigerante 1 Litro Sprite', 'bebidas', 900, 36),
  ('Refrigerante 1 Litro Guaraná Antarctica', 'bebidas', 900, 37),
  ('Refrigerante 2 Litros Coca-Cola', 'bebidas', 1600, 38),
  ('Refrigerante 2 Litros Coca Zero', 'bebidas', 1600, 39),
  ('Refrigerante 2 Litros Fanta Laranja', 'bebidas', 1400, 40),
  ('Refrigerante 2 Litros Fanta Uva', 'bebidas', 1400, 41),
  ('Refrigerante 2 Litros Sprite', 'bebidas', 1400, 42),
  ('Refrigerante 2 Litros Guaraná Antarctica', 'bebidas', 1400, 43)
on conflict (name, category) do nothing;

-- Adicionais de burger (11).
insert into public.addons (name, price_cents, sort_order) values
  ('Molho da Casa Extra', 300, 1),
  ('Molho de Alho Extra', 300, 2),
  ('Molho Barbecue Extra', 300, 3),
  ('Ovo', 300, 4),
  ('Abacaxi', 300, 5),
  ('Banana', 300, 6),
  ('Farofa', 300, 7),
  ('Queijo Mussarela', 500, 8),
  ('Queijo Prato', 500, 9),
  ('Bacon', 700, 10),
  ('Burger 160g', 1200, 11)
on conflict (name) do nothing;
