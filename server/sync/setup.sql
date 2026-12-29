-- Everything the CRM keeps in a Supabase project. It can run as often as you like and touches nothing outside the schema "crm",
-- except for one private Storage bucket. Another workspace gets the same with "crm_<id>" wherever it says "crm" here, see setupSql in supabase.ts. The tables themselves are made by crm.sync_upgrade from the list the CRM sends.
-- A connected project gets a newer version of this file by itself, through crm.sync_renew. Raise VERSION in supabase.ts when you change it.
-- Every update and delete needs a "where": Supabase refuses one without it when it comes in through the Data API.

do $$ begin
  if to_regnamespace('crm') is not null and to_regclass('crm._meta') is null
    and (exists (select 1 from pg_class where relnamespace = to_regnamespace('crm')) or exists (select 1 from pg_proc where pronamespace = to_regnamespace('crm'))) then
    raise exception 'crm_taken';
  end if;
  -- An older CRM must not put its older functions over newer ones.
  if to_regclass('crm._meta') is not null then
    if (select version from crm._meta) > /*VERSION*/0 then raise exception 'crm_newer'; end if;
  end if;
end $$;

create schema if not exists crm;
comment on schema crm is 'Kept in step by the CRM. You can look at and change rows here, and they show up in the CRM within seconds. Times are milliseconds since 1970.';
revoke all on schema crm from public, anon, authenticated;
grant usage on schema crm to service_role;

create sequence if not exists crm._rev;
create table if not exists crm._meta (one boolean primary key default true check (one), version int not null default 0, epoch uuid not null default gen_random_uuid(), created_at timestamptz not null default now());
create table if not exists crm._tables (name text primary key, ord int not null, pk text[] not null, parents jsonb not null, uniques jsonb not null, quiet boolean not null);
create table if not exists crm._deleted (tbl text not null, pk text not null, _rev bigint not null, _at bigint not null, _by text not null, primary key (pk, tbl));
create index if not exists _deleted_rev on crm._deleted (_rev);
create table if not exists crm._devices (id text primary key, name text not null, reach jsonb, push_no bigint not null default 0, joined_at timestamptz not null default now(), seen_at timestamptz not null default now());
create table if not exists crm._holder (one boolean primary key default true check (one), device text, beat_at timestamptz, wanted_by text);
-- "data" is the version the records are in: when the last migration was made that they went through. Empty means from before anyone wrote that down.
-- "closing" is the version an update under way will bring, "work" is that update once there is no way back.
alter table crm._meta add column if not exists data bigint, add column if not exists closing bigint, add column if not exists closing_at timestamptz, add column if not exists work jsonb, add column if not exists complete boolean;
-- "alone": this computer may think that it is the only one, so it goes on working when it cannot reach this place.
alter table crm._devices add column if not exists data bigint, add column if not exists alone boolean;
create table if not exists crm._staged (n bigint primary key, t text not null, rows jsonb, gone jsonb);
create table if not exists crm._keys (hash text primary key, made_at timestamptz not null default now());
-- The CRM that runs online (host/vercel) writes down here which copy of it is the one, and where the pieces of its database are in Storage. Empty without one.
create table if not exists crm._online (one boolean primary key default true check (one), n bigint not null, value text not null, at timestamptz not null default now());
comment on table crm._online is 'The CRM that runs online, and where its database is in Storage. Do not change it by hand.';
comment on table crm._staged is 'What an update is about to change. Empty most of the time.';
comment on table crm._keys is 'Checksums of the keys that may renew the functions in here. The keys themselves are only on your computers.';
comment on table crm._deleted is 'What was deleted, so that every computer hears about it. Holds only the id.';
comment on table crm._holder is 'The one computer that sends, checks for mail and runs the automations.';
insert into crm._meta default values on conflict do nothing;
insert into crm._holder default values on conflict do nothing;

create or replace function crm._now() returns bigint language sql volatile set search_path = '' as $$ select (extract(epoch from clock_timestamp()) * 1000)::bigint $$;
create or replace function crm._key(r jsonb, cols text[]) returns text language sql immutable set search_path = '' as $$
  select case when cardinality(cols) = 1 then max(r ->> c) else jsonb_agg(r ->> c order by i)::text end from unnest(cols) with ordinality u(c, i)
$$;
-- The same key, as an expression over the columns of a table.
create or replace function crm._key_of(a text, cols text[]) returns text language sql immutable set search_path = '' as $$
  select case when cardinality(cols) = 1 then format('%s.%I', a, max(c)) else format('jsonb_build_array(%s)::text', string_agg(format('%s.%I', a, c), ', ' order by i)) end from unnest(cols) with ordinality u(c, i)
$$;
create or replace function crm._same(a text, b text, cols text[]) returns text language sql immutable set search_path = '' as $$
  select string_agg(format('%s.%I = %s.%I', a, c, b, c), ' and ') from unnest(cols) c
$$;

-- One writer at a time. Numbers are given out inside this lock, so nobody ever reads number 12 while number 11 is still being saved.
create or replace function crm._line_up() returns trigger language plpgsql set search_path = '' as $$ begin perform pg_advisory_xact_lock(74610001); return null; end $$;

-- Every write gets the next number, also ones made by hand. Changes the CRM did not send are marked, so every computer picks them up.
create or replace function crm._stamp() returns trigger language plpgsql set search_path = '' as $$
declare device text := nullif(current_setting('crm.device', true), '');
begin
  new._rev := nextval('crm._rev');
  if device is null or pg_trigger_depth() > 1 then
    -- What a delete does to other rows counts from the moment of that delete.
    new._at := coalesce(nullif(current_setting('crm.at', true), '')::bigint, crm._now());
    new._by := case when device is null then 'supabase' else 'server' end;
    if tg_op = 'INSERT' then delete from crm._deleted where tbl = tg_table_name and pk = crm._key(to_jsonb(new), tg_argv); end if;
  end if;
  return new;
