-- 荒謬施工簿：Supabase 資料表與安全規則
create table if not exists public.notes (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  text text not null,
  game text not null,
  urgent boolean not null default false,
  done boolean not null default false,
  created bigint not null,
  done_at bigint,
  updated bigint not null,
  deleted boolean not null default false,
  primary key (user_id, id)
);

create table if not exists public.games (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  list jsonb not null default '[]'::jsonb,
  updated bigint not null
);

alter table public.notes enable row level security;
alter table public.games enable row level security;

grant select, insert, update, delete on public.notes, public.games to authenticated;

-- 每個人只能讀寫自己的資料
drop policy if exists "own notes" on public.notes;
create policy "own notes" on public.notes for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "own games" on public.games;
create policy "own games" on public.games for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