end $$;
create or replace function crm._gone() returns trigger language plpgsql set search_path = '' as $$
declare device text := nullif(current_setting('crm.device', true), '');
begin
  insert into crm._deleted (tbl, pk, _rev, _at, _by)
    values (tg_table_name, crm._key(to_jsonb(old), tg_argv), nextval('crm._rev'), coalesce(nullif(current_setting('crm.at', true), '')::bigint, crm._now()), case when device is null then 'supabase' when pg_trigger_depth() > 1 then 'server' else device end)
    on conflict (pk, tbl) do update set _rev = excluded._rev, _at = excluded._at, _by = excluded._by;
  return null;
end $$;
create or replace function crm._emptied() returns trigger language plpgsql set search_path = '' as $$
begin
  if current_setting('crm.reset', true) = 'on' then return null; end if;
  execute format('insert into crm._deleted (tbl, pk, _rev, _at, _by) select %L, %s, nextval(''crm._rev''), crm._now(), ''supabase'' from crm.%I t on conflict (pk, tbl) do update set _rev = excluded._rev, _at = excluded._at, _by = excluded._by', tg_table_name, crm._key_of('t', tg_argv), tg_table_name);
  return null;
end $$;

-- ---- Updates ----
-- Who may speak right now. Both sides have to be at the same version before a single record moves. Null: go ahead.
create or replace function crm._gate(p jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare m crm._meta; theirs constant bigint := (p ->> 'data')::bigint;
begin
  select * into m from crm._meta;
  if m.epoch::text is distinct from p ->> 'epoch' then return jsonb_build_object('epoch', m.epoch); end if;
  if m.closing_at < clock_timestamp() - interval '2 minutes' then m.closing := null; end if;
  -- The first version of the CRM does not say how old it is. This error makes it wait and try again.
  if theirs is null and coalesce(m.data, m.closing) is not null then raise exception 'Update the CRM on this computer' using errcode = '55000'; end if;
  if theirs is null then return null; end if;
  if greatest(m.data, m.closing) > theirs then return jsonb_build_object('newer', greatest(m.data, m.closing)); end if;
  if m.data is distinct from theirs then return jsonb_build_object('older', true); end if;
  if m.work is not null then return jsonb_build_object('updating', true); end if;
  return null;
end $$;
-- Only the computer that does the work brings an update, so there is never more than one. Saying so also keeps the work, and keeps older ones out.
create or replace function crm._mine(p jsonb) returns boolean language plpgsql set search_path = '' as $$
begin
  if (select epoch::text from crm._meta) is distinct from p ->> 'epoch' then return false; end if;
  update crm._holder set beat_at = clock_timestamp() where device = p ->> 'device';
  if not found then return false; end if;
  update crm._meta set closing_at = clock_timestamp() where closing is not null;
  return true;
end $$;

-- An update of the CRM has converted records. The first step here: from now on older computers wait. Tells what the tables look like today.
create or replace function crm.sync_close(p jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare total bigint := 0; n bigint; tab text;
begin
  perform pg_advisory_xact_lock(74610001);
  if not crm._mine(p) or exists (select 1 from crm._meta where data > (p ->> 'data')::bigint) then return jsonb_build_object('lost', true); end if;
  update crm._meta set closing = (p ->> 'data')::bigint, closing_at = clock_timestamp() where one;
  if (select work from crm._meta) is null then delete from crm._staged where true; end if;
  for tab in select name from crm._tables loop execute format('select count(*) from crm.%I', tab) into n; total := total + n; end loop;
  return jsonb_build_object('from', (select data from crm._meta), 'rows', total, 'tables', (select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'pk', t.pk, 'columns',
    (select jsonb_object_agg(attname, format_type(atttypid, null)) from pg_attribute where attrelid = format('crm.%I', t.name)::regclass and attnum > 0 and not attisdropped and attname !~ '^_')) order by t.ord), '[]') from crm._tables t));
end $$;
-- Everything in here, as it is before the update.
create or replace function crm.sync_read(p jsonb) returns jsonb language plpgsql set search_path = '' set statement_timeout = '60s' as $$
begin
  if not crm._mine(p) then return jsonb_build_object('lost', true); end if;
  return crm._page((p ->> 'after')::bigint, (p ->> 'limit')::int, '', 4000000);
end $$;
-- What the update makes of it is laid aside first. Nothing counts until all of it is here.
create or replace function crm.sync_stage(p jsonb) returns jsonb language plpgsql set search_path = '' set statement_timeout = '60s' as $$
begin
  perform pg_advisory_xact_lock(74610001);
  -- A request can come through long after whoever sent it is gone. It must not touch an update that is under way.
  if not crm._mine(p) or (select work is not null from crm._meta) then return jsonb_build_object('lost', true); end if;
  if (p ->> 'first')::boolean then delete from crm._staged where true; end if;
  insert into crm._staged select (x ->> 'n')::bigint, x ->> 't', x -> 'rows', x -> 'gone' from jsonb_array_elements(p -> 'parts') x;
  return '{}';
end $$;

create or replace function crm._type(kind text) returns text language sql immutable set search_path = '' as $$
  select case kind when 'text' then 'text' when 'int' then 'bigint' when 'real' then 'double precision' when 'bool' then 'boolean' when 'json' then 'jsonb' end
$$;
create or replace function crm._default(c jsonb) returns text language sql immutable set search_path = '' as $$
  select case when c ->> 'auto' = 'uuid' then 'gen_random_uuid()::text' when c ->> 'auto' = 'now' then 'crm._now()'
    when c ? 'default' then format('%L::%s', case when c ->> 'type' = 'json' then (c -> 'default')::text else c ->> 'default' end, crm._type(c ->> 'type')) end
$$;
create or replace function crm._watch(tab text, pk text[]) returns void language plpgsql set search_path = '' as $$
declare args text := (select string_agg(quote_literal(x), ', ') from unnest(pk) x);
begin
  execute format('create or replace trigger _1_line_up before insert or update or delete or truncate on crm.%I for each statement execute function crm._line_up()', tab);
  execute format('create or replace trigger _2_stamp before insert or update on crm.%I for each row execute function crm._stamp(%s)', tab, args);
  execute format('create or replace trigger _3_gone after delete on crm.%I for each row execute function crm._gone(%s)', tab, args);
  execute format('create or replace trigger _4_emptied before truncate on crm.%I for each statement execute function crm._emptied(%s)', tab, args);
end $$;
-- Nobody but the CRM's own key gets in, on every table there is now. And not even that one gets at the keys for renewing.
create or replace function crm._rights() returns void language plpgsql set search_path = '' as $$
declare tab text;
begin
  for tab in select relname from pg_class where relnamespace = 'crm'::regnamespace and relkind = 'r' loop
    execute format('alter table crm.%I enable row level security', tab);
  end loop;
  revoke all on all tables in schema crm from public, anon, authenticated;
  revoke all on all sequences in schema crm from public, anon, authenticated;
  revoke all on all functions in schema crm from public, anon, authenticated;
  grant select, insert, update, delete, truncate on all tables in schema crm to service_role;
  grant usage, select on all sequences in schema crm to service_role;
  grant execute on all functions in schema crm to service_role;
  revoke all on crm._keys from service_role;
end $$;

-- Brings the tables to the list the CRM sends, and the records to what was laid aside. A new project gets everything in one go. For any other
-- it is called until it says "done": what does not fit into one call is left for the next, and any computer with the new version can finish it.
create or replace function crm.sync_upgrade(p jsonb) returns jsonb language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare m crm._meta; list jsonb; t jsonb; c jsonb; u jsonb; f jsonb; s crm._staged; tab text; pk text[]; cols text[]; pos bigint; k text; keep text[]; fresh boolean; started constant timestamptz := clock_timestamp();
begin
  perform pg_advisory_xact_lock(74610001);
  if p ->> 'data' is null then raise exception 'Update the CRM on this computer' using errcode = '55000'; end if;
  if (p ->> 'fresh')::boolean then
    if exists (select 1 from crm._tables) then return '{"done": false}'; end if;
  elsif not crm._mine(p) then return '{"lost": true}'; end if;
  select * into m from crm._meta;

  -- An even newer one got here first.
  if m.data > (p ->> 'data')::bigint then return '{"lost": true}'; end if;

  if m.work is null then
    if m.data = (p ->> 'data')::bigint and not coalesce((p ->> 'again')::boolean, false) then return '{"done": true}'; end if;
    -- Someone wrote something by hand after everything was read.
    if (p ->> 'seen')::bigint < (select case when is_called then last_value else 0 end from crm._rev) then return '{"again": true}'; end if;
    -- One from an earlier attempt, while only a part of the new one is here.
    if (p ->> 'parts')::int <> (select count(*) from crm._staged) then return '{"again": true}'; end if;
    for t in select * from jsonb_array_elements(p -> 'tables') loop
      tab := t ->> 'name';
      pk := array(select jsonb_array_elements_text(t -> 'pk'));
      if tab !~ '^[a-z][a-z0-9_]{0,50}$' then raise exception 'bad table name'; end if;
      if coalesce(p -> 'remake', '[]') ? tab then execute format('drop table if exists crm.%I cascade', tab); end if;
      fresh := to_regclass(format('crm.%I', tab)) is null;
      if fresh then execute format('create table crm.%I (_rev bigint not null, _at bigint not null, _by text not null)', tab); end if;
      for c in select * from jsonb_array_elements(t -> 'columns') loop
        if exists (select 1 from pg_attribute where attrelid = format('crm.%I', tab)::regclass and attname = c ->> 'name' and not attisdropped) then continue; end if;
        if c ->> 'name' !~ '^[a-z][a-z0-9_]{0,50}$' then raise exception 'bad column name'; end if;
        if crm._type(c ->> 'type') is null then raise exception 'bad column type'; end if;
        execute format('alter table crm.%I add column %I %s%s', tab, c ->> 'name', crm._type(c ->> 'type'), coalesce(' default ' || crm._default(c), ''));
      end loop;
      if fresh then
        execute format('alter table crm.%I add primary key (%s)', tab, (select string_agg(quote_ident(x), ', ') from unnest(pk) x));
        execute format('create index %I on crm.%I (_rev, _by)', tab || '_rev', tab);
      end if;
      perform crm._watch(tab, pk);
    end loop;
    -- While records change in several steps, a name can be taken for a moment, and a parent or a value can be missing. All of this comes back at the end.
    if exists (select 1 from crm._staged) then
      for tab, k in select a.attrelid::regclass::text, a.attname from pg_attribute a join crm._tables x on a.attrelid = format('crm.%I', x.name)::regclass where a.attnotnull and a.attnum > 0 and not a.attisdropped and not a.attname = any(x.pk)
        and (exists (select 1 from jsonb_array_elements(p -> 'tables') y, jsonb_array_elements(y -> 'columns') z where y ->> 'name' = x.name and z ->> 'name' = a.attname) or coalesce(p -> 'gone' -> 'columns', '[]') @> jsonb_build_array(jsonb_build_array(x.name, a.attname))) loop
        execute format('alter table %s alter column %I drop not null', tab, k);
      end loop;
      for tab, k in select conrelid::regclass::text, conname from pg_constraint where connamespace = 'crm'::regnamespace and conname ~ '_(once|of)$' order by contype loop execute format('alter table %s drop constraint %I', tab, k); end loop;
    end if;
    -- From here on there is only forward.
    update crm._meta set data = (p ->> 'data')::bigint, closing = null, closing_at = null, work = p - '{device,epoch,seen,parts}'::text[] where one returning * into m;
    update crm._holder set wanted_by = null where one;
    perform crm._rights();
  end if;
  list := m.work -> 'tables';

  -- Written as if the records had been like this all along: "_at" stays, so whatever somebody changed later still counts as later.
  perform set_config('crm.device', 'server', true);
  perform set_config('crm.at', '1', true);
  for s in select * from crm._staged order by n loop
    select array(select jsonb_array_elements_text(x -> 'pk')) into pk from jsonb_array_elements(list) x where x ->> 'name' = s.t;
    if s.rows is not null then
      cols := array(select jsonb_object_keys(s.rows -> 0) order by 1);
      execute format('delete from crm._deleted where tbl = %L and pk in (select %s from jsonb_populate_recordset(null::crm.%I, $1) r)', s.t, crm._key_of('r', pk), s.t) using s.rows;
      execute format('insert into crm.%1$I as c (%2$s, _at, _by) select %3$s, 1, ''server'' from jsonb_populate_recordset(null::crm.%1$I, $1) r on conflict (%4$s) do update set %5$s, _by = ''server'' where (%6$s) is distinct from (%7$s)', s.t,
        (select string_agg(quote_ident(x), ', ') from unnest(cols) x), (select string_agg(format('r.%I', x), ', ') from unnest(cols) x), (select string_agg(quote_ident(x), ', ') from unnest(pk) x),
        (select string_agg(format('%1$I = excluded.%1$I', x), ', ') from unnest(cols) x), (select string_agg(format('c.%I', x), ', ') from unnest(cols) x), (select string_agg(format('excluded.%I', x), ', ') from unnest(cols) x)) using s.rows;
    end if;
    if s.gone is not null then execute format('delete from crm.%1$I c using jsonb_populate_recordset(null::crm.%1$I, $1) r where %2$s', s.t, crm._same('c', 'r', pk)) using s.gone; end if;
    delete from crm._staged where n = s.n;
    if clock_timestamp() - started > make_interval(secs => coalesce((p ->> 'secs')::float, 15)) then return jsonb_build_object('left', (select count(*) from crm._staged)); end if;
  end loop;

  -- What this version no longer has. Only what the CRM made itself is ever on this list, never a column or table of yours.
  -- Under its new name, what was deleted before stays deleted.
  for tab, k in select x ->> 0, x ->> 1 from jsonb_array_elements(m.work -> 'gone' -> 'renamed') x loop update crm._deleted d set tbl = k where tbl = tab and not exists (select 1 from crm._deleted n where n.tbl = k and n.pk = d.pk); end loop;
  for tab in select jsonb_array_elements_text(m.work -> 'gone' -> 'tables') loop
    if tab !~ '^[a-z][a-z0-9_]{0,50}$' then raise exception 'bad table name'; end if;
    execute format('drop table if exists crm.%I cascade', tab);
    delete from crm._tables where name = tab;
    delete from crm._deleted where tbl = tab;
  end loop;
  for tab, k in select x ->> 0, x ->> 1 from jsonb_array_elements(m.work -> 'gone' -> 'columns') x loop
    if tab !~ '^[a-z]' or k !~ '^[a-z]' then raise exception 'bad column name'; end if;
    execute format('alter table if exists crm.%I drop column if exists %I cascade', tab, k);
  end loop;
  -- Everything below comes out the same for a table that was just made and for one that has been through every version.
  for t, pos in select * from jsonb_array_elements(list) with ordinality loop
    tab := t ->> 'name';
    pk := array(select jsonb_array_elements_text(t -> 'pk'));
    for c in select * from jsonb_array_elements(t -> 'columns') loop
      k := c ->> 'name';
      execute format('alter table crm.%I alter column %I %s', tab, k, coalesce('set default ' || crm._default(c), 'drop default'));
      if (c ->> 'notNull')::boolean and not (select attnotnull from pg_attribute where attrelid = format('crm.%I', tab)::regclass and attname = k) then
        execute format('update crm.%1$I set %2$I = %3$s where %2$I is null', tab, k, coalesce(crm._default(c), format('%L::%s', case c ->> 'type' when 'text' then '' when 'bool' then 'false' when 'json' then '{}' else '0' end, crm._type(c ->> 'type'))));
        execute format('alter table crm.%I alter column %I set not null', tab, k);
      elsif not (c ->> 'notNull')::boolean and not k = any(pk) then execute format('alter table crm.%I alter column %I drop not null', tab, k); end if;
      execute format('comment on column crm.%I.%I is %L', tab, k, case when (c ->> 'ms')::boolean then 'Time in milliseconds since 1970. For a date: to_timestamp(' || k || ' / 1000)' end);
    end loop;
    keep := '{}';
    for u in select * from jsonb_array_elements(t -> 'uniques') loop
      k := left(tab || '_' || (select string_agg(x, '_') from jsonb_array_elements_text(u) x), 55) || '_once';
      keep := keep || k;
      if not exists (select 1 from pg_constraint where conrelid = format('crm.%I', tab)::regclass and conname = k) then
        execute format('alter table crm.%I add constraint %I unique (%s) deferrable initially deferred', tab, k, (select string_agg(quote_ident(x), ', ') from jsonb_array_elements_text(u) x));
      end if;
    end loop;
    for f in select * from jsonb_array_elements(t -> 'parents') loop
      k := left(tab || '_' || (f ->> 'col'), 55) || '_of';
      keep := keep || k;
      -- Costs nothing to make again, and what it points to or does may have changed.
      execute format('alter table crm.%I drop constraint if exists %I', tab, k);
      execute format('alter table crm.%I add constraint %I foreign key (%I) references crm.%I (%I) on delete %s not valid', tab, k, f ->> 'col', f ->> 'table', f ->> 'key', case f ->> 'gone' when 'set null' then 'set null' else 'cascade' end);
      execute format('create index if not exists %I on crm.%I (%I)', k, tab, f ->> 'col');
    end loop;
    for k in select conname from pg_constraint where conrelid = format('crm.%I', tab)::regclass and conname ~ '_(once|of)$' and not conname = any(keep) loop execute format('alter table crm.%I drop constraint %I', tab, k); end loop;
    for k in select c2.relname from pg_index i join pg_class c2 on c2.oid = i.indexrelid where i.indrelid = format('crm.%I', tab)::regclass and c2.relname ~ '_of$' and not c2.relname = any(keep) loop execute format('drop index crm.%I', k); end loop;
    insert into crm._tables values (tab, pos, pk, t -> 'parents', t -> 'uniques', coalesce((t ->> 'quiet')::boolean, false))
      on conflict (name) do update set ord = excluded.ord, pk = excluded.pk, parents = excluded.parents, uniques = excluded.uniques, quiet = excluded.quiet;
  end loop;
  -- A copy of a database can come without its counter. Then the next number has to be higher than any that is taken.
  for tab in select name from crm._tables loop
    execute format('select max(_rev) from crm.%I', tab) into pos;
    if pos > (select last_value from crm._rev) then perform setval('crm._rev', pos); end if;
  end loop;
  perform crm._rights();
  update crm._meta set work = null, data = (m.work ->> 'data')::bigint where one;
  notify pgrst, 'reload schema';
  return '{"done": true}';
end $$;
-- Newer versions of the functions in here. It runs with more rights than the CRM's key has, so that key alone is not enough: it also takes a
-- second one that each computer made up when it was connected with a token. Only its checksum is in here, where no key can read or add one.
create or replace function crm.sync_renew(p jsonb) returns int language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
begin
  if not exists (select 1 from crm._keys where hash = encode(sha256(convert_to(p ->> 'secret', 'utf8')), 'hex')) then raise exception 'This key may not renew the functions' using errcode = '42501'; end if;
  execute p ->> 'sql';
  return (select version from crm._meta);
end $$;

create or replace function crm._keep(p_table text, p_lost jsonb, p_why text) returns void language plpgsql set search_path = '' as $$
begin
  insert into crm.sync_conflicts (id, tbl, row_id, lost, why, created_at, _at, _by)
    select gen_random_uuid()::text, t.name, crm._key(r, t.pk), r - '{_rev,_at,_by}'::text[], p_why, crm._now(), crm._now(), 'server'
    from crm._tables t, jsonb_array_elements(coalesce(p_lost, '[]')) r where t.name = p_table and not t.quiet;
end $$;

-- Takes a batch of changes, all of it or nothing. "base" is the last number this computer has read, so anything newer from someone else is a conflict: the later change wins.
create or replace function crm.sync_push(p jsonb) returns jsonb language plpgsql set search_path = '' set statement_timeout = '60s' as $$
declare
  me constant text := p ->> 'device'; base constant bigint := (p ->> 'base')::bigint;
  g jsonb; u jsonb; f jsonb; tab crm._tables; found jsonb; behind jsonb := '[]'; waits jsonb := '[]'; same jsonb := '[]';
  data jsonb; batch jsonb; ucols text[]; cols text[]; list text; newlist text; oldlist text; skip text[]; lost jsonb; now_ text; gone_ text;
begin
  perform pg_advisory_xact_lock(74610001);
  same := crm._gate(p);
  if same is not null then return same; end if;
  same := '[]';
  perform set_config('crm.device', me, true);

  -- Made in two places under the same name. Nothing is saved until the CRM has made one of them.
  for g in select * from jsonb_array_elements(p -> 'put') loop
    select * into strict tab from crm._tables where name = g ->> 't';
    for u in select * from jsonb_array_elements(tab.uniques) loop
      ucols := array(select jsonb_array_elements_text(u));
      select coalesce(jsonb_agg(r), '[]') into batch from jsonb_array_elements((p -> 'put') || (p -> 'drop')) x, jsonb_array_elements(x -> 'rows') r where x ->> 't' = tab.name;
      execute format('select jsonb_agg(jsonb_build_object(''t'', %1$L, ''pk'', %2$s, ''row'', to_jsonb(c) - ''{_rev,_at,_by}''::text[])) from jsonb_populate_recordset(null::crm.%3$I, $1) r join crm.%3$I c on %4$s
        where not (%5$s) and not exists (select 1 from jsonb_populate_recordset(null::crm.%3$I, $2) b where %6$s)',
        tab.name, crm._key_of('r', tab.pk), tab.name, crm._same('c', 'r', ucols), crm._same('c', 'r', tab.pk), crm._same('b', 'c', tab.pk)) into found using g -> 'rows', batch;
      same := same || coalesce(found, '[]');
    end loop;
  end loop;
  if same <> '[]' then return jsonb_build_object('same', same, 'now', crm._now()); end if;

  for g in select * from jsonb_array_elements(p -> 'put') loop
    select * into strict tab from crm._tables where name = g ->> 't';
    data := g -> 'rows';
    cols := array(select jsonb_object_keys(data -> 0) except select unnest('{_at}'::text[]) order by 1);
    select string_agg(quote_ident(c), ', '), string_agg(format('r.%I', c), ', '), string_agg(format('c.%I', c), ', ') into list, newlist, oldlist from unnest(cols) c;

    -- Looked up one by one through the key. Left to itself, Postgres may walk through a whole table for every record.
    now_ := format('jsonb_populate_recordset(null::crm.%1$I, $1) r cross join lateral (select * from crm.%1$I c where %2$s offset 0) c', tab.name, crm._same('c', 'r', tab.pk));
    gone_ := format('jsonb_populate_recordset(null::crm.%1$I, $1) r cross join lateral (select d.*, d.ctid tid from crm._deleted d where d.pk = %2$s and d.tbl = %3$L offset 0) d', tab.name, crm._key_of('r', tab.pk), tab.name);
    -- Changed or deleted by someone else since this computer last looked, and later than this change.
    execute format('with n as (
        select %1$s k, to_jsonb(r) j, (%2$s) is distinct from (%3$s) differs from %4$s where c._rev > $2 and c._by <> $3 and c._at > r._at
        union all select d.pk, to_jsonb(r), true from %5$s where d._rev > $2 and d._by <> $3 and d._at > r._at)
      select coalesce(array_agg(k), ''{}''), jsonb_agg(j) filter (where differs) from n', crm._key_of('r', tab.pk), oldlist, newlist, now_, gone_) into skip, lost using data, base, me;
    perform crm._keep(tab.name, lost, 'newer');
    behind := behind || (select coalesce(jsonb_agg(jsonb_build_object('t', tab.name, 'pk', k)), '[]') from unnest(skip) k);
    -- Changed by someone else too, but this one is later.
    execute format('select jsonb_agg(to_jsonb(c)) from %1$s where c._rev > $2 and c._by not in ($3, ''server'') and c._at <= r._at and (%2$s) is distinct from (%3$s)', now_, oldlist, newlist) into lost using data, base, me;
    perform crm._keep(tab.name, lost, 'newer');

    -- What it belongs to is not there: deleted by someone else, or on its way.
    for f in select * from jsonb_array_elements(tab.parents) loop
      if f ->> 'gone' = 'set null' then
        execute format('select jsonb_agg(case when exists (select 1 from crm._deleted d where d.tbl = %2$L and d.pk = r ->> %1$L) then jsonb_set(r, array[%1$L], ''null'') else r end) from jsonb_array_elements($1) r', f ->> 'col', f ->> 'table') into data using data;
      end if;
      execute format('select coalesce(array_agg(k), ''{}''), jsonb_agg(j) filter (where gone) from (select %1$s k, to_jsonb(r) j, exists (select 1 from crm._deleted d where d.tbl = %4$L and d.pk = r.%2$I) gone
        from jsonb_populate_recordset(null::crm.%3$I, $1) r where r.%2$I is not null and not (%1$s = any($2)) and not exists (select 1 from crm.%4$I x where x.%5$I = r.%2$I)) q',
        crm._key_of('r', tab.pk), f ->> 'col', tab.name, f ->> 'table', f ->> 'key') into ucols, lost using data, skip;
      perform crm._keep(tab.name, lost, 'parent');
      waits := waits || (select coalesce(jsonb_agg(jsonb_build_object('t', tab.name, 'pk', k)), '[]') from unnest(ucols) k);
      skip := skip || ucols;
    end loop;

    execute format('delete from crm._deleted where tbl = %3$L and pk = any(array(select %2$s from jsonb_populate_recordset(null::crm.%1$I, $1) r where not (%2$s = any($2))))', tab.name, crm._key_of('r', tab.pk), tab.name) using data, skip;
    execute format('insert into crm.%1$I as c (%2$s, _at, _by) select %3$s, r._at, $3 from jsonb_populate_recordset(null::crm.%1$I, $1) r where not (%4$s = any($2)) on conflict (%5$s) do update set %6$s where (%7$s) is distinct from (%8$s)',
      tab.name, list, newlist, crm._key_of('r', tab.pk), (select string_agg(quote_ident(x), ', ') from unnest(tab.pk) x),
      (select string_agg(format('%1$I = excluded.%1$I', x), ', ') from unnest(cols || '{_at,_by}') x), oldlist, (select string_agg(format('excluded.%I', x), ', ') from unnest(cols) x)) using data, skip, me;
  end loop;

  for g in select * from jsonb_array_elements(p -> 'drop') loop
    select * into strict tab from crm._tables where name = g ->> 't';
    data := g -> 'rows';
    now_ := format('jsonb_populate_recordset(null::crm.%1$I, $1) r cross join lateral (select * from crm.%1$I c where %2$s offset 0) c', tab.name, crm._same('c', 'r', tab.pk));
    gone_ := format('jsonb_populate_recordset(null::crm.%1$I, $1) r cross join lateral (select d.*, d.ctid tid from crm._deleted d where d.pk = %2$s and d.tbl = %3$L offset 0) d', tab.name, crm._key_of('r', tab.pk), tab.name);
    execute format('select coalesce(array_agg(%1$s) filter (where c._at > r._at), ''{}''), jsonb_agg(to_jsonb(c)) filter (where c._at <= r._at and c._by <> ''server'') from %2$s where c._rev > $2 and c._by <> $3', crm._key_of('r', tab.pk), now_) into skip, lost using data, base, me;
    perform crm._keep(tab.name, lost, 'newer');
    behind := behind || (select coalesce(jsonb_agg(jsonb_build_object('t', tab.name, 'pk', k)), '[]') from unnest(skip) k);
    perform set_config('crm.at', (select max((r ->> '_at')::bigint)::text from jsonb_array_elements(data) r), true);
    execute format('delete from crm.%1$I c using jsonb_populate_recordset(null::crm.%1$I, $1) r where %2$s and not (%3$s = any($2))', tab.name, crm._same('c', 'r', tab.pk), crm._key_of('r', tab.pk)) using data, skip;
    execute format('update crm._deleted o set _at = x.at from (select d.tid, r._at at from %s where d._by = $2) x where o.ctid = x.tid', gone_) using data, me;
  end loop;
  set constraints all immediate;
  update crm._devices set push_no = greatest(push_no, (p ->> 'no')::bigint), seen_at = now() where id = me;
  return jsonb_build_object('behind', behind, 'waits', waits, 'now', crm._now());
end $$;

-- Who does the work. The one that does it says so every few seconds. Another one may take over when it asks nicely, or when nothing was heard for minutes.
create or replace function crm._beat(p jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare me constant text := p ->> 'device'; say constant text := p ->> 'say'; h crm._holder; d crm._devices; mine crm._devices; quiet interval; unsure boolean;
  -- One that was not seen for a month is not coming back.
  others constant bigint := (select count(*) from crm._devices where id <> me and seen_at > now() - interval '30 days');
begin
  -- What it says itself counts, because an answer can get lost on the way. Being told that nobody else is here counts at once.
  insert into crm._devices (id, name, reach, data, alone) values (me, left(p ->> 'name', 200), p -> 'reach', (p ->> 'data')::bigint, (p ->> 'alone')::boolean or others = 0)
    on conflict (id) do update set name = excluded.name, reach = excluded.reach, data = excluded.data, alone = excluded.alone, seen_at = clock_timestamp() returning * into mine;
  select * into h from crm._holder for update;
  quiet := clock_timestamp() - coalesce(h.beat_at, '-infinity');
  if h.device is not null and not exists (select 1 from crm._devices where id = h.device) then h.device := null; end if;
  -- Whether the one that has the work may not know that there is another one. The version before only shows it by the time.
  unsure := (select coalesce(alone, false) or h.beat_at < mine.joined_at from crm._devices where id = h.device);
  if say = 'give' and h.device = me then h.device := h.wanted_by; h.wanted_by := null;
  elsif say = 'take' and h.device is distinct from me then
    if h.device is null or quiet > interval '3 minutes' then h.device := me; h.wanted_by := null; else h.wanted_by := me; end if;
  elsif h.device is null and say in ('take', 'spare', 'hold') then h.device := me; h.wanted_by := null;
  -- By itself only when the other one knew there was somebody to take over. Without that it may still be working, just not reaching Supabase.
  elsif say = 'spare' and h.device <> me and quiet > interval '5 minutes' and not unsure then h.device := me; h.wanted_by := null;
  elsif say = 'look' and h.wanted_by = me then h.wanted_by := null;
  end if;
  if h.device = me then h.beat_at := clock_timestamp(); if h.wanted_by = me then h.wanted_by := null; end if; end if;
  if h.device is null then h.beat_at := null; end if;
  update crm._holder set device = h.device, beat_at = h.beat_at, wanted_by = h.wanted_by where one;
  select * into d from crm._devices where id = h.device;
  return jsonb_build_object('mine', coalesce(h.device = me, false), 'pushNo', mine.push_no,
    'holder', case when d.id is not null then jsonb_build_object('id', d.id, 'name', d.name, 'reach', d.reach, 'data', d.data, 'quietMs', (extract(epoch from clock_timestamp() - h.beat_at) * 1000)::bigint, 'unsure', coalesce(unsure, false) and h.device <> me) end,
    'wanted', (select jsonb_build_object('id', id, 'name', name) from crm._devices where id = h.wanted_by),
    -- The newest version that was in here lately, so an older computer hears that it is waited for.
    'newest', (select max(data) from crm._devices where seen_at > now() - interval '1 hour'),
    'others', others);
end $$;

-- One page of what changed after a number, oldest first. "me": leaves out what this computer wrote itself.
create or replace function crm._page(after_ bigint, most int, me text, room bigint) returns jsonb language plpgsql volatile set search_path = '' as $$
declare head bigint; upto bigint; ids text; full_ text; items jsonb := '[]'; last_ bigint; n int; full_page constant int := most;
begin
  -- Waits for whoever is writing right now, so every number up to the last one is there to be read.
  perform pg_advisory_xact_lock_shared(74610001);
  select case when is_called then last_value else 0 end into head from crm._rev;
  if head > after_ then
    select string_agg(format('(select _rev r from crm.%I where _rev > $1 and _by <> $2 order by _rev limit $3)', name), ' union all ') into ids from crm._tables;
    execute format('select max(r), count(*) from (select r from (%s union all (select _rev from crm._deleted where _rev > $1 and _by <> $2 order by _rev limit $3)) a order by r limit $3) b', ids) into upto, n using after_, me, most;
    if n > 0 then
      select string_agg(format('select %L t, c._rev r, null::text gone, to_jsonb(c) - ''{_rev,_at,_by}''::text[] j from crm.%I c where c._rev > $1 and c._rev <= $2 and c._by <> $3', name, name), ' union all ') into full_ from crm._tables;
      execute format('select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(''t'', t, ''gone'', gone)) || case when j is null then ''{}''::jsonb else jsonb_build_object(''row'', j) end order by r), ''[]''), max(r), count(*) from (
          select *, sum(octet_length(j::text)) over (order by r) size, row_number() over (order by r) i from (%s union all select tbl, _rev, pk, null from crm._deleted where _rev > $1 and _rev <= $2 and _by <> $3) a) b where i = 1 or size is null or size <= $4', full_)
        into items, last_, most using after_, upto, me, room;
      -- Cut short by its size, or there may be more behind it.
      if most < n or n >= full_page then return jsonb_build_object('rows', items, 'next', last_, 'more', true); end if;
    end if;
  end if;
  return jsonb_build_object('rows', items, 'next', head, 'more', false);
end $$;
-- Everything others changed after the last number this computer has read, a page at a time. The beat goes along even when nothing may move,
-- because the work has to be handed over before an update can start.
create or replace function crm.sync_pull(p jsonb) returns jsonb language plpgsql volatile set search_path = '' set statement_timeout = '60s' as $$
declare gate jsonb := crm._gate(p); beat jsonb; page jsonb;
begin
  if gate ? 'epoch' or gate ? 'newer' then return gate; end if;
  beat := crm._beat(p);
  if gate is not null then return gate || jsonb_build_object('beat', beat); end if;
  -- After an update a computer reads everything once more, also what it wrote itself: there may be more in those records than it knew.
  page := crm._page((p ->> 'after')::bigint, (p ->> 'limit')::int, case when (p ->> 'all')::boolean then '' else p ->> 'device' end, coalesce((p ->> 'bytes')::bigint, 4000000));
  -- An update may have gone through while this one stood in line. Then what was read is not for a computer of the version before.
  gate := crm._gate(p);
  if gate is not null then return gate || case when gate ? 'epoch' or gate ? 'newer' then '{}'::jsonb else jsonb_build_object('beat', beat) end; end if;
  return page || jsonb_build_object('beat', beat, 'now', crm._now(), 'version', (select version from crm._meta), 'tables', (select count(*) from crm._tables));
end $$;

-- What is in here, for whoever is about to connect.
create or replace function crm.sync_about() returns jsonb language plpgsql set search_path = '' as $$
declare people bigint := 0; total bigint := 0; n bigint; tab text;
begin
  for tab in select name from crm._tables where to_regclass(format('crm.%I', name)) is not null loop
    execute format('select count(*) from crm.%I', tab) into n;
    total := total + n;
    if tab = 'contacts' then people := n; end if;
  end loop;
  return jsonb_build_object('epoch', (select epoch from crm._meta), 'version', (select version from crm._meta), 'data', (select data from crm._meta), 'updating', (select work is not null from crm._meta), 'tables', (select count(*) from crm._tables), 'people', people, 'rows', total,
    'computers', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'seenAt', (extract(epoch from seen_at) * 1000)::bigint) order by seen_at desc), '[]') from crm._devices));
end $$;
-- Empties everything of the CRM, before another computer's data takes its place. Other computers notice by the new epoch and stop.
create or replace function crm.sync_reset(p jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare list text;
begin
  perform pg_advisory_xact_lock(74610001);
  if (select data from crm._meta) > coalesce((p ->> 'data')::bigint, 0) then raise exception 'crm_newer'; end if;
  perform set_config('crm.reset', 'on', true);
  select string_agg(format('crm.%I', name), ', ') into list from crm._tables;
  if list is not null then execute 'truncate ' || list; end if;
  -- What an update had laid aside belongs to the records that just went. The update of the tables still has to be finished.
  truncate crm._deleted, crm._devices, crm._staged;
  update crm._holder set device = null, beat_at = null, wanted_by = null where one;
  update crm._meta set epoch = gen_random_uuid(), complete = null where one;
  return (select jsonb_build_object('epoch', epoch) from crm._meta);
end $$;
-- The note above. It is only ever replaced by whoever read the last one, so of two copies that both think they are the CRM, one finds out here.
-- Asked before every message, so somebody who knows the number of the last one gets no more than that.
create or replace function crm.sync_online(p jsonb) returns jsonb language sql stable set search_path = '' as $$ select jsonb_build_object('n', n, 'value', case when n = (p ->> 'n')::bigint then null else value end) from crm._online $$;
create or replace function crm.sync_online_swap(p jsonb) returns boolean language plpgsql set search_path = '' as $$
declare was constant bigint := (p ->> 'n')::bigint;
begin
  if was = 0 then insert into crm._online (n, value) values (1, p ->> 'value') on conflict do nothing;
  else update crm._online set n = was + 1, value = p ->> 'value', at = now() where one and n = was; end if;
  return found;
end $$;
create or replace function crm.sync_online_end(p jsonb) returns void language sql volatile set search_path = '' as $$ delete from crm._online where one $$;
create or replace function crm.sync_leave(p jsonb) returns void language sql volatile security definer set search_path = '' as $$
  update crm._holder set device = null, beat_at = null where device = p ->> 'device';
  delete from crm._devices where id = p ->> 'device';
  delete from crm._keys where hash = encode(sha256(convert_to(p ->> 'secret', 'utf8')), 'hex');
$$;

create or replace function crm._ours(place text) returns boolean language sql stable set search_path = '' as $$
  select case when exists (select 1 from pg_namespace x, pg_namespace mine where x.nspname = place and place ~ '^crm_[a-z0-9]{8}$' and mine.nspname = 'crm' and x.nspowner = mine.nspowner and has_schema_privilege(x.oid, 'usage'))
    then to_regclass(place || '._meta') is not null else false end
$$;
create or replace function crm.sync_in(p jsonb) returns jsonb language plpgsql set search_path = '' set statement_timeout = '60s' as $$
declare place constant text := 'crm_' || (p ->> 'workspace'); given int; nothing boolean; said jsonb;
begin
  if not crm._ours(place) then raise exception 'There is no such workspace here' using errcode = '42P01'; end if;
  select pronargs, prorettype = 'void'::regtype into given, nothing from pg_proc where pronamespace = to_regnamespace(place) and proname = p ->> 'name' and proname ~ '^sync_' and proname <> 'sync_in';
  if not found then raise exception 'There is no such function here' using errcode = '42883'; end if;
  if nothing then execute format('select %I.%I($1)', place, p ->> 'name') using p -> 'p'; return null; end if;
  execute format('select to_jsonb(%I.%I(%s))', place, p ->> 'name', case when given > 0 then '$1' else '' end) into said using p -> 'p';
  return said;
end $$;
create or replace function crm.sync_workspaces(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare place text; one jsonb; list jsonb := '[]';
begin
  for place in select nspname from pg_namespace where crm._ours(nspname) order by nspname loop
    if to_regclass(place || '.settings') is null then continue; end if;
    execute format('select jsonb_build_object(''id'', %L, ''name'', value ->> ''businessName'') from %2$I.settings where key = ''account'' and (select complete from %2$I._meta)', right(place, 8), place) into one;
    if one is not null then list := list || one; end if;
  end loop;
  return list;
end $$;
create or replace function crm.sync_complete(p jsonb) returns void language sql volatile set search_path = '' as $$ update crm._meta set complete = true where one $$;
create or replace function crm.sync_rows(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare list jsonb;
begin
  execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]'') from crm.%I t where to_jsonb(t) @> $1', p ->> 'table') into list using coalesce(p -> 'like', '{}');
  return list;
end $$;

-- Functions of older versions that are not needed any more, and the triggers as they are now.
do $$ declare f text; begin
  for f in select oid::regprocedure::text from pg_proc where pronamespace = 'crm'::regnamespace and proname ~ '^(_|sync_)' and not proname = any('{/*FUNCTIONS*/}') loop execute format('drop function %s cascade', f); end loop;
end $$;
-- One that was deleted by hand is made again the next time the tables are looked after.
delete from crm._tables where to_regclass(format('crm.%I', name)) is null;
select crm._watch(name, pk) from crm._tables;
select crm._rights();
update crm._meta set version = /*VERSION*/0 where one;
