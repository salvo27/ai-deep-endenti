-- Test del database: permessi, 2FA, storico, conflitti, registro di sicurezza, questionari e link pubblico.
-- Tutto succede in un progetto, la squadra di prova creata qui sotto (test.p()): i test sull'isolamento tra progetti
-- stanno in supabase/tests/database.
-- Utenti di prova: a = admin, b = membro, c = advisor, d = estraneo (account senza ruolo nel progetto).

\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
\o /dev/null

create schema test;
grant usage on schema test to authenticated, anon;

create function test.login(p_user text, p_aal text default 'aal2')
returns void
language sql
as $$
  select set_config(
    'request.jwt.claims',
    json_build_object('sub', '00000000-0000-0000-0000-00000000000' || p_user, 'aal', p_aal, 'role', 'authenticated')::text,
    false
  );
$$;

create function test.uid(p_user text)
returns uuid
language sql
immutable
as $$ select ('00000000-0000-0000-0000-00000000000' || p_user)::uuid $$;

-- Con p_state controlla anche il SQLSTATE: gli errori del database sono codici con il loro SQLSTATE (docs/PROGETTI.md, «Errori»).
create function test.expect_error(p_sql text, p_like text, p_state text default null)
returns void
language plpgsql
as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm not ilike '%' || p_like || '%' or (p_state is not null and sqlstate is distinct from p_state) then
      raise exception 'Errore inatteso per [%]: % % (atteso: % %)', p_sql, sqlstate, sqlerrm, coalesce(p_state, ''), p_like;
    end if;
    return;
  end;
  raise exception 'Nessun errore per [%], atteso: %', p_sql, p_like;
end
$$;

-- Il progetto della squadra di prova, scelto una volta sola più sotto.
create function test.p()
returns uuid
language sql
stable
as $$ select current_setting('test.project')::uuid $$;

-- Per le ore lavorate «oggi» è quello di Roma, come nel database, qualunque fuso abbia la sessione.
create function test.today()
returns date
language sql
stable
as $$ select (now() at time zone 'Europe/Rome')::date $$;

create function test.this_monday()
returns date
language sql
stable
as $$ select test.today() - extract(isodow from test.today())::int + 1 $$;

-- Una settimana di ore con una riga dalle 9 alle 10 per ogni giorno dato.
create function test.timesheet_days(p_week date, p_days text[])
returns jsonb
language sql
stable
as $$
  select jsonb_build_object('week', p_week::text, 'entries', coalesce((
    select jsonb_agg(jsonb_build_object('id', 'r' || n, 'day', d, 'start', 540, 'end', 600, 'area', 'prodotto') order by n)
    from unnest(p_days) with ordinality as t (d, n)
  ), '[]'::jsonb))
$$;

-- Scrive le ore di chi è entrato (salva se la settimana c'è già, altrimenti la crea) e annulla: dà 'accettate' o il messaggio d'errore.
create function test.timesheet_try(p_data jsonb)
returns text
language plpgsql
as $$
declare
  v_item public.items;
  v_res jsonb;
  v_msg text;
begin
  select * into v_item from public.items
   where kind = 'timesheet' and created_by = auth.uid() and data ->> 'week' = p_data ->> 'week';
  begin
    if v_item.id is null then
      perform public.create_item(test.p(), 'timesheet', 'Ore lavorate', null, p_data);
      v_msg := 'accettate';
    else
      v_res := public.save_item(v_item.id, v_item.version, 'Ore lavorate', null, p_data);
      v_msg := case when v_res ->> 'status' = 'ok' then 'accettate' else 'stato ' || (v_res ->> 'status') end;
    end if;
    raise exception 'annulla';
  exception when others then
    v_msg := coalesce(v_msg, sqlerrm);
  end;
  return v_msg;
end
$$;

grant execute on all functions in schema test to authenticated, anon;

-- Dal SQL Editor, come all'installazione: il progetto nasce con la sua chat Generale.
with p as (insert into public.projects (name) values ('Squadra di prova') returning id)
select set_config('test.project', (select id::text from p), false);
select public.add_member(test.p(), 'admin@test.it', 'Admin', 'admin');
select public.add_member(test.p(), 'membro@test.it', 'Membro', 'member');
select public.add_member(test.p(), 'advisor@test.it', 'Advisor', 'advisor');

\echo 'ok - tutte le tabelle pubbliche hanno la RLS attiva'
do $$
begin
  assert not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
  ), 'Una tabella pubblica non ha la RLS';
end
$$;

\echo 'ok - lo schema rifiuta una tabella senza RLS'
create table public.senza_rls (id int);
do $$
begin
  perform test.expect_error($sql$
    do $inner$
    declare t text;
    begin
      for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity loop
        raise exception 'rls_disabled' using errcode = 'P0001', detail = 'public.' || t;
      end loop;
    end $inner$
  $sql$, 'rls_disabled', 'P0001');
end
$$;
drop table public.senza_rls;

set role anon;

\echo 'ok - le funzioni dei trigger non sono chiamabili dall''esterno'
do $$
declare
  f text;
begin
  foreach f in array array[
    'items_before_write', 'items_after_write', 'comments_before_write', 'members_before_update', 'members_audit',
    'members_before_delete', 'profiles_before_update', 'projects_after_insert', 'chats_before_write', 'chat_messages_before_write',
    'survey_rows_before_write'
  ] loop
    assert not has_function_privilege('authenticated', format('public.%I()', f), 'execute'), f || ' eseguibile da authenticated';
    assert not has_function_privilege('anon', format('public.%I()', f), 'execute'), f || ' eseguibile da anon';
  end loop;
end
$$;

\echo 'ok - anon non legge e non scrive nulla'
do $$
begin
  perform test.expect_error('select count(*) from public.items', 'permission denied');
  perform test.expect_error('select count(*) from public.members', 'permission denied');
  perform test.expect_error('select count(*) from public.revisions', 'permission denied');
  perform test.expect_error($q$select public.create_item(test.p(), 'idea', 'x', 'nuova', '{}')$q$, 'permission denied');
  perform test.expect_error($q$select public.add_member(test.p(), 'x@test.it', 'X')$q$, 'permission denied');
  perform test.expect_error('select count(*) from public.projects', 'permission denied');
  perform test.expect_error('select count(*) from public.profiles', 'permission denied');
  perform test.expect_error('select count(*) from public.platform_admins', 'permission denied');
end
$$;

\echo 'ok - anon esegue solo le quattro funzioni del link pubblico dei questionari e non ha permessi su tabelle e sequenze'
do $$
begin
  assert (
    select array_agg(p.proname::text order by p.proname)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
  ) = array['public_survey', 'public_survey_preview', 'submit_survey', 'survey_event'], 'anon esegue altre funzioni';
  assert not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and (
      (c.relkind in ('r', 'v', 'm', 'p') and has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger'))
      or (c.relkind = 'S' and has_sequence_privilege('anon', c.oid, 'usage, select, update'))
    )
  ), 'anon ha permessi su tabelle o sequenze';
  perform test.expect_error('select count(*) from public.survey_responses', 'permission denied');
  perform test.expect_error('select count(*) from public.survey_events', 'permission denied');
  perform test.expect_error('select count(*) from public.survey_limits', 'permission denied');
  perform test.expect_error('select count(*) from public.survey_salts', 'permission denied');
  perform test.expect_error('select count(*) from public.survey_counts', 'permission denied');
  perform test.expect_error($q$insert into public.survey_counts (survey_id, responses) values (gen_random_uuid(), 0)$q$, 'permission denied');
  perform test.expect_error('update public.survey_counts set responses = 0', 'permission denied');
  perform test.expect_error('delete from public.survey_counts', 'permission denied');
  perform test.expect_error('select count(*) from public.survey_event_counts', 'permission denied');
  perform test.expect_error($q$insert into public.survey_event_counts (survey_id, events) values (gen_random_uuid(), 0)$q$, 'permission denied');
  perform test.expect_error('update public.survey_event_counts set events = 0', 'permission denied');
  perform test.expect_error('delete from public.survey_event_counts', 'permission denied');
  perform test.expect_error('select count(*) from public.member_activity', 'permission denied');
  perform test.expect_error($q$insert into public.survey_responses (survey_id, answers) values (gen_random_uuid(), '{}')$q$, 'permission denied');
  perform test.expect_error('select public.survey_funnel(gen_random_uuid())', 'permission denied');
  perform test.expect_error('select public.delete_survey_responses(gen_random_uuid())', 'permission denied');
  perform test.expect_error('select public.survey_client(gen_random_uuid())', 'permission denied');
  perform test.expect_error($q$select public.survey_public_questions('{}')$q$, 'permission denied');
  perform test.expect_error($q$select * from public.survey_by_token('TokenCheNonEsiste00000')$q$, 'permission denied');
  perform test.expect_error('select public.touch_activity()', 'permission denied');
end
$$;

\echo 'ok - anon non esegue il controllo degli impegni, tolto anche a public e lasciato ad authenticated'
do $$
begin
  perform test.expect_error($q$select public.availability_busy_ok('{}')$q$, 'permission denied');
  assert not has_function_privilege('anon', 'public.availability_busy_ok(jsonb)', 'execute'), 'anon esegue availability_busy_ok';
  assert has_function_privilege('authenticated', 'public.availability_busy_ok(jsonb)', 'execute'), 'authenticated non esegue availability_busy_ok';
  assert (
    select p.proacl is not null and not exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0)
    from pg_proc p where p.oid = 'public.availability_busy_ok(jsonb)'::regprocedure
  ), 'public esegue availability_busy_ok';
end
$$;

reset role;
set role authenticated;

\echo 'ok - senza 2FA un membro non vede e non scrive nulla'
select test.login('a', 'aal1');
do $$
begin
  assert (select count(*) from public.members) = 0, 'members visibili senza 2FA';
  assert (select count(*) from public.members_overview(test.p())) = 0, 'overview visibile senza 2FA';
  perform test.expect_error($q$select public.create_item(test.p(), 'idea', 'x', 'nuova', '{}')$q$, 'row-level security');
  -- Prima my_role ignorava la 2FA; il contratto dei progetti (docs/PROGETTI.md) la chiede a tutto: senza, nessun ruolo.
  assert public.my_role(test.p()) is null, 'my_role risponde senza 2FA';
  assert not public.can_read(test.p()), 'can_read senza 2FA';
end
$$;

\echo 'ok - un estraneo con 2FA non vede e non scrive nulla'
select test.login('d');
do $$
begin
  assert public.my_role(test.p()) is null, 'un estraneo non ha ruolo';
  assert (select count(*) from public.members) = 0, 'estraneo vede i membri';
  perform test.expect_error($q$select public.create_item(test.p(), 'idea', 'x', 'nuova', '{}')$q$, 'row-level security');
  -- Le funzioni nuove rispondono con un codice (docs/PROGETTI.md, «Errori»), non con una frase.
  perform test.expect_error($q$select public.add_member(test.p(), 'membro@test.it', 'X', 'admin')$q$, 'not_allowed', '42501');
end
$$;

\echo 'ok - con 2FA un membro crea un idea e nasce la prima revisione'
select test.login('a');
select set_config('test.idea', (public.create_item(test.p(), 'idea', 'Idea alfa', 'nuova', '{"pitch":"uno","problem":"p1"}', null, 'prima versione')).id::text, false);
do $$
declare
  r public.revisions;
begin
  select * into r from public.revisions where item_id = current_setting('test.idea')::uuid;
  assert r.version = 1 and r.op = 'create', 'prima revisione errata';
  assert r.message = 'prima versione', 'messaggio non salvato';
  assert r.author_id = test.uid('a'), 'autore errato';
  assert (select created_by from public.items where id = r.item_id) = test.uid('a'), 'created_by non forzato';
end
$$;

\echo 'ok - i dati inviati dal client non possono falsificare autore e versione'
do $$
declare
  i public.items;
begin
  insert into public.items (project_id, kind, title, status, data, version, created_by, created_at)
  values (test.p(), 'idea', 'Falsa', 'nuova', '{}', 77, test.uid('c'), '2000-01-01')
  returning * into i;
  assert i.version = 1 and i.created_by = test.uid('a') and i.created_at > '2020-01-01', 'campi protetti accettati';
end
$$;

\echo 'ok - stati, titoli e collegamenti non validi vengono rifiutati'
do $$
begin
  perform test.expect_error($q$select public.create_item(test.p(), 'idea', 'x', 'inventato', '{}')$q$, 'invalid_status', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'canvas', 'x', 'nuova', '{}', current_setting('test.idea')::uuid)$q$, 'invalid_status', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'idea', '   ', 'nuova', '{}')$q$, 'title_required', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'experiment', 'Esp', 'pianificato', '{}')$q$, 'idea_required', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'decision', 'Dec', 'presa', '{}', current_setting('test.idea')::uuid)$q$, 'idea_not_allowed', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'idea', 'x', 'nuova', '[1,2]')$q$, 'check constraint');
  perform test.expect_error($q$select public.create_item(test.p(), 'idea', repeat('x', 201), 'nuova', '{}')$q$, 'check constraint');
  perform test.expect_error($q$select public.create_item(test.p(), 'boh', 'x', null, '{}')$q$, 'invalid_status', '22023');
end
$$;

\echo 'ok - idea_id deve indicare un idea'
do $$
declare
  v_canvas uuid;
begin
  v_canvas := (public.create_item(test.p(), 'canvas', 'Canvas', null, '{}', current_setting('test.idea')::uuid)).id;
  perform test.expect_error(format($q$select public.create_item(test.p(), 'canvas', 'C2', null, '{}', %L)$q$, v_canvas), 'idea_not_found', 'P0002');
end
$$;

\echo 'ok - i nuovi tipi rispettano stati, idea e unicità'
do $$
declare
  v_equity uuid;
  res jsonb;
begin
  perform public.create_item(test.p(), 'persona', 'Persona', null, '{}', current_setting('test.idea')::uuid);
  perform public.create_item(test.p(), 'contact', 'Chi sentire', 'da_contattare', '{}', current_setting('test.idea')::uuid);
  perform public.create_item(test.p(), 'competitors', 'Concorrenti', null, '{"rivals":[{"id":"c-a","name":"A","type":"diretto"}]}', current_setting('test.idea')::uuid);
  perform test.expect_error($q$select public.create_item(test.p(), 'contact', 'x', 'sentita', '{}', current_setting('test.idea')::uuid)$q$, 'invalid_status', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'market', 'Mercato', null, '{}')$q$, 'idea_required', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'vpc', '  ', null, '{}', current_setting('test.idea')::uuid)$q$, 'title_required', '22023');
  perform public.create_item(test.p(), 'teamcanvas', 'Team Canvas', null, '{}');
  perform test.expect_error($q$select public.create_item(test.p(), 'teamcanvas', 'Secondo', null, '{}')$q$, 'items_singleton_idx');
  perform test.expect_error($q$select public.create_item(test.p(), 'equity', 'Quote', null, '{}', current_setting('test.idea')::uuid)$q$, 'idea_not_allowed', '22023');
  v_equity := (public.create_item(test.p(), 'equity', 'Quote', null, '{}')).id;
  res := public.delete_item(v_equity, 1, null);
  assert res ->> 'status' <> 'ok', 'le quote non si archiviano';
end
$$;

-- Questionari. Link di prova: aperto (poi rinnovato), secondo (senza domande obbligatorie), terzo (chiuso).
reset role;
create function test.survey_data(p_token text, p_experiment uuid default null)
returns jsonb
language sql
as $$
  select jsonb_strip_nulls(jsonb_build_object('token', p_token, 'experiment_id', p_experiment)) || $j${
    "intro": "Ci aiuti a capire come organizzi i turni.",
    "privacy": "Le risposte le legge solo il team.",
    "thanks": "Grazie del tempo.",
    "layout": "sezioni",
    "progress": "barra",
    "show_time": false,
    "appearance": {"theme": "scuro", "accent": "#aa3300"},
    "cover": {"path": "aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002.jpg", "alt": "Il gruppo di ricerca"},
    "thanks_image": {"path": "aaaaaaaa-0000-4000-8000-000000000001/eeeeeeee-0000-4000-8000-000000000005.jpg", "alt": "A presto"},
    "thanks_contact": "Ti scriviamo nei prossimi giorni.",
    "questions": [
      {"id": "s-1", "type": "sezione", "label": "Chi sei", "help": "Due domande veloci"},
      {"id": "ruolo", "type": "scelta", "label": "Che lavoro fai?", "required": true, "role": "persona",
       "options": [{"id": "a", "label": "Medico"}, {"id": "b", "label": "Infermiere"}, {"id": "non-rispondo", "label": "Id riservato"}], "allow_other": true},
      {"id": "canali", "type": "scelte", "label": "Dove ti informi?", "role": "persona", "prefer_not": true,
       "options": [{"id": "web", "label": "Siti"}, {"id": "riviste", "label": "Riviste"}], "allow_other": true,
       "other_label": "Un software o un'app", "other_placeholder": "Quale? Scrivi il nome"},
      {"id": "fatica", "type": "scala", "label": "Quanto ti pesa?", "required": true, "role": "problema",
       "scale": {"points": 7, "min_label": "Poco", "max_label": "Molto"}},
      {"id": "ore", "type": "numero", "label": "Quante ore a settimana?", "number": {"min": 0, "max": 80}},
      {"id": "parola", "type": "breve", "label": "In una parola?"},
      {"id": "racconto", "type": "lunga", "label": "Raccontaci l'ultima volta"},
      {"id": "mail", "type": "email", "label": "La tua email", "role": "contatto"},
      {"id": "mail-2", "type": "email", "label": "Un'altra email"},
      {"id": "vuota", "type": "scelta", "label": "Senza opzioni"},
      {"id": "Non Valida", "type": "breve", "label": "Id non valido"}
    ]
  }$j$::jsonb
$$;
-- Un invio completo in una volta sola: sessione nuova e ultimo invio, salvo diversa indicazione in p_meta.
create function test.send(p_token text, p_answers jsonb, p_meta jsonb default '{}')
returns jsonb
language sql
as $$
  select public.submit_survey(p_token, p_answers, jsonb_build_object('session', gen_random_uuid(), 'final', true) || p_meta)
$$;
-- Impronta di chi arriva con questo x-forwarded-for (fino alla fine della transazione), e quella attesa per un indirizzo.
create function test.client_at(p_survey uuid, p_forwarded text)
returns text
language plpgsql
as $$
begin
  perform set_config('request.headers', jsonb_build_object('x-forwarded-for', p_forwarded)::text, true);
  return public.survey_client(p_survey);
end
$$;
create function test.fingerprint(p_survey uuid, p_address text)
returns text
language sql
as $$
  select encode(sha256(convert_to(s.salt || '|' || p_survey::text || '|' || p_address, 'UTF8')), 'hex')
  from public.survey_salts s where s.day = (now() at time zone 'utc')::date
$$;
-- Limiti più vecchi di 24 ore, quelli che la pulizia deve togliere.
create function test.old_limits(p_client text)
returns bigint
language sql
as $$
  select count(*) from public.survey_limits where client = p_client and created_at < now() - interval '24 hours'
$$;
-- Se questa transazione tiene la fila del questionario (il blocco consultivo delle compilazioni nuove).
create function test.holds_survey_lock(p_survey uuid)
returns boolean
language sql
as $$
  select exists (
    select 1 from pg_locks, lateral (select hashtextextended('survey:' || p_survey::text, 0) as k) h
    where locktype = 'advisory' and pid = pg_backend_pid() and granted and objsubid = 1
      and classid = ((h.k >> 32) & 4294967295)::oid and objid = (h.k & 4294967295)::oid
  )
$$;
set role authenticated;
select test.login('a');

\echo 'ok - questionari: stati, titolo, idea, link, impostazioni, aspetto ed esperimento controllati dal database'
do $$
declare
  v_idea uuid := (public.create_item(test.p(), 'idea', 'Idea dei questionari', 'esplorazione', '{}')).id;
  v_exp uuid := (public.create_item(test.p(), 'experiment', 'Sondaggio online', 'pianificato', '{}', v_idea)).id;
  v_other_exp uuid := (public.create_item(test.p(), 'experiment', 'Esperimento di un''altra idea', 'pianificato', '{}', current_setting('test.idea')::uuid)).id;
  v_many jsonb := jsonb_build_object('questions', (select jsonb_agg(jsonb_build_object('id', 'q' || g, 'type', 'breve', 'label', 'D')) from generate_series(1, 41) g));
  s public.items;
begin
  perform set_config('test.sidea', v_idea::text, false);
  perform set_config('test.sexp', v_exp::text, false);
  perform test.expect_error($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{}')$q$, 'idea_required', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'nuova', '{}', %L)$q$, v_idea), 'invalid_status', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', null, '{}', %L)$q$, v_idea), 'invalid_status', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', '  ', 'bozza', '{}', %L)$q$, v_idea), 'title_required', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"token":"corto"}', %L)$q$, v_idea), 'invalid_survey_token', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"token":"Token con spazi e punti."}', %L)$q$, v_idea), 'invalid_survey_token', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"token":1234567890123456789012}', %L)$q$, v_idea), 'invalid_survey_token', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"layout":"tutte"}', %L)$q$, v_idea), 'invalid_survey_settings', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"progress":"percentuale"}', %L)$q$, v_idea), 'invalid_survey_settings', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"show_time":"si"}', %L)$q$, v_idea), 'invalid_survey_settings', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"questions":{}}', %L)$q$, v_idea), 'invalid_survey_settings', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', %L, %L)$q$, v_many, v_idea), 'invalid_survey_settings', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"appearance":{"theme":"rosa"}}', %L)$q$, v_idea), 'invalid_survey_appearance', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"appearance":{"accent":"red"}}', %L)$q$, v_idea), 'invalid_survey_appearance', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"appearance":{"accent":"#AA3300"}}', %L)$q$, v_idea), 'invalid_survey_appearance', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"appearance":{"accent":"#aa3300; background: url(x)"}}', %L)$q$, v_idea), 'invalid_survey_appearance', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"appearance":{"font":"Comic Sans"}}', %L)$q$, v_idea), 'invalid_survey_appearance', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"appearance":"scuro"}', %L)$q$, v_idea), 'invalid_survey_appearance', '22023');
  perform public.create_item(test.p(), 'survey', 'Seppia', 'bozza', '{"appearance":{"theme":"seppia"}}', v_idea::uuid, null);
  perform public.create_item(test.p(), 'survey', 'Contrasto', 'bozza', '{"appearance":{"theme":"contrasto"}}', v_idea::uuid, null);
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"cover":"x.jpg"}', %L)$q$, v_idea), 'invalid_survey_image', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"thanks_image":{"path":"https://altro.example/x.jpg"}}', %L)$q$, v_idea), 'invalid_survey_image', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"thanks_image":{"path":"aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002.jpg","css":"x"}}', %L)$q$, v_idea), 'invalid_survey_image', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"cover":{"path":"https://altro.example/x.jpg"}}', %L)$q$, v_idea), 'invalid_survey_image', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"cover":{"path":"%1$s"}}', %2$L)$q$, replace('aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002.jpg', '.jpg', '.png'), v_idea), 'invalid_survey_image', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"cover":{"path":"aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002.jpg","url":"https://altro.example"}}', %L)$q$, v_idea), 'invalid_survey_image', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"cover":{"path":"aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002.jpg","alt":12}}', %L)$q$, v_idea), 'invalid_survey_image', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', %L, %L)$q$, jsonb_build_object('cover', jsonb_build_object('path', 'aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002.jpg', 'alt', repeat('x', 201))), v_idea), 'invalid_survey_image', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"experiment_id":"x"}', %L)$q$, v_idea), 'invalid_experiment', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"experiment_id":%s}', %L)$q$, to_jsonb(v_other_exp::text), v_idea), 'experiment_not_in_idea', 'P0001');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Q', 'bozza', '{"experiment_id":%s}', %L)$q$, to_jsonb(v_idea::text), v_idea), 'experiment_not_in_idea', 'P0001');

  s := public.create_item(test.p(), 'survey', 'Turni in reparto', 'bozza', test.survey_data('TokenDiProvaAperto0001', v_exp), v_idea, 'nuovo questionario');
  assert s.version = 1 and s.status = 'bozza' and s.idea_id = v_idea, 'questionario non creato';
  perform set_config('test.survey', s.id::text, false);
  perform test.expect_error(format($q$select public.create_item(test.p(), 'survey', 'Copia', 'bozza', '{"token":"TokenDiProvaAperto0001"}', %L)$q$, v_idea), 'items_survey_token_idx');
  perform test.expect_error(
    format($q$select public.save_item(%L, 1, 'Turni in reparto', 'bozza', test.survey_data('TokenDiProvaAperto0001', %L), %L)$q$, s.id, v_exp, current_setting('test.idea')),
    'experiment_not_in_idea', 'P0001'
  );
  perform set_config('test.survey2', (public.create_item(test.p(), 'survey', 'Seconda', 'aperto', '{"token":"TokenDiProvaSecondo_02","questions":[{"id":"nota","type":"breve","label":"Qualcosa da aggiungere?"}]}', v_idea)).id::text, false);
  perform set_config('test.survey3', (public.create_item(test.p(), 'survey', 'Chiuso', 'chiuso', '{"token":"TokenDiProvaTerzo-0003","questions":[{"id":"nota","type":"breve","label":"Nota"}]}', v_idea)).id::text, false);
end
$$;

\echo 'ok - questionari: il link pubblico mostra solo i questionari aperti, senza identificativi interni'
reset role;
set role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', false);
do $$
begin
  assert public.public_survey('TokenDiProvaAperto0001') = '{"status":"chiuso"}'::jsonb, 'una bozza è visibile';
  assert public.public_survey('TokenDiProvaTerzo-0003') = '{"status":"chiuso"}'::jsonb, 'un questionario chiuso è visibile';
  assert public.public_survey('TokenCheNonEsiste00000') = '{"status":"non_trovato"}'::jsonb, 'link inesistente';
  assert public.public_survey($q$x' or '1'='1$q$) ->> 'status' = 'non_trovato', 'link malformato';
  assert public.public_survey(null) ->> 'status' = 'non_trovato', 'link vuoto';
end
$$;
reset role;
set role authenticated;
select test.login('a');
select public.save_item(current_setting('test.survey')::uuid, 1, 'Turni in reparto', 'aperto', test.survey_data('TokenDiProvaAperto0001', current_setting('test.sexp')::uuid), current_setting('test.sidea')::uuid, 'aperto');
reset role;
set role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', false);
do $$
declare
  r jsonb := public.public_survey('TokenDiProvaAperto0001');
  q jsonb := (select jsonb_object_agg(x ->> 'id', x) from jsonb_array_elements(r -> 'questions') x);
  v_id text;
begin
  assert r ->> 'status' = 'aperto', 'questionario aperto non visibile: ' || r::text;
  assert (select array_agg(k order by k) from jsonb_object_keys(r) k)
    = array['appearance', 'cover', 'intro', 'layout', 'median_seconds', 'privacy', 'progress', 'questions', 'show_time', 'status', 'thanks', 'thanks_contact', 'thanks_image', 'title'], 'campi inattesi: ' || r::text;
  assert r -> 'thanks_image' = '{"path":"aaaaaaaa-0000-4000-8000-000000000001/eeeeeeee-0000-4000-8000-000000000005.jpg","alt":"A presto"}'::jsonb and r ->> 'thanks_contact' = 'Ti scriviamo nei prossimi giorni.', 'grazie: ' || r::text;
  assert r -> 'cover' = '{"path":"aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002.jpg","alt":"Il gruppo di ricerca"}'::jsonb, 'immagine: ' || (r -> 'cover')::text;
  assert r -> 'median_seconds' = 'null'::jsonb, 'durata mediana senza risposte';
  assert r ->> 'title' = 'Turni in reparto' and r ->> 'intro' = 'Ci aiuti a capire come organizzi i turni.' and r ->> 'thanks' = 'Grazie del tempo.', 'testi';
  assert r ->> 'layout' = 'sezioni' and r ->> 'progress' = 'barra' and r -> 'show_time' = 'false'::jsonb, 'impostazioni';
  assert r -> 'appearance' = '{"theme":"scuro","accent":"#aa3300"}'::jsonb, 'aspetto: ' || (r -> 'appearance')::text;
  assert (select array_agg(x ->> 'id' order by n) from jsonb_array_elements(r -> 'questions') with ordinality e (x, n))
    = array['s-1', 'ruolo', 'canali', 'fatica', 'ore', 'parola', 'racconto', 'mail'], 'domande mostrate: ' || (r -> 'questions')::text;
  assert q -> 'ruolo' = '{"id":"ruolo","type":"scelta","label":"Che lavoro fai?","help":"","required":true,"options":[{"id":"a","label":"Medico"},{"id":"b","label":"Infermiere"}],"allow_other":true,"prefer_not":false,"other_label":"Altro","other_placeholder":""}'::jsonb,
    'scelta, senza l''opzione con l''id riservato: ' || (q -> 'ruolo')::text;
  assert q -> 'canali' -> 'prefer_not' = 'true'::jsonb, '«Preferisco non rispondere» mancante';
  assert q -> 'canali' ->> 'other_label' = 'Un software o un''app' and q -> 'canali' ->> 'other_placeholder' = 'Quale? Scrivi il nome', 'voce «Altro» rinominata';
  assert q -> 's-1' = '{"id":"s-1","type":"sezione","label":"Chi sei","help":"Due domande veloci","required":false}'::jsonb, 'sezione: ' || (q -> 's-1')::text;
  assert q -> 'fatica' -> 'scale' = '{"points":7,"min_label":"Poco","max_label":"Molto"}'::jsonb, 'scala';
  assert q -> 'ore' -> 'number' = '{"min":0,"max":80}'::jsonb, 'limiti del numero';
  assert not exists (select 1 from jsonb_array_elements(r -> 'questions') x where x ? 'role'), 'il ruolo interno delle domande è pubblico';
  foreach v_id in array array[current_setting('test.survey'), current_setting('test.sidea'), current_setting('test.sexp'), test.uid('a')::text, 'TokenDiProvaAperto0001'] loop
    assert position(v_id in r::text) = 0, 'identificativo interno nel questionario pubblico: ' || v_id;
  end loop;
end
$$;

\echo 'ok - questionari: ogni risposta si controlla nel database contro le domande salvate'
select set_config('request.headers', '{"x-forwarded-for":"203.0.113.7, 10.0.0.1"}', false);
do $$
declare
  t text := 'TokenDiProvaAperto0001';
  r jsonb;
begin
  r := test.send(
    t,
    '{"ruolo":"a","canali":["web","riviste"],"canali:altro":"Podcast","fatica":6,"ore":12,"parola":"Stress","racconto":"Ieri sera...","mail":"  Persona@Esempio.IT "}',
    '{"duration_seconds":95.4,"recontact":true,"device":"computer","altro":"ignorato"}'
  );
  assert r = '{"status":"ok"}'::jsonb, 'risposta valida rifiutata: ' || r::text;
  r := test.send(t, '{"ruolo:altro":"Farmacista","fatica":1,"parola":null}');
  assert r ->> 'status' = 'ok', '«Altro» non vale come risposta: ' || r::text;
  r := test.send(t, '{"ruolo":"b","fatica":2,"canali":["non-rispondo"]}');
  assert r ->> 'status' = 'ok', '«Preferisco non rispondere» rifiutato: ' || r::text;

  r := test.send(t, '{"ruolo":"z","fatica":3}');
  assert r ->> 'status' = 'errore' and r ->> 'question' = 'ruolo' and r ->> 'reason' = 'invalid_answers', 'opzione inventata: ' || r::text;
  assert test.send(t, '{"ruolo":"non-rispondo","fatica":3}') ->> 'question' = 'ruolo', '«Preferisco non rispondere» dove non è previsto';
  assert test.send(t, '{"ruolo":"a","fatica":3,"canali":["non-rispondo","web"]}') ->> 'reason' = 'one_answer_only', '«Preferisco non rispondere» insieme a un''opzione';
  assert test.send(t, '{"ruolo":"a","fatica":3,"canali":["non-rispondo"],"canali:altro":"Radio"}') ->> 'reason' = 'one_answer_only', '«Preferisco non rispondere» insieme ad «Altro»';
  assert test.send(t, '{"ruolo":"a","fatica":3,"canali":["web","web"]}') ->> 'question' = 'canali', 'opzioni ripetute';
  assert test.send(t, '{"ruolo":"a","fatica":3,"canali":["tv"]}') ->> 'question' = 'canali', 'opzione multipla inventata';
  assert test.send(t, '{"ruolo":"a","fatica":3,"canali":"web"}') ->> 'question' = 'canali', 'scelta multipla senza elenco';
  assert test.send(t, '{"ruolo":["a"],"fatica":3}') ->> 'question' = 'ruolo', 'scelta singola con elenco';
  r := test.send(t, '{"ruolo":"a"}');
  assert r ->> 'reason' = 'required_missing' and r ->> 'question' = 'fatica', 'domanda obbligatoria mancante: ' || r::text;
  assert test.send(t, '{"ruolo":"","fatica":3}') ->> 'question' = 'ruolo', 'una risposta vuota vale come data';
  assert test.send(t, '{"ruolo":"a","ruolo:altro":"Farmacista","fatica":3}') ->> 'reason' = 'one_answer_only', 'opzione e «Altro» insieme';
  assert test.send(t, jsonb_build_object('ruolo', 'a', 'fatica', 3, 'parola', repeat('x', 301))) ->> 'reason' = 'answer_too_long', 'risposta breve troppo lunga';
  assert test.send(t, jsonb_build_object('ruolo', 'a', 'fatica', 3, 'racconto', repeat('x', 3001))) ->> 'question' = 'racconto', 'risposta lunga troppo lunga';
  assert test.send(t, jsonb_build_object('ruolo', 'a', 'fatica', 3, 'canali:altro', repeat('x', 301))) ->> 'question' = 'canali', '«Altro» troppo lungo';
  assert test.send(t, jsonb_build_object('racconto', repeat('x', 25000))) ->> 'reason' = 'answers_too_long', 'oltre 20 KB';
  foreach r in array array[
    '{"ruolo":"a","fatica":3,"boh":"x"}', '{"ruolo":"a","fatica":3,"s-1":"x"}', '{"ruolo":"a","fatica":3,"mail-2":"a@esempio.it"}',
    '{"ruolo":"a","fatica":3,"parola:altro":"x"}', '{"ruolo":"a","fatica":3,"vuota":"a"}', '{"ruolo":"a","fatica":3,"Non Valida":"x"}',
    '{"ruolo":"a","fatica":3,":altro":"x"}', '{"ruolo":"a","fatica":3,"parola":5}', '{"ruolo":"a","fatica":3,"s-1":null}'
  ]::jsonb[] loop
    assert test.send(t, r) ->> 'reason' = 'invalid_answers', 'chiave o tipo non ammessi: ' || r::text;
  end loop;
  foreach r in array array['{"fatica":8}', '{"fatica":0}', '{"fatica":2.5}', '{"fatica":"3"}']::jsonb[] loop
    assert test.send(t, r || '{"ruolo":"a"}') ->> 'question' = 'fatica', 'scala fuori misura: ' || r::text;
  end loop;
  assert test.send(t, '{"ruolo":"a","fatica":3,"ore":81}') ->> 'reason' = 'number_out_of_range', 'numero oltre il massimo';
  assert test.send(t, '{"ruolo":"a","fatica":3,"ore":-1}') ->> 'reason' = 'number_out_of_range', 'numero sotto il minimo';
  assert test.send(t, '{"ruolo":"a","fatica":3,"ore":1.5}') ->> 'reason' = 'integer_required', 'numero con decimali';
  assert test.send(t, '{"ruolo":"a","fatica":3,"ore":"12"}') ->> 'reason' = 'integer_required', 'numero come testo';
  assert test.send(t, '{"ruolo":"a","fatica":3,"mail":"non-una-mail"}') ->> 'reason' = 'invalid_email', 'email non valida';
  assert test.send(t, jsonb_build_object('ruolo', 'a', 'fatica', 3, 'mail', repeat('x', 250) || '@esempio.it')) ->> 'reason' = 'invalid_email', 'email troppo lunga';
  assert test.send(t, '{"ruolo":"a","fatica":3}', '{"recontact":true}') ->> 'reason' = 'recontact_needs_email', 'ricontatto senza email';
  assert test.send(t, '{"ruolo":"a","fatica":3,"mail":"a@esempio.it"}', '{"recontact":"si"}') ->> 'reason' = 'invalid_answers', 'ricontatto non booleano';
  assert test.send(t, '{"ruolo":"a","fatica":3}', '{"device":"tablet"}') ->> 'reason' = 'invalid_answers', 'dispositivo inventato';
  assert test.send(t, '{"ruolo":"a","fatica":3}', '{"final":"si"}') ->> 'reason' = 'invalid_answers', 'ultimo invio non booleano';
  foreach r in array array['{"session":null}', '{"session":"x"}', '{"session":5}', '{"session":"6ba7b810-9dad-11d1-80b4-00c04fd430c8"}']::jsonb[] loop
    assert test.send(t, '{"ruolo":"a","fatica":3}', r) ->> 'reason' = 'invalid_session', 'sessione non valida accettata: ' || r::text;
  end loop;
  assert test.send(t, '{"ruolo":"a","fatica":3}', '{"website":"https://spam.example"}') = '{"status":"ok"}'::jsonb, 'il bot si accorge della trappola';
  assert test.send(t, '[1]') ->> 'reason' = 'invalid_answers', 'risposte non oggetto';
  assert test.send(t, null) ->> 'status' = 'errore', 'risposte assenti';
  assert public.submit_survey(t, '{"ruolo":"a","fatica":3}', '[1]') ->> 'status' = 'errore', 'meta non oggetto';
  assert test.send('TokenDiProvaTerzo-0003', '{"nota":"x"}') ->> 'reason' = 'survey_closed', 'risposta a un questionario chiuso';
  assert test.send('TokenCheNonEsiste00000', '{"nota":"x"}') ->> 'reason' = 'survey_not_found', 'risposta a un link inesistente';
  assert test.send('TokenDiProvaSecondo_02', '{}') ->> 'reason' = 'no_answers', 'risposta vuota';
  assert test.send('TokenDiProvaSecondo_02', '{"nota":"   "}') ->> 'reason' = 'no_answers', 'risposta di soli spazi';
end
$$;
reset role;
do $$
declare
  r public.survey_responses;
begin
  assert (select count(*) from public.survey_responses where survey_id = current_setting('test.survey')::uuid) = 3, 'salvate risposte non valide o della trappola';
  assert (select bool_and(completed) from public.survey_responses), 'un invio completo non risulta completo';
  select * into r from public.survey_responses where survey_id = current_setting('test.survey')::uuid and email is not null;
  assert r.email = 'persona@esempio.it' and r.recontact and r.duration_seconds = 95 and r.device = 'computer' and r.saves = 1, 'email, ricontatto, durata o dispositivo: ' || row_to_json(r)::text;
  assert r.answers = '{"ruolo":"a","canali":["web","riviste"],"canali:altro":"Podcast","fatica":6,"ore":12,"parola":"Stress","racconto":"Ieri sera..."}'::jsonb,
    'risposte salvate: ' || r.answers::text;
  assert exists (
    select 1 from public.survey_responses
    where survey_id = current_setting('test.survey')::uuid and answers = '{"ruolo:altro":"Farmacista","fatica":1}'::jsonb
      and email is null and not recontact and duration_seconds is null and device is null
  ), 'risposta con «Altro» salvata male';
  assert exists (
    select 1 from public.survey_responses
    where survey_id = current_setting('test.survey')::uuid and answers = '{"ruolo":"b","fatica":2,"canali":["non-rispondo"]}'::jsonb
  ), 'risposta con «Preferisco non rispondere» salvata male';
end
$$;

\echo 'ok - questionari: si salva una schermata alla volta, le obbligatorie contano solo all ultimo invio, poi la compilazione è chiusa'
set role anon;
select set_config('request.headers', '{"x-forwarded-for":"203.0.113.99"}', false);
do $$
declare
  t text := 'TokenDiProvaAperto0001';
  m jsonb := jsonb_build_object('session', gen_random_uuid());
  m2 jsonb := jsonb_build_object('session', gen_random_uuid());
  m3 jsonb := jsonb_build_object('session', gen_random_uuid());
  r jsonb;
begin
  perform set_config('test.session', m ->> 'session', false);
  perform set_config('test.session2', m2 ->> 'session', false);
  perform set_config('test.session3', m3 ->> 'session', false);
  assert public.submit_survey(t, '{}', m) = '{"status":"ok"}'::jsonb, 'compilazione appena iniziata rifiutata';
  r := public.submit_survey(t, '{"ruolo":"a"}', m || '{"device":"telefono","duration_seconds":20,"recontact":true}');
  assert r = '{"status":"ok"}'::jsonb, 'salvataggio a metà rifiutato: ' || r::text;
  assert public.submit_survey(t, '{"ruolo":"z"}', m) ->> 'question' = 'ruolo', 'a metà compilazione i valori non si controllano';
  assert public.submit_survey(t, jsonb_build_object('parola', repeat('x', 301)), m) ->> 'question' = 'parola', 'a metà compilazione le lunghezze non si controllano';
  assert public.submit_survey(t, '{"ruolo":"b","parola":"Turni"}', m || '{"duration_seconds":40,"times":{"ruolo":4.26,"parola":2,"inventata":3,"fatica":-1,"ore":"tanto"}}') ->> 'status' = 'ok', 'secondo salvataggio rifiutato';
  r := public.submit_survey(t, '{"ruolo":"b","parola":"Turni"}', m || '{"final":true}');
  assert r ->> 'question' = 'fatica', 'obbligatorie non controllate all''ultimo invio: ' || r::text;
  assert public.submit_survey(t, '{"ruolo":"b","parola":"Turni","fatica":5}', m || '{"final":true,"duration_seconds":61,"times":"non un oggetto"}') ->> 'status' = 'ok', 'tempi sbagliati non devono fermare l''invio';
  assert public.submit_survey(t, '{"ruolo":"a","fatica":1}', m || '{"final":true}') ->> 'reason' = 'already_submitted', 'una compilazione conclusa cambia ancora';
  assert public.submit_survey(t, '{"ruolo":"a"}', m) ->> 'reason' = 'already_submitted', 'una compilazione conclusa torna a metà';

  assert public.submit_survey(t, '{"ruolo":"a","canali":["web"]}', m2) ->> 'status' = 'ok', 'compilazione interrotta non salvata';

  for i in 1..60 loop
    assert public.submit_survey(t, '{"ruolo":"a"}', m3) ->> 'status' = 'ok', 'salvataggio ' || i || ' rifiutato';
  end loop;
  assert public.submit_survey(t, '{"ruolo":"b"}', m3) ->> 'reason' = 'too_many_saves', 'più di 60 salvataggi a metà';
  assert public.submit_survey(t, '{"ruolo":"b","fatica":3}', m3 || '{"final":true}') ->> 'status' = 'ok', 'dopo 60 salvataggi non si può più concludere';
end
$$;
reset role;
do $$
declare
  r public.survey_responses;
begin
  select * into r from public.survey_responses where session = current_setting('test.session')::uuid;
  assert r.completed and r.saves = 3 and r.answers = '{"ruolo":"b","parola":"Turni","fatica":5}'::jsonb, 'compilazione a schermate: ' || row_to_json(r)::text;
  assert r.device = 'telefono' and r.duration_seconds = 61 and not r.recontact and r.updated_at >= r.created_at, 'dati della compilazione: ' || row_to_json(r)::text;
  assert r.question_seconds = '{"ruolo":4.3,"parola":2}'::jsonb, 'tempi per domanda: solo domande vere e numeri validi, e senza tempi nuovi restano quelli di prima: ' || coalesce(r.question_seconds::text, 'null');
  select * into r from public.survey_responses where session = current_setting('test.session2')::uuid;
  assert not r.completed and r.answers = '{"ruolo":"a","canali":["web"]}'::jsonb, 'compilazione interrotta persa: ' || row_to_json(r)::text;
  select * into r from public.survey_responses where session = current_setting('test.session3')::uuid;
  assert r.completed and r.saves = 61, 'salvataggi contati male: ' || r.saves;
  assert (select count(*) from public.survey_limits where kind = 'session' and survey_id = current_setting('test.survey')::uuid) = 6,
    'i limiti devono contare le compilazioni nuove, non i salvataggi';
end
$$;

\echo 'ok - questionari: limiti per chi risponde e per questionario, con impronte del giorno al posto degli indirizzi'
select set_config('request.headers', '{"x-forwarded-for":"203.0.113.7, 10.0.0.1"}', false);
-- Dalla stessa rete si arriva a 48 compilazioni nell'ultima ora: le ultime due passano dalla funzione.
do $$
declare
  v_survey uuid := current_setting('test.survey')::uuid;
  v_client text := public.survey_client(v_survey);
begin
  insert into public.survey_limits (survey_id, client, kind)
  select v_survey, v_client, 'session'
  from generate_series(1, 48 - (select count(*) from public.survey_limits where survey_id = v_survey and client = v_client and kind = 'session'));
end
$$;
set role anon;
do $$
declare
  t text := 'TokenDiProvaAperto0001';
  v jsonb := '{"ruolo":"b","fatica":2}';
  r jsonb;
begin
  for i in 49..50 loop
    assert test.send(t, v) ->> 'status' = 'ok', 'compilazione ' || i || ' dalla stessa rete rifiutata';
  end loop;
  r := test.send(t, v);
  assert r ->> 'reason' = 'too_many_submissions', 'compilazione 51 in un''ora dalla stessa rete accettata: ' || r::text;
  perform set_config('request.headers', '{"x-forwarded-for":"203.0.113.7, 10.9.9.9"}', false);
  assert test.send(t, v) ->> 'reason' = 'too_many_submissions', 'il limite cambia passando da un altro proxy';
  perform set_config('request.headers', '{"x-forwarded-for":"198.51.100.4"}', false);
  assert test.send(t, v) ->> 'status' = 'ok', 'un altro indirizzo è bloccato';
  perform set_config('request.headers', '', false);
  assert test.send(t, v) ->> 'status' = 'ok', 'senza intestazione non si risponde';
  perform set_config('request.headers', 'non json', false);
  assert test.send(t, v) ->> 'status' = 'ok', 'con intestazioni malformate non si risponde';
end
$$;
reset role;
do $$
declare
  v_survey uuid := current_setting('test.survey')::uuid;
begin
  assert not exists (select 1 from public.survey_limits where client like '%203.0.113%' or client like '%198.51.100%' or client like '%10.0.0%'), 'indirizzo salvato';
  assert (select bool_and(client ~ '^[0-9a-f]{64}$') from public.survey_limits), 'impronta diversa da un hash';
  assert (select count(distinct client) from public.survey_limits where survey_id = v_survey) = 4, 'impronte: tre indirizzi e chi non ha intestazione';
  assert (select array_agg(day) from public.survey_salts) = array[(now() at time zone 'utc')::date], 'un sale solo, quello di oggi';
  update public.survey_limits set created_at = now() - interval '2 hours' where survey_id = v_survey;
  insert into public.survey_limits (survey_id, client, kind, created_at) values (v_survey, 'vecchia', 'view', now() - interval '25 hours');
  insert into public.survey_salts (day, salt) values ((now() at time zone 'utc')::date - 1, 'sale-di-ieri');
  perform set_config('test.salt', (select salt from public.survey_salts where day = (now() at time zone 'utc')::date), false);
end
$$;
set role anon;
select set_config('request.headers', '{"x-forwarded-for":"203.0.113.7, 10.0.0.1"}', false);
do $$
begin
  assert test.send('TokenDiProvaAperto0001', '{"ruolo":"a","fatica":4}') ->> 'status' = 'ok', 'dopo un''ora il limite non si azzera';
end
$$;
reset role;
do $$
declare
  v_survey uuid := current_setting('test.survey')::uuid;
  v_first text;
begin
  assert (select salt from public.survey_salts) = current_setting('test.salt'), 'il sale di oggi è cambiato, o quello di ieri è ancora presente';
  assert not exists (select 1 from public.survey_limits where client = 'vecchia'), 'limiti più vecchi di 24 ore ancora presenti';
  perform set_config('request.headers', '{"x-forwarded-for":"203.0.113.7"}', false);
  v_first := public.survey_client(v_survey);
  assert public.survey_client(v_survey) = v_first, 'impronta diversa nello stesso giorno';
  assert public.survey_client(current_setting('test.survey2')::uuid) <> v_first, 'stessa impronta su due questionari';
  delete from public.survey_salts;
  assert public.survey_client(v_survey) <> v_first, 'con il sale nuovo l''impronta resta uguale';
end
$$;
update public.survey_responses set created_at = now() - interval '2 minutes';
insert into public.survey_responses (survey_id, session, answers, completed)
select current_setting('test.survey')::uuid, gen_random_uuid(), '{"ruolo":"a","fatica":5}', true from generate_series(1, 598);
update public.survey_counts set responses = responses + 598 where survey_id = current_setting('test.survey')::uuid;
set role anon;
do $$
declare
  r jsonb;
begin
  for i in 599..600 loop
    perform set_config('request.headers', format('{"x-forwarded-for":"192.0.2.%s"}', i - 598), false);
    r := test.send('TokenDiProvaAperto0001', '{"ruolo":"a","fatica":5}');
    assert r ->> 'status' = 'ok', format('compilazione %s del minuto rifiutata: %s', i, r);
  end loop;
  perform set_config('request.headers', '{"x-forwarded-for":"192.0.2.200"}', false);
  r := test.send('TokenDiProvaAperto0001', '{"ruolo":"a","fatica":5}');
  assert r ->> 'reason' = 'survey_busy', 'più di 600 compilazioni nuove in un minuto: ' || r::text;
  r := public.submit_survey('TokenDiProvaAperto0001', '{"ruolo":"b","canali":["web"]}', jsonb_build_object('session', current_setting('test.session2')));
  assert r ->> 'status' = 'ok', 'il limite delle compilazioni nuove blocca chi aveva già iniziato: ' || r::text;
end
$$;
reset role;
do $$
declare
  v_survey uuid := current_setting('test.survey')::uuid;
  n int := (select count(*) from public.survey_responses where survey_id = current_setting('test.survey')::uuid);
begin
  assert (select responses from public.survey_counts where survey_id = v_survey) = n,
    format('contatore %s, risposte %s', (select responses from public.survey_counts where survey_id = v_survey), n);
end
$$;

\echo 'ok - questionari: un indirizzo IPv6 conta per la sua /64, un IPv4 scritto in IPv6 conta come l IPv4, gli indirizzi non validi restano come sono'
do $$
declare
  v uuid := current_setting('test.survey')::uuid;
  v_net text := test.client_at(current_setting('test.survey')::uuid, '2001:db8:aa:1::1');
  x text;
begin
  assert v_net = test.fingerprint(v, '2001:db8:aa:1::'), 'un indirizzo IPv6 non conta per la sua /64';
  foreach x in array array['2001:db8:aa:1:ffff:ffff:ffff:ffff', '2001:DB8:AA:1:0:0:0:2', '2001:db8:aa:1::3, 10.0.0.1'] loop
    assert test.client_at(v, x) = v_net, 'stessa /64, impronta diversa: ' || x;
  end loop;
  foreach x in array array['2001:db8:aa:2::1', '2001:db8:aa:0:ffff:ffff:ffff:ffff', '2001:db8:ab:1::1'] loop
    assert test.client_at(v, x) <> v_net, 'un''altra /64, stessa impronta: ' || x;
  end loop;
  foreach x in array array['203.0.113.7', 'non-un-indirizzo', '2001:db8::zz', '999.1.1.1', '2001:db8:aa:1::1/200'] loop
    assert test.client_at(v, x) = test.fingerprint(v, x), 'indirizzo cambiato: ' || x;
  end loop;
  foreach x in array array['::ffff:203.0.113.7', '::FFFF:203.0.113.7', '::ffff:cb00:7107', '0:0:0:0:0:ffff:203.0.113.7', '203.0.113.7/24'] loop
    assert test.client_at(v, x) = test.fingerprint(v, '203.0.113.7'), 'lo stesso IPv4 scritto in un altro modo ha un''altra impronta: ' || x;
  end loop;
  assert test.client_at(v, '::ffff:203.0.113.8') = test.fingerprint(v, '203.0.113.8'), 'un IPv4 scritto in IPv6 non conta come l''IPv4';
  assert test.client_at(v, '::ffff:203.0.113.8') <> test.client_at(v, '::ffff:203.0.113.7'), 'un IPv4 scritto in IPv6 conta come una /64';
  assert test.client_at(v, '203.0.113.8') <> test.client_at(v, '203.0.113.7'), 'due IPv4 vicini hanno la stessa impronta';
end
$$;
set role anon;

\echo 'ok - questionari: chi salva una compilazione già iniziata non entra nella fila del questionario, una compilazione nuova sì'
select set_config('request.headers', '{"x-forwarded-for":"192.0.2.60"}', false);
do $$
declare
  t text := 'TokenDiProvaSecondo_02';
  m jsonb := jsonb_build_object('session', gen_random_uuid());
  m_done jsonb := jsonb_build_object('session', gen_random_uuid());
  m_twice jsonb := jsonb_build_object('session', gen_random_uuid());
begin
  perform set_config('test.lock_session', m ->> 'session', false);
  perform set_config('test.lock_done', m_done ->> 'session', false);
  perform set_config('test.lock_twice', m_twice ->> 'session', false);
  assert public.submit_survey(t, '{"nota":"prima"}', m) ->> 'status' = 'ok', 'compilazione nuova rifiutata';
  assert public.submit_survey(t, '{"nota":"fine"}', m_done || '{"final":true}') ->> 'status' = 'ok', 'compilazione conclusa rifiutata';
  assert public.submit_survey(t, '{"nota":"doppio"}', m_twice) ->> 'status' = 'ok', 'primo salvataggio rifiutato';
end
$$;
-- Tutto in una transazione: i blocchi consultivi restano fino alla fine e pg_locks li mostra.
do $$
declare
  t text := 'TokenDiProvaSecondo_02';
  r jsonb;
begin
  r := public.submit_survey(t, '{"nota":"seconda"}', jsonb_build_object('session', current_setting('test.lock_session')));
  assert r ->> 'status' = 'ok', 'salvataggio di una compilazione iniziata rifiutato: ' || r::text;
  assert not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()), 'un salvataggio entra nella fila del questionario';
  r := public.submit_survey(t, '{"nota":"cambiata"}', jsonb_build_object('session', current_setting('test.lock_done')));
  assert r ->> 'reason' = 'already_submitted', 'una compilazione conclusa cambia ancora: ' || r::text;
  r := public.submit_survey(t, '{"nota":"doppio"}', jsonb_build_object('session', current_setting('test.lock_twice')));
  assert r ->> 'status' = 'ok', 'secondo primo salvataggio rifiutato: ' || r::text;
  assert not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()), 'un secondo primo salvataggio entra nella fila del questionario';
  assert public.submit_survey(t, '{}', jsonb_build_object('session', gen_random_uuid())) = '{"status":"ok"}'::jsonb, 'primo salvataggio vuoto rifiutato';
  assert public.submit_survey(t, '{"nota":5}', jsonb_build_object('session', gen_random_uuid())) ->> 'reason' = 'invalid_answers', 'primo salvataggio non valido accettato';
  assert public.submit_survey(t, '{"nota":"   "}', jsonb_build_object('session', gen_random_uuid(), 'final', true)) ->> 'reason' = 'no_answers', 'primo invio vuoto accettato';
  assert public.submit_survey(t, '{"nota":"x"}', '{"session":"x"}') ->> 'reason' = 'invalid_session', 'sessione non valida accettata';
  assert public.submit_survey(t, jsonb_build_object('nota', repeat('x', 301)), jsonb_build_object('session', gen_random_uuid())) ->> 'question' = 'nota', 'risposta troppo lunga accettata';
  assert not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()), 'un primo salvataggio vuoto o non valido entra nella fila del questionario';
  assert public.submit_survey(t, '{"nota":"terza"}', jsonb_build_object('session', gen_random_uuid())) ->> 'status' = 'ok', 'compilazione nuova rifiutata';
  assert test.holds_survey_lock(current_setting('test.survey2')::uuid), 'una compilazione nuova non passa dalla fila del questionario';
end
$$;
reset role;
do $$
declare
  v_survey uuid := current_setting('test.survey2')::uuid;
  r public.survey_responses;
begin
  select * into r from public.survey_responses where session = current_setting('test.lock_session')::uuid;
  assert r.saves = 2 and not r.completed and r.answers = '{"nota":"seconda"}'::jsonb, 'salvataggio senza fila: ' || row_to_json(r)::text;
  select * into r from public.survey_responses where session = current_setting('test.lock_done')::uuid;
  assert r.saves = 1 and r.completed and r.answers = '{"nota":"fine"}'::jsonb, 'compilazione conclusa cambiata: ' || row_to_json(r)::text;
  select * into r from public.survey_responses where session = current_setting('test.lock_twice')::uuid;
  assert r.saves = 2 and not r.completed, 'un secondo primo salvataggio non diventa un salvataggio: ' || row_to_json(r)::text;
  assert (select count(*) from public.survey_responses where survey_id = v_survey) = 4, 'compilazioni nuove contate male';
  assert (select count(*) from public.survey_limits where survey_id = v_survey and client = public.survey_client(v_survey) and kind = 'session') = 4,
    'un secondo primo salvataggio conta come compilazione nuova';
  assert (select responses from public.survey_counts where survey_id = v_survey) = 4, 'contatore delle risposte sbagliato';
end
$$;

select exists (select 1 from pg_available_extensions where name = 'dblink') as has_dblink \gset
\if :has_dblink
\echo 'ok - questionari: con due connessioni vere chi salva non aspetta chi apre una compilazione, e un doppio primo salvataggio in contemporanea resta una compilazione sola'
create extension dblink schema test;
do $$
declare
  t text := 'TokenDiProvaSecondo_02';
  v_survey uuid := current_setting('test.survey2')::uuid;
  v_conn text := format('host=127.0.0.1 port=%s dbname=%s user=%s', current_setting('port'), current_database(), session_user);
  v_setup text := $q$set role anon; set statement_timeout = '2s'; set request.headers = '{"x-forwarded-for":"192.0.2.61"}'$q$;
  v_session uuid := gen_random_uuid();
  v_pid int;
  v_count int := (select responses from public.survey_counts where survey_id = current_setting('test.survey2')::uuid);
  r jsonb;
  i int := 0;
begin
  perform test.dblink_connect('a', v_conn);
  perform test.dblink_connect('b', v_conn);
  perform test.dblink_exec('a', v_setup);
  perform test.dblink_exec('b', v_setup);
  select p into v_pid from test.dblink('b', 'select pg_backend_pid()') as d(p int);
  -- a apre una compilazione e tiene la fila fino al commit.
  perform test.dblink_exec('a', 'begin');
  select x into r from test.dblink('a', format('select public.submit_survey(%L, %L, %L)', t, '{"nota":"primo"}', jsonb_build_object('session', v_session))) as d(x jsonb);
  assert r ->> 'status' = 'ok', 'compilazione nuova rifiutata: ' || r::text;
  select x into r from test.dblink('b', format('select public.submit_survey(%L, %L, %L)', t, '{"nota":"senza fila"}', jsonb_build_object('session', current_setting('test.lock_session')))) as d(x jsonb);
  assert r ->> 'status' = 'ok', 'salvataggio rifiutato mentre si apre un''altra compilazione: ' || r::text;
  perform test.dblink_send_query('b', format('select public.submit_survey(%L, %L, %L)', t, '{"nota":"secondo"}', jsonb_build_object('session', v_session)));
  while not exists (select 1 from pg_locks where locktype = 'advisory' and pid = v_pid and not granted) loop
    i := i + 1;
    assert i < 200, 'il secondo primo salvataggio non aspetta la fila';
    perform pg_sleep(0.01);
  end loop;
  perform test.dblink_exec('a', 'commit');
  select x into r from test.dblink_get_result('b') as d(x jsonb);
  assert r ->> 'status' = 'ok', 'doppio primo salvataggio rifiutato: ' || coalesce(r::text, 'nessuna risposta');
  perform test.dblink_disconnect('a');
  perform test.dblink_disconnect('b');
  assert (select saves = 2 and answers = '{"nota":"secondo"}'::jsonb from public.survey_responses where session = v_session),
    'doppio primo salvataggio: ' || (select row_to_json(x)::text from public.survey_responses x where session = v_session);
  assert (select saves = 3 and answers = '{"nota":"senza fila"}'::jsonb from public.survey_responses where session = current_setting('test.lock_session')::uuid),
    'salvataggio senza fila perso';
  perform set_config('request.headers', '{"x-forwarded-for":"192.0.2.61"}', true);
  assert (select count(*) from public.survey_limits where survey_id = v_survey and client = public.survey_client(v_survey) and kind = 'session') = 1,
    'un doppio primo salvataggio in contemporanea conta come due compilazioni nuove';
  assert (select responses from public.survey_counts where survey_id = v_survey) = v_count + 1, 'il contatore non cresce di uno con un doppio primo salvataggio';
end
$$;

\echo 'ok - questionari: la pulizia dei limiti vecchi salta le righe bloccate da un altra connessione, senza aspettarla'
-- I 30 più vecchi li terrà bloccati un'altra connessione.
insert into public.survey_limits (survey_id, client, kind, created_at)
select current_setting('test.survey2')::uuid, case when g <= 30 then 'bloccata' else 'vecchia' end, 'view',
  now() - case when g <= 30 then interval '30 hours' else interval '25 hours' end
from generate_series(1, 480) g;
do $$
declare
  t text := 'TokenDiProvaSecondo_02';
  v_conn text := format('host=127.0.0.1 port=%s dbname=%s user=%s', current_setting('port'), current_database(), session_user);
  n bigint;
  r jsonb;
begin
  perform test.dblink_connect('a', v_conn);
  perform test.dblink_connect('b', v_conn);
  perform test.dblink_exec('b', $q$set role anon; set statement_timeout = '2s'; set request.headers = '{"x-forwarded-for":"192.0.2.62"}'$q$);
  perform test.dblink_exec('a', 'begin');
  select x into n from test.dblink('a', $q$select count(*) from (select 1 from public.survey_limits where client = 'bloccata' for update) y$q$) as d(x bigint);
  assert n = 30, 'righe bloccate: ' || n;
  select x into r from test.dblink('b', format('select public.submit_survey(%L, %L, %L)', t, '{"nota":"pulizia"}', jsonb_build_object('session', gen_random_uuid()))) as d(x jsonb);
  assert r ->> 'status' = 'ok', 'compilazione nuova rifiutata durante la pulizia: ' || r::text;
  assert test.old_limits('bloccata') = 30 and test.old_limits('vecchia') = 250,
    format('pulizia di una compilazione nuova: %s bloccate e %s vecchie', test.old_limits('bloccata'), test.old_limits('vecchia'));
  perform x from test.dblink('b', $q$select public.survey_event('TokenDiProvaSecondo_02', 'view')$q$) as d(x text);
  assert test.old_limits('bloccata') = 30 and test.old_limits('vecchia') = 50,
    format('pulizia di una visita: %s bloccate e %s vecchie', test.old_limits('bloccata'), test.old_limits('vecchia'));
  perform test.dblink_exec('a', 'commit');
  perform x from test.dblink('b', $q$select public.survey_event('TokenDiProvaSecondo_02', 'view')$q$) as d(x text);
  assert test.old_limits('bloccata') = 0 and test.old_limits('vecchia') = 0, 'righe sbloccate non tolte';
  perform test.dblink_disconnect('a');
  perform test.dblink_disconnect('b');
  -- Le visite servivano solo alla pulizia: le prove sulle visite partono da zero.
  delete from public.survey_events where survey_id = current_setting('test.survey2')::uuid;
  delete from public.survey_event_counts where survey_id = current_setting('test.survey2')::uuid;
end
$$;
drop extension dblink;
\else
\echo 'saltato - manca dblink: niente prova con due connessioni vere'
\endif

\echo 'ok - questionari: il contatore delle risposte nasce dal conteggio vero e cresce solo con le compilazioni nuove, e una cancellazione lo fa rifare'
do $$
declare
  t text := 'TokenDiProvaSecondo_02';
  v uuid := current_setting('test.survey2')::uuid;
  m jsonb := jsonb_build_object('session', gen_random_uuid());
  n int;
begin
  perform set_config('request.headers', '{"x-forwarded-for":"192.0.2.70"}', true);
  -- Risposte arrivate prima del contatore, come in un questionario già avviato.
  delete from public.survey_counts where survey_id = v;
  insert into public.survey_responses (survey_id, session, answers, completed)
  select v, gen_random_uuid(), '{"nota":"storia"}', true from generate_series(1, 3);
  n := (select count(*) from public.survey_responses where survey_id = v);
  assert public.submit_survey(t, '{}', m) = '{"status":"ok"}'::jsonb, 'primo salvataggio vuoto rifiutato';
  assert public.submit_survey(t, '{"nota":5}', m) ->> 'reason' = 'invalid_answers', 'primo salvataggio non valido accettato';
  assert public.submit_survey(t, '{}', m || '{"final":true}') ->> 'reason' = 'no_answers', 'primo invio vuoto accettato';
  assert not exists (select 1 from public.survey_counts where survey_id = v), 'un primo salvataggio vuoto o non valido crea il contatore';
  assert public.submit_survey(t, '{"nota":"uno"}', m) ->> 'status' = 'ok', 'compilazione nuova rifiutata';
  assert (select responses from public.survey_counts where survey_id = v) = n + 1,
    format('contatore nato da %s, risposte %s', (select responses from public.survey_counts where survey_id = v), n + 1);
  assert public.submit_survey(t, '{"nota":"due"}', m) ->> 'status' = 'ok', 'salvataggio rifiutato';
  assert public.submit_survey(t, '{"nota":"tre"}', m || '{"final":true}') ->> 'status' = 'ok', 'ultimo invio rifiutato';
  assert public.submit_survey(t, '{"nota":"quattro"}', m) ->> 'reason' = 'already_submitted', 'una compilazione conclusa cambia ancora';
  assert public.submit_survey(t, '{}', jsonb_build_object('session', gen_random_uuid())) = '{"status":"ok"}'::jsonb, 'primo salvataggio vuoto rifiutato';
  assert (select responses from public.survey_counts where survey_id = v) = n + 1, 'salvataggi o primi salvataggi vuoti contati come compilazioni nuove';
  assert test.send(t, '{"nota":"cinque"}') ->> 'status' = 'ok' and test.send(t, '{"nota":"sei"}') ->> 'status' = 'ok', 'compilazioni nuove rifiutate';
  assert (select responses from public.survey_counts where survey_id = v) = n + 3
     and (select count(*) from public.survey_responses where survey_id = v) = n + 3, 'ogni compilazione nuova deve contare una volta';
  perform test.login('b');
  assert public.delete_survey_responses(v, array(select id from public.survey_responses where survey_id = v and answers = '{"nota":"storia"}' limit 2)) = 2,
    'risposte non cancellate';
  perform set_config('request.jwt.claims', '{"role":"anon"}', false);
  assert not exists (select 1 from public.survey_counts where survey_id = v), 'il contatore resta dopo una cancellazione';
  assert test.send(t, '{"nota":"sette"}') ->> 'status' = 'ok', 'compilazione nuova rifiutata dopo una cancellazione';
  assert (select responses from public.survey_counts where survey_id = v) = n + 2
     and (select count(*) from public.survey_responses where survey_id = v) = n + 2, 'contatore non rifatto dopo una cancellazione';
end
$$;

\echo 'ok - questionari: i limiti più vecchi di 24 ore si tolgono al massimo 200 per chiamata, solo da compilazioni nuove e visite registrate'
insert into public.survey_limits (survey_id, client, kind, created_at)
select current_setting('test.survey2')::uuid, case when g = 0 then 'recente' else 'vecchia' end, 'view', now() - case when g = 0 then interval '23 hours' else interval '25 hours' end
from generate_series(0, 650) g;
do $$
declare
  t text := 'TokenDiProvaSecondo_02';
  v uuid := current_setting('test.survey2')::uuid;
  m jsonb := jsonb_build_object('session', gen_random_uuid());
begin
  perform set_config('request.headers', '{"x-forwarded-for":"192.0.2.80"}', true);
  perform public.submit_survey(t, '{}', m);
  perform public.submit_survey(t, '{"nota":5}', m);
  perform public.survey_event(t, 'click');
  perform public.survey_event('TokenDiProvaTerzo-0003', 'view');
  assert test.old_limits('vecchia') = 650, 'pulizia senza registrare nulla: ' || test.old_limits('vecchia');
  assert public.submit_survey(t, '{"nota":"uno"}', m) ->> 'status' = 'ok', 'compilazione nuova rifiutata';
  assert test.old_limits('vecchia') = 450, 'pulizia di una compilazione nuova: ' || test.old_limits('vecchia');
  assert public.submit_survey(t, '{"nota":"due"}', m) ->> 'status' = 'ok', 'salvataggio rifiutato';
  assert test.old_limits('vecchia') = 450, 'pulizia di un salvataggio: ' || test.old_limits('vecchia');
  perform public.survey_event(t, 'view');
  assert test.old_limits('vecchia') = 250, 'pulizia di una visita: ' || test.old_limits('vecchia');
  perform public.survey_event(t, 'start');
  assert test.old_limits('vecchia') = 50, 'pulizia di un inizio: ' || test.old_limits('vecchia');
  perform public.survey_event(t, 'view');
  assert test.old_limits('vecchia') = 0, 'limiti vecchi rimasti: ' || test.old_limits('vecchia');
  assert exists (select 1 from public.survey_limits where client = 'recente'), 'tolto un limite di meno di 24 ore';
  delete from public.survey_limits where client = 'recente';
  delete from public.survey_events where survey_id = v;
  delete from public.survey_event_counts where survey_id = v;
end
$$;

\echo 'ok - questionari: la durata mediana si mostra con almeno 20 compilazioni complete e usa le ultime 1000'
reset role;
insert into public.survey_responses (survey_id, session, answers, duration_seconds, completed)
select current_setting('test.survey2')::uuid, gen_random_uuid(), '{"nota":"x"}', g * 10, true from generate_series(1, 19) g;
insert into public.survey_responses (survey_id, session, answers, duration_seconds, completed) values
  (current_setting('test.survey2')::uuid, gen_random_uuid(), '{"nota":"interrotta"}', 5, false),
  (current_setting('test.survey2')::uuid, gen_random_uuid(), '{"nota":"senza durata"}', null, true);
set role anon;
do $$
begin
  assert public.public_survey('TokenDiProvaSecondo_02') -> 'median_seconds' = 'null'::jsonb, 'durata mediana con meno di 20 compilazioni complete';
end
$$;
reset role;
insert into public.survey_responses (survey_id, session, answers, duration_seconds, completed)
values (current_setting('test.survey2')::uuid, gen_random_uuid(), '{"nota":"x"}', 200, true);
set role anon;
do $$
begin
  assert public.public_survey('TokenDiProvaSecondo_02') -> 'median_seconds' = '105'::jsonb,
    'durata mediana sbagliata: ' || (public.public_survey('TokenDiProvaSecondo_02') -> 'median_seconds')::text;
end
$$;
reset role;
-- Le 20 di prima diventano le più vecchie: le ultime 1000 complete (500 da 100 secondi, 500 da 300) danno 200, con una in più o in meno 100.
update public.survey_responses set created_at = now() - interval '2 days'
where survey_id = current_setting('test.survey2')::uuid and completed and duration_seconds is not null;
insert into public.survey_responses (survey_id, session, answers, duration_seconds, completed, created_at)
select current_setting('test.survey2')::uuid, gen_random_uuid(), '{"nota":"x"}', case when g <= 500 then 100 else 300 end, true, now() - interval '1 hour'
from generate_series(1, 1000) g;
set role anon;
do $$
begin
  assert public.public_survey('TokenDiProvaSecondo_02') -> 'median_seconds' = '200'::jsonb,
    'durata mediana non sulle ultime 1000 compilazioni complete: ' || (public.public_survey('TokenDiProvaSecondo_02') -> 'median_seconds')::text;
end
$$;

\echo 'ok - questionari: il tetto di 60000 risposte legge il contatore, che si rifà col conteggio vero se manca'
reset role;
insert into public.survey_responses (survey_id, session, answers, completed, created_at)
select current_setting('test.survey2')::uuid, gen_random_uuid(), '{"nota":"x"}', true, now() - interval '1 day'
from generate_series(1, 59999 - (select count(*) from public.survey_responses where survey_id = current_setting('test.survey2')::uuid));
-- Il contatore dice già 60000 con una risposta vera in meno.
update public.survey_counts set responses = 60000 where survey_id = current_setting('test.survey2')::uuid;
select set_config('request.headers', '{"x-forwarded-for":"192.0.2.250"}', false);
do $$
declare
  t text := 'TokenDiProvaSecondo_02';
  v uuid := current_setting('test.survey2')::uuid;
begin
  assert test.send(t, '{"nota":"contata"}') ->> 'reason' = 'survey_full', 'il tetto non legge il contatore';
  update public.survey_counts set responses = 59999 where survey_id = v;
  assert test.send(t, '{"nota":"ultima"}') ->> 'status' = 'ok', 'la risposta numero 60000 è rifiutata';
  assert (select responses from public.survey_counts where survey_id = v) = 60000, 'contatore non cresciuto con la risposta numero 60000';
  assert test.send(t, '{"nota":"una di troppo"}') ->> 'reason' = 'survey_full', 'oltre 60000 risposte';
  delete from public.survey_counts where survey_id = v;
  assert test.send(t, '{"nota":"una di troppo"}') ->> 'reason' = 'survey_full', 'oltre 60000 risposte senza contatore';
  assert (select responses from public.survey_counts where survey_id = v) = 60000, 'contatore non rifatto col conteggio vero';
  assert (select count(*) from public.survey_responses where survey_id = v) = 60000, 'risposte oltre il tetto';
end
$$;

\echo 'ok - questionari: i limiti delle compilazioni nuove si controllano dal più leggero, rete poi minuto poi totale'
do $$
declare
  t text := 'TokenDiProvaSecondo_02';
  v uuid := current_setting('test.survey2')::uuid;
  r jsonb;
begin
  -- Totale e minuto pieni, contatore da rifare.
  update public.survey_responses set created_at = now()
  where id in (select id from public.survey_responses where survey_id = v and answers = '{"nota":"x"}' limit 600);
  delete from public.survey_counts where survey_id = v;
  perform set_config('request.headers', '{"x-forwarded-for":"192.0.2.251"}', true);
  r := test.send(t, '{"nota":"x"}');
  assert r ->> 'reason' = 'survey_busy', 'con minuto e totale pieni non vale il limite al minuto: ' || r::text;
  -- Anche la rete oltre il limite.
  insert into public.survey_limits (survey_id, client, kind) select v, public.survey_client(v), 'session' from generate_series(1, 50);
  r := test.send(t, '{"nota":"x"}');
  assert r ->> 'reason' = 'too_many_submissions', 'con rete, minuto e totale pieni non vale il limite per rete: ' || r::text;
  assert not exists (select 1 from public.survey_counts where survey_id = v), 'il totale si conta anche quando basta un limite più leggero';
  -- Libero il minuto, resta il totale.
  update public.survey_responses set created_at = now() - interval '1 day' where survey_id = v and created_at > now() - interval '1 minute';
  perform set_config('request.headers', '{"x-forwarded-for":"192.0.2.252"}', true);
  r := test.send(t, '{"nota":"x"}');
  assert r ->> 'reason' = 'survey_full', 'con il solo totale pieno: ' || r::text;
  assert (select responses from public.survey_counts where survey_id = v) = 60000, 'contatore non rifatto';
  assert (select count(*) from public.survey_responses where survey_id = v) = 60000, 'risposte oltre il tetto';
  assert (select count(*) from public.survey_limits where survey_id = v and kind = 'session' and client = public.survey_client(v)) = 0,
    'una compilazione rifiutata conta per la rete';
end
$$;
set role anon;

\echo 'ok - questionari: visite e inizi solo per i questionari aperti, con limiti per chi visita e al minuto, e oltre i limiti il contatore non cresce'
select set_config('request.headers', '{"x-forwarded-for":"203.0.113.50"}', false);
do $$
begin
  -- random() sceglie le visite che aggiornano il contatore: setseed rende le estrazioni ripetibili.
  -- Seme 0.22: aggiorna solo la terza estrazione.
  perform setseed(0.22);
  perform public.survey_event('TokenDiProvaAperto0001', 'view');
  perform public.survey_event('TokenDiProvaAperto0001', 'view');
  perform public.survey_event('TokenDiProvaAperto0001', 'start');
  perform public.survey_event('TokenDiProvaAperto0001', 'click');
  perform public.survey_event('TokenDiProvaAperto0001', null);
  perform public.survey_event('TokenDiProvaTerzo-0003', 'view');
  perform public.survey_event('TokenCheNonEsiste00000', 'view');
  perform public.survey_event(null, 'view');
end
$$;
reset role;
do $$
declare
  v_survey2 uuid := current_setting('test.survey2')::uuid;
begin
  assert (select count(*) from public.survey_events where survey_id = current_setting('test.survey')::uuid and kind = 'view') = 2, 'visite contate male';
  assert (select count(*) from public.survey_events where survey_id = current_setting('test.survey')::uuid and kind = 'start') = 1, 'inizi contati male';
  assert not exists (select 1 from public.survey_events where survey_id = current_setting('test.survey3')::uuid), 'visita a un questionario chiuso';
  assert (select events from public.survey_event_counts where survey_id = current_setting('test.survey')::uuid) = 20, 'contatore delle visite sbagliato';
  assert not exists (select 1 from public.survey_event_counts where survey_id = current_setting('test.survey3')::uuid), 'contatore per un questionario chiuso';
  assert not exists (select 1 from public.survey_events where survey_id = v_survey2)
     and not exists (select 1 from public.survey_event_counts where survey_id = v_survey2), 'visite del secondo questionario già presenti';
  perform set_config('test.survey_n', (select count(*) from public.survey_responses where survey_id = current_setting('test.survey')::uuid)::text, false);
  -- Dalla stessa rete 298 visite e inizi nell'ultima ora: ne passano altri due, poi non si conta più.
  insert into public.survey_limits (survey_id, client, kind)
  select v_survey2, public.survey_client(v_survey2), case when g % 2 = 0 then 'view' else 'start' end from generate_series(1, 298) g;
end
$$;
set role anon;
do $$
begin
  -- Seme 0.24: le prime tre estrazioni non aggiornano, la quarta sì. Le visite oltre il limite non estraggono.
  perform setseed(0.24);
  perform public.survey_event('TokenDiProvaSecondo_02', 'start');
  perform public.survey_event('TokenDiProvaSecondo_02', 'view');
  perform public.survey_event('TokenDiProvaSecondo_02', 'view');
  perform public.survey_event('TokenDiProvaSecondo_02', 'start');
  perform set_config('request.headers', '{"x-forwarded-for":"203.0.113.51"}', false);
  perform public.survey_event('TokenDiProvaSecondo_02', 'view');
end
$$;
reset role;
do $$
declare
  v_survey2 uuid := current_setting('test.survey2')::uuid;
begin
  assert (select count(*) from public.survey_events where survey_id = v_survey2 and kind = 'start') = 1
     and (select count(*) from public.survey_events where survey_id = v_survey2 and kind = 'view') = 2,
    'limite di 300 visite e inizi all''ora dalla stessa rete: ' || (select count(*) from public.survey_events where survey_id = v_survey2);
  assert (select events from public.survey_event_counts where survey_id = v_survey2) = 0, 'contate le visite oltre il limite per rete';
end
$$;

\if :has_dblink
\echo 'ok - questionari: due visite in contemporanea senza contatore lo fanno nascere una volta sola dal conteggio vero e si registrano entrambe'
create extension dblink schema test;
delete from public.survey_event_counts where survey_id = current_setting('test.survey2')::uuid;
do $$
declare
  v_survey2 uuid := current_setting('test.survey2')::uuid;
  v_conn text := format('host=127.0.0.1 port=%s dbname=%s user=%s', current_setting('port'), current_database(), session_user);
  v_call text := $q$select public.survey_event('TokenDiProvaSecondo_02', 'view')$q$;
  v_pid int;
  i int := 0;
begin
  perform test.dblink_connect('a', v_conn);
  perform test.dblink_connect('b', v_conn);
  -- Seme 0.5: le prime dodici estrazioni non aggiornano il contatore.
  perform test.dblink_exec('a', $q$set role anon; set statement_timeout = '2s'; set request.headers = '{"x-forwarded-for":"203.0.113.60"}'$q$);
  perform test.dblink_exec('b', $q$set role anon; set statement_timeout = '2s'; set request.headers = '{"x-forwarded-for":"203.0.113.61"}'$q$);
  perform x from test.dblink('a', 'select setseed(0.5)') as d(x text);
  perform x from test.dblink('b', 'select setseed(0.5)') as d(x text);
  select p into v_pid from test.dblink('b', 'select pg_backend_pid()') as d(p int);
  perform test.dblink_exec('a', 'begin');
  perform x from test.dblink('a', v_call) as d(x text);
  -- b non vede il contatore di a, ancora da confermare: lo conta da capo e aspetta a sull'inserimento.
  perform test.dblink_send_query('b', v_call);
  while not exists (select 1 from pg_locks where pid = v_pid and not granted) loop
    i := i + 1;
    assert i < 200, 'la seconda visita non aspetta il contatore della prima';
    perform pg_sleep(0.01);
  end loop;
  perform test.dblink_exec('a', 'commit');
  perform x from test.dblink_get_result('b') as d(x text);
  perform test.dblink_disconnect('a');
  perform test.dblink_disconnect('b');
  assert (select count(*) from public.survey_events where survey_id = v_survey2) = 5
     and (select events from public.survey_event_counts where survey_id = v_survey2) = 3,
    format('visite in contemporanea: %s registrate, contatore %s', (select count(*) from public.survey_events where survey_id = v_survey2),
      (select events from public.survey_event_counts where survey_id = v_survey2));
end
$$;

\echo 'ok - questionari: con la riga del contatore bloccata una raffica di visite non aspetta, aspetta solo la visita che lo aggiorna'
do $$
declare
  v_survey2 uuid := current_setting('test.survey2')::uuid;
  v_conn text := format('host=127.0.0.1 port=%s dbname=%s user=%s', current_setting('port'), current_database(), session_user);
  v_call text := $q$select public.survey_event('TokenDiProvaSecondo_02', 'view')$q$;
  v_rows bigint := (select count(*) from public.survey_events where survey_id = current_setting('test.survey2')::uuid);
  v_pid int;
  n int;
  i int := 0;
begin
  perform test.dblink_connect('a', v_conn);
  perform test.dblink_connect('b', v_conn);
  -- Seme 0.16: le prime dieci estrazioni non aggiornano il contatore, l'undicesima sì.
  perform test.dblink_exec('b', $q$set role anon; set statement_timeout = '2s'; set request.headers = '{"x-forwarded-for":"203.0.113.62"}'$q$);
  perform x from test.dblink('b', 'select setseed(0.16)') as d(x text);
  select p into v_pid from test.dblink('b', 'select pg_backend_pid()') as d(p int);
  perform test.dblink_exec('a', 'begin');
  select x into n from test.dblink('a', format('select events from public.survey_event_counts where survey_id = %L for update', v_survey2)) as d(x int);
  for j in 1..10 loop
    perform x from test.dblink('b', v_call) as d(x text);
  end loop;
  assert (select count(*) from public.survey_events where survey_id = v_survey2) = v_rows + 10, 'visite non registrate con la riga del contatore bloccata';
  perform test.dblink_send_query('b', v_call);
  while not exists (select 1 from pg_locks where pid = v_pid and not granted) loop
    i := i + 1;
    assert i < 200, 'la visita che aggiorna il contatore non aspetta la riga bloccata';
    perform pg_sleep(0.01);
  end loop;
  perform test.dblink_exec('a', 'commit');
  perform x from test.dblink_get_result('b') as d(x text);
  perform test.dblink_disconnect('a');
  perform test.dblink_disconnect('b');
  assert (select count(*) from public.survey_events where survey_id = v_survey2) = v_rows + 11
     and (select events from public.survey_event_counts where survey_id = v_survey2) = n + 20,
    format('raffica con la riga bloccata: contatore da %s a %s', n, (select events from public.survey_event_counts where survey_id = v_survey2));
end
$$;
drop extension dblink;
\else
\echo 'saltato - manca dblink: niente prova sul contatore delle visite con due connessioni vere'
\endif

\echo 'ok - questionari: il contatore delle visite cresce di 20 su una visita ogni 20 circa'
do $$
declare
  v uuid := current_setting('test.survey2')::uuid;
  v_before int := (select events from public.survey_event_counts where survey_id = current_setting('test.survey2')::uuid);
  v_rows bigint := (select count(*) from public.survey_events where survey_id = current_setting('test.survey2')::uuid);
  v_step int;
begin
  for i in 1..1000 loop
    perform set_config('request.headers', format('{"x-forwarded-for":"198.51.100.%s"}', i % 100), true);
    perform public.survey_event('TokenDiProvaSecondo_02', 'view');
  end loop;
  v_step := (select events from public.survey_event_counts where survey_id = v) - v_before;
  assert (select count(*) from public.survey_events where survey_id = v) = v_rows + 1000, 'visite non registrate tutte';
  -- In media 50 aggiornamenti su 1000 visite: fuori da 20-90 capita meno di una volta su un milione.
  assert v_step % 20 = 0 and v_step between 400 and 1800, 'contatore cresciuto di ' || v_step || ' su 1000 visite';
end
$$;

do $$
declare
  v_survey2 uuid := current_setting('test.survey2')::uuid;
begin
  -- Fino a 5999 visite nell'ultimo minuto, messe a mano: il contatore si rifà dal conteggio vero.
  insert into public.survey_events (survey_id, kind)
  select v_survey2, 'view' from generate_series(1, 5999 - (select count(*) from public.survey_events where survey_id = v_survey2));
  delete from public.survey_event_counts where survey_id = v_survey2;
end
$$;
set role anon;
do $$
begin
  -- Seme 0.26: la prima estrazione non aggiorna, la seconda sì. Le visite oltre il limite al minuto non estraggono.
  perform setseed(0.26);
  perform set_config('request.headers', '{"x-forwarded-for":"203.0.113.52"}', false);
  perform public.survey_event('TokenDiProvaSecondo_02', 'view');
  perform set_config('request.headers', '{"x-forwarded-for":"203.0.113.53"}', false);
  perform public.survey_event('TokenDiProvaSecondo_02', 'view');
  perform public.survey_event('TokenDiProvaSecondo_02', 'start');
end
$$;
reset role;
do $$
declare
  v_survey2 uuid := current_setting('test.survey2')::uuid;
begin
  assert (select count(*) from public.survey_events where survey_id = v_survey2) = 6000
     and (select count(*) from public.survey_events where survey_id = v_survey2 and kind = 'start') = 1,
    'limite di 6000 visite e inizi al minuto: ' || (select count(*) from public.survey_events where survey_id = v_survey2);
  assert (select events from public.survey_event_counts where survey_id = v_survey2) = 5999,
    'contatore non rifatto dal conteggio vero, o cresciuto oltre il limite al minuto: ' || (select events from public.survey_event_counts where survey_id = v_survey2);
end
$$;

\echo 'ok - questionari: il tetto di 200000 visite e inizi legge il contatore, che nasce dal conteggio vero e dal tetto in su non cambia'
do $$
declare
  t text := 'TokenDiProvaSecondo_02';
  v uuid := current_setting('test.survey2')::uuid;
begin
  -- 199999 visite, tutte fuori dal minuto, e il contatore da rifare.
  update public.survey_events set created_at = now() - interval '1 day' where survey_id = v;
  insert into public.survey_events (survey_id, kind, created_at)
  select v, 'view', now() - interval '1 day' from generate_series(1, 199999 - 6000);
  delete from public.survey_event_counts where survey_id = v;
  perform set_config('request.headers', '{"x-forwarded-for":"203.0.113.54"}', true);
  -- Seme 0.5: la prima estrazione non aggiorna. Seme -0.58: la prima aggiorna.
  perform setseed(0.5);
  perform public.survey_event(t, 'start');
  assert (select count(*) from public.survey_events where survey_id = v) = 200000
     and (select events from public.survey_event_counts where survey_id = v) = 199999
     and exists (select 1 from public.survey_events where survey_id = v and kind = 'start' and created_at > now() - interval '1 minute'),
    'la visita numero 200000 non è registrata, o il contatore non nasce dal conteggio vero';
  update public.survey_event_counts set events = 200000 where survey_id = v;
  perform setseed(-0.58);
  perform public.survey_event(t, 'view');
  perform public.survey_event(t, 'start');
  assert (select count(*) from public.survey_events where survey_id = v) = 200000
     and (select events from public.survey_event_counts where survey_id = v) = 200000,
    'col contatore pieno registrate visite o contatore aggiornato: ' || (select events from public.survey_event_counts where survey_id = v);
  -- Conta il contatore, non le righe: da 199999 la visita passa e l'aggiornamento lo porta oltre il tetto.
  update public.survey_event_counts set events = 199999 where survey_id = v;
  perform setseed(-0.58);
  perform public.survey_event(t, 'view');
  assert (select count(*) from public.survey_events where survey_id = v) = 200001
     and (select events from public.survey_event_counts where survey_id = v) = 200019, 'il tetto non legge il contatore';
  perform setseed(-0.58);
  perform public.survey_event(t, 'view');
  assert (select count(*) from public.survey_events where survey_id = v) = 200001
     and (select events from public.survey_event_counts where survey_id = v) = 200019, 'oltre il tetto registrata una visita o contatore aggiornato';
end
$$;
select set_config('request.headers', '', false);

\echo 'ok - questionari: risposte e imbuto li vede il team con 2FA, cancellano solo admin e membri'
set role authenticated;
select test.login('c');
do $$
declare
  v_survey uuid := current_setting('test.survey')::uuid;
  n int := current_setting('test.survey_n')::int;
begin
  assert n = 612, 'risposte di prova: ' || n;
  assert (select count(*) from public.survey_responses where survey_id = v_survey) = n, 'l''advisor non legge le risposte';
  assert (select count(*) from public.survey_responses where survey_id = v_survey and not completed) = 1, 'l''advisor non vede le compilazioni interrotte';
  assert public.survey_funnel(v_survey) = jsonb_build_object('views', 2, 'starts', 1, 'partial', 1, 'completed', n - 1), 'imbuto: ' || public.survey_funnel(v_survey)::text;
  -- Il rifiuto ora è un codice (docs/PROGETTI.md, «Errori»): solo admin e membri del progetto cancellano.
  perform test.expect_error(format('select public.delete_survey_responses(%L)', v_survey), 'not_allowed', '42501');
  perform test.expect_error(format($q$insert into public.survey_responses (survey_id, answers) values (%L, '{}')$q$, v_survey), 'permission denied');
  perform test.expect_error($q$update public.survey_responses set answers = '{}'$q$, 'permission denied');
  perform test.expect_error('delete from public.survey_responses', 'permission denied');
  perform test.expect_error('select count(*) from public.survey_events', 'permission denied');
  perform test.expect_error('select count(*) from public.survey_limits', 'permission denied');
  perform test.expect_error('select count(*) from public.survey_salts', 'permission denied');
  perform test.expect_error('select count(*) from public.survey_counts', 'permission denied');
  perform test.expect_error(format('insert into public.survey_counts (survey_id, responses) values (%L, 0)', v_survey), 'permission denied');
  perform test.expect_error('update public.survey_counts set responses = 0', 'permission denied');
  perform test.expect_error('delete from public.survey_counts', 'permission denied');
  assert not has_table_privilege('authenticated', 'public.survey_counts', 'select, insert, update, delete, truncate, references, trigger')
     and not has_table_privilege('service_role', 'public.survey_counts', 'select, insert, update, delete, truncate, references, trigger'),
    'il contatore delle risposte è accessibile da fuori';
  perform test.expect_error('select count(*) from public.survey_event_counts', 'permission denied');
  perform test.expect_error(format('insert into public.survey_event_counts (survey_id, events) values (%L, 0)', v_survey), 'permission denied');
  perform test.expect_error('update public.survey_event_counts set events = 0', 'permission denied');
  perform test.expect_error('delete from public.survey_event_counts', 'permission denied');
  assert not has_table_privilege('authenticated', 'public.survey_event_counts', 'select, insert, update, delete, truncate, references, trigger')
     and not has_table_privilege('service_role', 'public.survey_event_counts', 'select, insert, update, delete, truncate, references, trigger'),
    'il contatore delle visite è accessibile da fuori';
  perform test.expect_error(format('select public.survey_client(%L)', v_survey), 'permission denied');
  perform test.expect_error($q$select public.survey_public_questions('{}')$q$, 'permission denied');
end
$$;
select test.login('d');
do $$
begin
  assert (select count(*) from public.survey_responses) = 0, 'un estraneo legge le risposte';
  assert public.survey_funnel(current_setting('test.survey')::uuid) is null, 'un estraneo vede l''imbuto';
  perform test.expect_error(format('select public.delete_survey_responses(%L)', current_setting('test.survey')), 'not_allowed', '42501');
end
$$;
select test.login('a', 'aal1');
do $$
begin
  assert (select count(*) from public.survey_responses) = 0, 'risposte visibili senza 2FA';
  assert public.survey_funnel(current_setting('test.survey')::uuid) is null, 'imbuto visibile senza 2FA';
end
$$;
select test.login('b');
do $$
declare
  v_survey uuid := current_setting('test.survey')::uuid;
  v_survey2 uuid := current_setting('test.survey2')::uuid;
  v_one uuid := (select id from public.survey_responses where survey_id = v_survey order by created_at, id limit 1);
  v_other uuid := (select id from public.survey_responses where survey_id = v_survey2 limit 1);
begin
  assert public.delete_survey_responses(gen_random_uuid()) = 0, 'cancellato qualcosa da un questionario che non esiste';
  assert not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()), 'un questionario che non esiste entra in una fila';
  assert public.delete_survey_responses(v_survey, array[v_one, v_other]) = 1, 'cancellata la risposta di un altro questionario';
  assert test.holds_survey_lock(v_survey) and not test.holds_survey_lock(v_survey2), 'cancellare alcune risposte non passa dalla fila del questionario';
  assert not exists (select 1 from public.survey_responses where id = v_one), 'risposta non cancellata';
  assert exists (select 1 from public.survey_responses where id = v_other), 'risposta di un altro questionario cancellata';
  assert public.delete_survey_responses(v_survey, '{}') = 0, 'un elenco vuoto cancella qualcosa';
  assert public.delete_survey_responses(v_survey2) = 60000, 'non cancellate tutte le risposte';
  assert test.holds_survey_lock(v_survey2), 'cancellare tutte le risposte non passa dalla fila del questionario';
  assert public.survey_funnel(v_survey2) = '{"views":0,"starts":0,"partial":0,"completed":0}'::jsonb, 'visite e inizi non azzerati: ' || public.survey_funnel(v_survey2)::text;
  assert public.survey_funnel(v_survey) ->> 'views' = '2', 'azzerate le visite di un altro questionario';
end
$$;
reset role;
do $$
declare
  v_survey2 uuid := current_setting('test.survey2')::uuid;
begin
  assert not exists (select 1 from public.survey_limits where survey_id = v_survey2), 'limiti non azzerati';
  assert exists (select 1 from public.survey_limits where survey_id = current_setting('test.survey')::uuid), 'azzerati i limiti di un altro questionario';
  assert not exists (select 1 from public.survey_counts where survey_id in (current_setting('test.survey')::uuid, v_survey2)), 'contatori rimasti dopo le cancellazioni';
  assert (select events from public.survey_event_counts where survey_id = current_setting('test.survey')::uuid) = 20
     and (select count(*) from public.survey_events where survey_id = current_setting('test.survey')::uuid) = 3,
    'cancellare alcune risposte tocca visite o contatore delle visite';
  assert (select events from public.survey_event_counts where survey_id = v_survey2) = 0, 'contatore delle visite non azzerato dopo aver cancellato tutto';
  perform set_config('request.headers', '{"x-forwarded-for":"192.0.2.90"}', true);
  assert test.send('TokenDiProvaSecondo_02', '{"nota":"da capo"}') ->> 'status' = 'ok', 'compilazione nuova rifiutata dopo aver cancellato tutto';
  assert (select responses from public.survey_counts where survey_id = v_survey2) = 1, 'contatore non rifatto dopo aver cancellato tutto';
  -- Seme 0.5: la prima estrazione non aggiorna il contatore.
  perform setseed(0.5);
  perform public.survey_event('TokenDiProvaSecondo_02', 'view');
  assert (select events from public.survey_event_counts where survey_id = v_survey2) = 0
     and (select count(*) from public.survey_events where survey_id = v_survey2) = 1, 'il tetto delle visite non riparte da zero dopo aver cancellato tutto';
end
$$;

\if :has_dblink
\echo 'ok - questionari: cancellando tutte le risposte i limiti bloccati da un altra connessione si saltano, senza aspettarla'
create extension dblink schema test;
insert into public.survey_limits (survey_id, client, kind)
select current_setting('test.survey3')::uuid, case when g <= 5 then 'bloccata' else 'libera' end, 'view' from generate_series(1, 20) g;
insert into public.survey_events (survey_id, kind) values (current_setting('test.survey3')::uuid, 'view');
insert into public.survey_event_counts (survey_id, events) values (current_setting('test.survey3')::uuid, 1);
do $$
declare
  v uuid := current_setting('test.survey3')::uuid;
  v_conn text := format('host=127.0.0.1 port=%s dbname=%s user=%s', current_setting('port'), current_database(), session_user);
  n bigint;
begin
  perform test.dblink_connect('a', v_conn);
  perform test.dblink_connect('b', v_conn);
  perform test.dblink_exec('b', format($q$set role authenticated; set statement_timeout = '2s'; set request.jwt.claims = %L$q$,
    json_build_object('sub', test.uid('b'), 'aal', 'aal2', 'role', 'authenticated')));
  perform test.dblink_exec('a', 'begin');
  select x into n from test.dblink('a', format($q$select count(*) from (select 1 from public.survey_limits where survey_id = %L and client = 'bloccata' for update) y$q$, v)) as d(x bigint);
  assert n = 5, 'righe bloccate: ' || n;
  select x into n from test.dblink('b', format('select public.delete_survey_responses(%L)', v)) as d(x int);
  assert n = 0, 'risposte cancellate: ' || n;
  assert (select count(*) from public.survey_limits where survey_id = v and client = 'bloccata') = 5
     and not exists (select 1 from public.survey_limits where survey_id = v and client = 'libera'),
    'limiti cancellati male accanto a righe bloccate';
  assert not exists (select 1 from public.survey_events where survey_id = v)
     and (select events from public.survey_event_counts where survey_id = v) = 0, 'visite rimaste o contatore non azzerato accanto a righe bloccate';
  perform test.dblink_exec('a', 'commit');
  perform test.dblink_disconnect('a');
  perform test.dblink_disconnect('b');
  delete from public.survey_limits where survey_id = v;
end
$$;
drop extension dblink;
\else
\echo 'saltato - manca dblink: niente prova sui limiti bloccati durante una cancellazione'
\endif

\echo 'ok - questionari: con il questionario o l idea nel cestino risposte e link spariscono, e tornano col ripristino'
set role authenticated;
select test.login('a');
do $$
declare
  v_survey uuid := current_setting('test.survey')::uuid;
  v_idea uuid := current_setting('test.sidea')::uuid;
  n int := (select count(*) from public.survey_responses where survey_id = current_setting('test.survey')::uuid);
begin
  assert n > 0, 'nessuna risposta per la prova';
  assert public.delete_item(v_survey, (select version from public.items where id = v_survey)) ->> 'status' = 'ok', 'questionario non archiviato';
  assert (select count(*) from public.survey_responses where survey_id = v_survey) = 0, 'risposte visibili con il questionario nel cestino';
  assert public.survey_funnel(v_survey) is null, 'imbuto visibile con il questionario nel cestino';
  assert public.delete_survey_responses(v_survey) = 0, 'risposte cancellate dal cestino';
  assert not test.holds_survey_lock(v_survey), 'un questionario nel cestino entra nella fila';
  assert public.public_survey('TokenDiProvaAperto0001') ->> 'status' = 'non_trovato', 'link attivo con il questionario nel cestino';
  perform public.restore_item(v_survey);
  assert (select count(*) from public.survey_responses where survey_id = v_survey) = n, 'risposte perse col ripristino';
  assert public.delete_item(v_idea, (select version from public.items where id = v_idea)) ->> 'status' = 'ok', 'idea non archiviata';
  assert (select count(*) from public.survey_responses where survey_id = v_survey) = 0, 'risposte visibili con l''idea nel cestino';
  assert public.public_survey('TokenDiProvaAperto0001') ->> 'status' = 'non_trovato', 'link attivo con l''idea nel cestino';
  perform public.restore_item(v_idea);
  assert (select count(*) from public.survey_responses where survey_id = v_survey) = n, 'risposte perse col ripristino dell''idea';
  assert public.public_survey('TokenDiProvaAperto0001') ->> 'status' = 'aperto', 'link spento dopo il ripristino';
end
$$;

\echo 'ok - questionari: un link nuovo revoca quello vecchio, e cancellare davvero un questionario elimina risposte e visite'
do $$
declare
  v_survey uuid := current_setting('test.survey')::uuid;
  res jsonb;
begin
  res := public.save_item(
    v_survey, (select version from public.items where id = v_survey), 'Turni in reparto', 'aperto',
    test.survey_data('TokenNuovoDopoLaFuga01', current_setting('test.sexp')::uuid), current_setting('test.sidea')::uuid, 'nuovo link'
  );
  assert res ->> 'status' = 'ok', 'link non cambiato: ' || res::text;
  assert public.public_survey('TokenDiProvaAperto0001') ->> 'status' = 'non_trovato', 'il link vecchio funziona ancora';
  assert public.public_survey('TokenNuovoDopoLaFuga01') ->> 'status' = 'aperto', 'il link nuovo non funziona';
end
$$;
reset role;
do $$
declare
  v_closed uuid := current_setting('test.survey3')::uuid;
begin
  insert into public.survey_responses (survey_id, session, answers) values (v_closed, gen_random_uuid(), '{"nota":"x"}');
  insert into public.survey_events (survey_id, kind) values (v_closed, 'view');
  insert into public.survey_counts (survey_id, responses) values (v_closed, 1);
  delete from public.items where id = v_closed;
  assert not exists (select 1 from public.survey_responses where survey_id = v_closed), 'risposte rimaste dopo la cancellazione definitiva';
  assert not exists (select 1 from public.survey_events where survey_id = v_closed), 'visite rimaste dopo la cancellazione definitiva';
  assert not exists (select 1 from public.survey_counts where survey_id = v_closed), 'contatore rimasto dopo la cancellazione definitiva';
end
$$;
set role authenticated;

\echo 'ok - un membro salva partendo dall ultima versione'
select test.login('b');
do $$
declare
  res jsonb;
  r public.revisions;
begin
  res := public.save_item(current_setting('test.idea')::uuid, 1, 'Idea alfa', 'esplorazione', '{"pitch":"due","problem":"p1","risks":"r"}', null, 'aggiornato pitch');
  assert res ->> 'status' = 'ok', 'salvataggio fallito: ' || res::text;
  assert (res -> 'item' ->> 'version')::int = 2, 'versione non incrementata';
  select * into r from public.revisions where item_id = current_setting('test.idea')::uuid and version = 2;
  assert r.op = 'update' and r.author_id = test.uid('b'), 'revisione 2 errata';
  assert r.changed = array['status', 'pitch', 'risks'], 'campi cambiati errati: ' || array_to_string(r.changed, ',');
end
$$;

\echo 'ok - chi salva da una versione vecchia riceve un conflitto'
select test.login('a');
do $$
declare
  res jsonb;
begin
  res := public.save_item(current_setting('test.idea')::uuid, 1, 'X', 'nuova', '{}');
  assert res ->> 'status' = 'conflict', 'conflitto non rilevato';
  assert (res -> 'item' ->> 'version')::int = 2, 'il conflitto deve restituire la versione attuale';
  assert (select title from public.items where id = current_setting('test.idea')::uuid) = 'Idea alfa', 'il conflitto ha sovrascritto';
end
$$;

\echo 'ok - un salvataggio senza modifiche non crea revisioni'
do $$
declare
  n int := (select count(*) from public.revisions);
  res jsonb;
begin
  res := public.save_item(current_setting('test.idea')::uuid, 2, 'Idea alfa', 'esplorazione', '{"risks":"r","pitch":"due","problem":"p1"}');
  assert res ->> 'status' = 'ok' and (res -> 'item' ->> 'version')::int = 2, 'versione cambiata senza modifiche';
  assert (select count(*) from public.revisions) = n, 'revisione creata senza modifiche';
end
$$;

\echo 'ok - un advisor non crea e non modifica le board'
select test.login('c');
do $$
begin
  perform test.expect_error($q$select public.create_item(test.p(), 'idea', 'Idea advisor', 'nuova', '{}')$q$, 'row-level security');
  assert public.save_item(current_setting('test.idea')::uuid, 2, 'Hack', 'nuova', '{}') ->> 'status' = 'forbidden', 'advisor ha modificato';
  assert public.delete_item(current_setting('test.idea')::uuid, 2) ->> 'status' = 'forbidden', 'advisor ha archiviato';
end
$$;

\echo 'ok - un advisor vota e commenta, ma solo a nome proprio'
do $$
declare
  v_score uuid;
  c public.comments;
begin
  v_score := (public.create_item(test.p(), 'score', 'Voti di Advisor', null, '{"scores":{}}')).id;
  assert public.save_item(v_score, 1, 'Voti di Advisor', null, '{"scores":{"x":{"a":4}}}') ->> 'status' = 'ok', 'advisor non riesce a votare';
  insert into public.comments (item_id, body, author_id) values (current_setting('test.idea')::uuid, 'Ottimo', test.uid('a')) returning * into c;
  assert c.author_id = test.uid('c'), 'autore del commento falsificabile';
  perform test.expect_error(format($q$insert into public.comments (item_id, body, ai_task) values (%L, 'x', 'inventato')$q$, current_setting('test.idea')), 'check constraint');
  perform test.expect_error(format($q$insert into public.comments (item_id, body) values (%L, '   ')$q$, current_setting('test.idea')), 'check constraint');
end
$$;

\echo 'ok - un membro ha un solo foglio voti e non tocca quello degli altri'
select test.login('b');
do $$
declare
  v_other uuid := (select id from public.items where kind = 'score' and created_by = test.uid('c'));
  n int;
begin
  assert public.save_item(v_other, 2, 'Hack', null, '{}') ->> 'status' = 'forbidden', 'voti altrui modificati';
  perform public.create_item(test.p(), 'score', 'Voti di Membro', null, '{"scores":{}}');
  perform test.expect_error($q$select public.create_item(test.p(), 'score', 'Secondo', null, '{}')$q$, 'items_one_score_per_member_idx');
  with x as (update public.comments set body = 'hack' where author_id = test.uid('c') returning 1) select count(*) into n from x;
  assert n = 0, 'commento altrui modificato';
end
$$;

\echo 'ok - impegni: chi scrive esegue il controllo delle ore, perché il trigger gira con i suoi permessi'
do $$
begin
  assert current_user = 'authenticated', 'il test non gira come authenticated';
  assert has_function_privilege('public.availability_busy_ok(jsonb)', 'execute'), 'authenticated non esegue availability_busy_ok';
  assert public.availability_busy_ok('{"lun":[9,10],"dom":[0,23]}') and public.availability_busy_ok('{}'), 'ore valide rifiutate';
  assert not public.availability_busy_ok('{"lun":[24]}') and not public.availability_busy_ok('[9]') and not public.availability_busy_ok(null), 'ore non valide accettate';
end
$$;

-- Impegni: le date partono dal lunedì della settimana prossima, così i test non dipendono dal giorno.
\echo 'ok - impegni: un membro crea e salva i propri, anche senza ore segnate, ne ha uno solo e il titolo resta Impegni'
do $$
declare
  v_monday date := current_date - extract(isodow from current_date)::int + 8;
  i public.items;
  res jsonb;
begin
  i := public.create_item(test.p(), 'availability', 'Impegni di Membro', null, '{"busy":{}}', null, 'Primi impegni');
  assert i.version = 1 and i.created_by = test.uid('b') and i.status is null and i.idea_id is null and i.data = '{"busy":{}}'::jsonb,
    'impegni non creati: ' || row_to_json(i)::text;
  assert i.title = 'Impegni', 'titolo non forzato alla creazione: ' || i.title;
  perform test.expect_error($q$select public.create_item(test.p(), 'availability', 'Secondo', null, '{"busy":{}}')$q$, 'items_one_availability_per_member_idx');
  res := public.save_item(i.id, 1, 'Impegni di Membro', null, jsonb_build_object(
    'busy', '{"lun":[9,10],"dom":[0,23]}'::jsonb,
    'until', (v_monday + 60)::text,
    'weeks', jsonb_build_array(
      jsonb_build_object('key', v_monday::text, 'busy', '{"mar":[14]}'::jsonb),
      jsonb_build_object('key', (v_monday + 7)::text, 'busy', '{}'::jsonb)
    )
  ), null, 'Impegni aggiornati');
  assert res ->> 'status' = 'ok' and (res -> 'item' ->> 'version')::int = 2, 'impegni con scadenza e settimane rifiutati: ' || res::text;
  assert res -> 'item' ->> 'title' = 'Impegni', 'titolo non forzato al salvataggio: ' || res::text;
  assert (select array_agg(r.title order by r.version) = array['Impegni', 'Impegni'] and bool_and(not 'title' = any(r.changed))
          from public.revisions r where r.item_id = i.id), 'lo storico degli impegni ha un altro titolo';
  res := public.save_item(i.id, 2, 'Un altro nome', null, res -> 'item' -> 'data');
  assert res ->> 'status' = 'ok' and (res -> 'item' ->> 'version')::int = 2 and res -> 'item' ->> 'title' = 'Impegni',
    'un titolo diverso cambia gli impegni: ' || res::text;
  perform set_config('test.avail_b', i.id::text, false);
end
$$;

\echo 'ok - impegni: un advisor crea e modifica i propri, non quelli degli altri, e non si archiviano'
select test.login('c');
do $$
declare
  v_monday date := current_date - extract(isodow from current_date)::int + 8;
  v_other uuid := current_setting('test.avail_b')::uuid;
  v_other_data jsonb := (select data from public.items where id = current_setting('test.avail_b')::uuid);
  i public.items;
  n int;
begin
  insert into public.items (project_id, kind, title, data, created_by)
  values (test.p(), 'availability', 'Impegni di Advisor', jsonb_build_object('busy', '{"ven":[18,19]}'::jsonb, 'weeks', jsonb_build_array(jsonb_build_object('key', v_monday::text, 'busy', '{}'::jsonb))), test.uid('b'))
  returning * into i;
  assert i.created_by = test.uid('c'), 'impegni creati a nome di un altro';
  assert i.title = 'Impegni', 'titolo non forzato con un insert diretto: ' || i.title;
  perform test.expect_error($q$select public.create_item(test.p(), 'availability', 'Secondo', null, '{"busy":{}}')$q$, 'items_one_availability_per_member_idx');
  assert public.save_item(i.id, 1, 'Impegni di Advisor', null, '{"busy":{"ven":[18]}}') ->> 'status' = 'ok', 'l''advisor non modifica i propri impegni';
  update public.items set title = 'Impegni di Advisor' where id = i.id;
  assert (select title = 'Impegni' and version = 2 from public.items where id = i.id), 'titolo cambiato con un update diretto';
  assert public.save_item(v_other, 2, 'Hack', null, '{"busy":{}}') ->> 'status' = 'forbidden', 'impegni altrui modificati da un advisor';
  with x as (update public.items set data = '{"busy":{}}' where id = v_other returning 1) select count(*) into n from x;
  assert n = 0, 'impegni altrui modificati da un advisor senza RPC';
  assert public.delete_item(i.id, 2) ->> 'status' = 'forbidden', 'impegni archiviati';
  assert (select deleted_at is null and version = 2 from public.items where id = i.id), 'impegni archiviati o cambiati';
  assert (select data = v_other_data and version = 2 from public.items where id = v_other), 'impegni altrui cambiati';
  perform set_config('test.avail_c', i.id::text, false);
end
$$;

\echo 'ok - impegni: il team li vede tutti, ma nessuno modifica o archivia quelli degli altri, nemmeno l admin'
select test.login('a');
do $$
declare
  v_other uuid := current_setting('test.avail_b')::uuid;
  n int;
begin
  assert (select count(*) from public.items where kind = 'availability') = 2, 'il team non vede gli impegni di tutti';
  assert public.save_item(v_other, 2, 'Hack', null, '{"busy":{}}') ->> 'status' = 'forbidden', 'impegni altrui modificati dall''admin';
  with x as (update public.items set data = '{"busy":{}}' where id = v_other returning 1) select count(*) into n from x;
  assert n = 0, 'impegni altrui modificati dall''admin senza RPC';
  assert public.delete_item(v_other, 2) ->> 'status' = 'forbidden', 'impegni altrui archiviati dall''admin';
  with x as (update public.items set deleted_at = now() where id = v_other returning 1) select count(*) into n from x;
  assert n = 0, 'impegni altrui archiviati dall''admin senza RPC';
  assert (select version = 2 and deleted_at is null from public.items where id = v_other), 'impegni altrui cambiati';
end
$$;
select test.login('b');
do $$
declare
  v_other uuid := current_setting('test.avail_c')::uuid;
begin
  assert public.save_item(v_other, 2, 'Hack', null, '{"busy":{}}') ->> 'status' = 'forbidden', 'impegni altrui modificati da un membro';
  assert public.delete_item(v_other, 2) ->> 'status' = 'forbidden', 'impegni altrui archiviati da un membro';
  assert (select version = 2 and data = '{"busy":{"ven":[18]}}'::jsonb from public.items where id = v_other), 'impegni altrui cambiati';
end
$$;

\echo 'ok - impegni: stato e idea rifiutati, solo giorni e ore intere da 0 a 23, scadenza e settimane di lunedì controllate dal database'
select test.login('a');
do $$
declare
  v_monday date := current_date - extract(isodow from current_date)::int + 8;
  v_week jsonb := jsonb_build_object('key', v_monday::text, 'busy', '{"lun":[9]}'::jsonb);
  v_all jsonb := (select jsonb_agg(g) from generate_series(0, 23) g);
  v_bads jsonb[];
  v_bad jsonb;
  v_mode text;
  i public.items;
begin
  assert current_user = 'authenticated', 'il test non gira come authenticated';
  perform test.expect_error($q$select public.create_item(test.p(), 'availability', 'X', 'nuova', '{"busy":{}}')$q$, 'invalid_status', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'availability', 'X', null, '{"busy":{}}', %L)$q$, current_setting('test.idea')), 'idea_not_allowed', '22023');
  v_bads := array[
    '[1,2]', '[]', '"busy"', '9', 'true', 'null',
    '{}', '{"busy":[]}', '{"busy":null}', '{"busy":"lun 9"}',
    '{"busy":{},"free":{}}', '{"busy":{},"note":"x"}',
    '{"busy":{"lunedi":[9]}}', '{"busy":{"mon":[9]}}', '{"busy":{"Lun":[9]}}',
    '{"busy":{"lun":[24]}}', '{"busy":{"lun":[-1]}}', '{"busy":{"lun":[9.5]}}', '{"busy":{"lun":["9"]}}', '{"busy":{"lun":"9"}}',
    '{"busy":{"lun":9}}', '{"busy":{"lun":[null]}}', '{"busy":{"lun":[true]}}', '{"busy":{"lun":[[9]]}}', '{"busy":{"lun":[1e30]}}',
    '{"busy":{},"until":"domani"}', '{"busy":{},"until":20261109}', '{"busy":{},"until":"2026-13-01"}', '{"busy":{},"until":"9/11/2026"}',
    '{"busy":{},"until":"2026-11-09T00:00:00Z"}', '{"busy":{},"until":null}',
    '{"busy":{},"weeks":{}}', '{"busy":{},"weeks":"2026-11-09"}', '{"busy":{},"weeks":null}', '{"busy":{},"weeks":["2026-11-09"]}'
  ]::jsonb[] || array[
    jsonb_build_object('busy', jsonb_build_object('lun', (select jsonb_agg(g % 24) from generate_series(0, 24) g))),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week || jsonb_build_object('key', (v_monday + 1)::text))),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week || jsonb_build_object('key', (v_monday - 1)::text))),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week, v_week)),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week, v_week || '{"busy":{}}')),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', (select jsonb_agg(jsonb_build_object('key', (v_monday + 7 * g)::text, 'busy', '{}'::jsonb)) from generate_series(0, 26) g)),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week || '{"note":"x"}')),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week - 'busy')),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week - 'key')),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week || '{"key":20261109}')),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week || '{"busy":{"lun":[24]}}')),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week || '{"busy":{"lunedi":[9]}}')),
    jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week || '{"busy":[]}'))
  ];
  -- Ogni controllo vale sia con il piano su misura sia con quello generico del trigger.
  foreach v_mode in array array['force_custom_plan', 'force_generic_plan'] loop
    perform set_config('plan_cache_mode', v_mode, true);
    foreach v_bad in array v_bads || array[
      '{"busy":{},"weeks":[{"key":"2026-02-31","busy":{}}]}', '{"busy":{},"until":"2026-02-31"}', '{"busy":{},"until":"2027-02-29"}'
    ]::jsonb[] loop
      begin
        perform public.create_item(test.p(), 'availability', 'X', null, v_bad);
        raise exception 'impegni accettati: %', v_bad;
      exception when others then
        assert sqlerrm = 'invalid_availability' and sqlstate = '22023',
          v_mode || ', messaggio sbagliato per ' || v_bad::text || ': ' || sqlstate || ' ' || sqlerrm;
      end;
    end loop;
  end loop;
  perform set_config('plan_cache_mode', 'auto', true);

  i := public.create_item(test.p(), 'availability', null, null, jsonb_build_object(
    'busy', (select jsonb_object_agg(d, v_all) from unnest(array['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom']) d),
    'until', v_monday::text,
    'weeks', (select jsonb_agg(jsonb_build_object('key', (v_monday + 7 * g)::text, 'busy', jsonb_build_object('dom', v_all))) from generate_series(0, 25) g)
  ));
  assert i.version = 1 and jsonb_array_length(i.data -> 'weeks') = 26 and jsonb_array_length(i.data -> 'busy' -> 'lun') = 24, '24 ore al giorno e 26 settimane rifiutate';
  assert i.title = 'Impegni', 'titolo non forzato senza titolo dal client: ' || i.title;
  perform test.expect_error(format($q$select public.save_item(%L, 1, 'Impegni di Admin', null, '{"busy":{"lun":[24]}}')$q$, i.id), 'invalid_availability', '22023');
  perform test.expect_error(
    format($q$select public.save_item(%L, 1, 'Impegni di Admin', null, %L)$q$, i.id, jsonb_build_object('busy', '{}'::jsonb, 'weeks', jsonb_build_array(v_week || jsonb_build_object('key', (v_monday + 2)::text)))),
    'invalid_availability', '22023'
  );
  assert public.save_item(i.id, 1, 'Impegni di Admin', null, '{"busy":{},"weeks":[]}') ->> 'status' = 'ok', 'impegni vuoti rifiutati';
  assert public.delete_item(i.id, 2) ->> 'status' = 'forbidden', 'impegni archiviati dal proprietario';
  perform set_config('test.avail_a', i.id::text, false);
end
$$;

\echo 'ok - impegni: una scadenza impossibile come il 31 febbraio è rifiutata anche nel salvataggio'
do $$
declare
  v_bad jsonb;
begin
  foreach v_bad in array array['{"busy":{},"until":"2026-02-31"}', '{"busy":{},"until":"2026-04-31"}', '{"busy":{},"until":"0000-01-01"}']::jsonb[] loop
    begin
      perform public.save_item(current_setting('test.avail_a')::uuid, 2, 'Impegni', null, v_bad);
      raise exception 'scadenza accettata: %', v_bad;
    exception when others then
      assert sqlerrm = 'invalid_availability' and sqlstate = '22023', 'messaggio sbagliato per ' || v_bad::text || ': ' || sqlstate || ' ' || sqlerrm;
    end;
  end loop;
  assert (select version = 2 and data = '{"busy":{},"weeks":[]}'::jsonb from public.items where id = current_setting('test.avail_a')::uuid), 'impegni cambiati';
end
$$;

\echo 'ok - impegni: nemmeno il proprietario li mette nel cestino con un update o un insert diretto'
do $$
begin
  perform test.expect_error(
    format($q$update public.items set deleted_at = now() where id = %L$q$, current_setting('test.avail_a')),
    'availability_not_trashable', 'P0001'
  );
  perform test.expect_error(
    $q$insert into public.items (project_id, kind, title, data, deleted_at) values (test.p(), 'availability', 'Impegni', '{"busy":{}}', now())$q$,
    'availability_not_trashable', 'P0001'
  );
  assert (select deleted_at is null and version = 2 from public.items where id = current_setting('test.avail_a')::uuid), 'impegni archiviati senza RPC';
  assert (select count(*) from public.items where kind = 'availability' and created_by = test.uid('a')) = 1, 'impegni creati già nel cestino';
end
$$;

\echo 'ok - impegni: dati che non sono un oggetto rifiutati con un messaggio pulito nel salvataggio, anche con il piano generico'
do $$
declare
  v_mode text;
  v_bad jsonb;
begin
  foreach v_mode in array array['force_custom_plan', 'force_generic_plan'] loop
    perform set_config('plan_cache_mode', v_mode, true);
    foreach v_bad in array array['[1,2]', '[]', '"busy"', '9', 'true', 'null']::jsonb[] loop
      begin
        perform public.save_item(current_setting('test.avail_a')::uuid, 2, 'Impegni', null, v_bad);
        raise exception 'dati non oggetto accettati: %', v_bad;
      exception when others then
        assert sqlerrm = 'invalid_availability' and sqlstate = '22023',
          v_mode || ', errore tecnico per ' || v_bad::text || ': ' || sqlstate || ' ' || sqlerrm;
      end;
    end loop;
  end loop;
  perform set_config('plan_cache_mode', 'auto', true);
  assert (select version = 2 from public.items where id = current_setting('test.avail_a')::uuid), 'impegni cambiati';
end
$$;

\echo 'ok - impegni: senza ruolo nel team o senza 2FA non si vedono e non si creano'
select test.login('d');
do $$
begin
  assert (select count(*) from public.items where kind = 'availability') = 0, 'un estraneo vede gli impegni';
  perform test.expect_error($q$select public.create_item(test.p(), 'availability', 'X', null, '{"busy":{}}')$q$, 'row-level security');
end
$$;
select test.login('c', 'aal1');
do $$
begin
  assert (select count(*) from public.items where kind = 'availability') = 0, 'impegni visibili senza 2FA';
  perform test.expect_error($q$select public.create_item(test.p(), 'availability', 'X', null, '{"busy":{}}')$q$, 'row-level security');
  assert public.save_item(current_setting('test.avail_c')::uuid, 2, 'Impegni di Advisor', null, '{"busy":{}}') ->> 'status' = 'not_found', 'impegni modificati senza 2FA';
end
$$;
select test.login('b');

-- Ore lavorate: le settimane partono dal lunedì di questa settimana a Roma e vanno indietro, così i test non dipendono dal giorno né dal fuso.
\echo 'ok - ore lavorate: un membro crea le sue settimane, una sola per settimana, a nome proprio e con il titolo fisso'
do $$
declare
  v_monday date := test.this_monday();
  v_data jsonb := jsonb_build_object('week', test.this_monday()::text, 'pledge', 600, 'entries', '[]'::jsonb);
  i public.items;
  j public.items;
begin
  assert current_user = 'authenticated' and public.my_role(test.p()) = 'member', 'il test non gira come membro';
  i := public.create_item(test.p(), 'timesheet', 'Ore di Membro', null, v_data, null, 'Prima settimana');
  assert i.version = 1 and i.created_by = test.uid('b') and i.status is null and i.idea_id is null and i.deleted_at is null and i.data = v_data,
    'ore non create: ' || row_to_json(i)::text;
  assert i.title = 'Ore lavorate', 'titolo non forzato alla creazione: ' || i.title;
  insert into public.items (project_id, kind, title, data, created_by)
  values (test.p(), 'timesheet', 'Ore di Admin', jsonb_build_object('week', (v_monday - 7)::text, 'entries', '[{"id":"r1","day":"lun","start":540,"end":600,"area":"prodotto"}]'::jsonb), test.uid('a'))
  returning * into j;
  assert j.created_by = test.uid('b') and j.title = 'Ore lavorate', 'ore create a nome di un altro o con un altro titolo: ' || row_to_json(j)::text;
  perform test.expect_error(format($q$select public.create_item(test.p(), 'timesheet', 'Ore lavorate', null, %L)$q$, v_data - 'pledge'), 'items_one_timesheet_per_week_idx');
  perform test.expect_error(
    format($q$select public.create_item(test.p(), 'timesheet', 'Ore lavorate', null, %L)$q$, jsonb_build_object('week', (v_monday - 7)::text, 'pledge', 0, 'entries', '[]'::jsonb)),
    'items_one_timesheet_per_week_idx'
  );
  assert (select count(*) from public.items where kind = 'timesheet' and created_by = test.uid('b')) = 2, 'settimane del membro sbagliate';
  assert (select r.op = 'create' and r.title = 'Ore lavorate' and r.message = 'Prima settimana' and r.author_id = test.uid('b')
          from public.revisions r where r.item_id = i.id and r.version = 1), 'prima revisione delle ore sbagliata';
  perform test.expect_error(format($q$select public.create_item(test.p(), 'timesheet', 'X', 'nuova', %L)$q$, v_data), 'invalid_status', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'timesheet', 'X', null, %L, %L)$q$, v_data, current_setting('test.idea')), 'idea_not_allowed', '22023');
  perform set_config('test.ts_b', i.id::text, false);
end
$$;

\echo 'ok - ore lavorate: chi le ha create le modifica, ma la settimana e il titolo non cambiano'
do $$
declare
  v_monday date := test.this_monday();
  v_id uuid := current_setting('test.ts_b')::uuid;
  v_data jsonb := jsonb_build_object('week', test.this_monday()::text, 'pledge', 600, 'entries', jsonb_build_array(
    jsonb_build_object('id', 'a1', 'day', 'lun', 'start', 540, 'end', 780, 'area', 'prodotto', 'note', 'Pagina delle ore'),
    jsonb_build_object('id', 'a2', 'day', 'lun', 'start', 780, 'end', 840, 'area', 'clienti')
  ));
  res jsonb;
begin
  res := public.save_item(v_id, 1, 'Ore di Membro', null, v_data, null, 'Ore del lunedì');
  assert res ->> 'status' = 'ok' and (res -> 'item' ->> 'version')::int = 2 and res -> 'item' -> 'data' = v_data, 'il proprietario non salva le sue ore: ' || res::text;
  assert res -> 'item' ->> 'title' = 'Ore lavorate', 'titolo non forzato al salvataggio: ' || res::text;
  assert (select r.changed = array['entries'] and r.author_id = test.uid('b') from public.revisions r where r.item_id = v_id and r.version = 2),
    'revisione del salvataggio sbagliata';
  update public.items set title = 'Altro titolo' where id = v_id;
  assert (select title = 'Ore lavorate' and version = 2 from public.items where id = v_id), 'titolo cambiato con un update diretto';
  perform test.expect_error(
    format($q$select public.save_item(%L, 2, 'Ore lavorate', null, %L)$q$, v_id, v_data || jsonb_build_object('week', (v_monday - 14)::text)),
    'timesheet_week_locked', 'P0001'
  );
  perform test.expect_error(format($q$select public.save_item(%L, 2, 'Ore lavorate', null, %L)$q$, v_id, v_data - 'week'), 'timesheet_week_locked', 'P0001');
  perform test.expect_error(
    format($q$update public.items set data = jsonb_set(data, '{week}', %L) where id = %L$q$, to_jsonb((v_monday - 14)::text), v_id),
    'timesheet_week_locked', 'P0001'
  );
  assert (select version = 2 and data = v_data from public.items where id = v_id), 'ore cambiate';
end
$$;

\echo 'ok - ore lavorate: ognuno ha le sue settimane e nessuno modifica o archivia quelle degli altri, nemmeno l admin'
select test.login('a');
do $$
declare
  v_monday date := test.this_monday();
  v_other uuid := current_setting('test.ts_b')::uuid;
  v_other_data jsonb := (select data from public.items where id = current_setting('test.ts_b')::uuid);
  i public.items;
  n int;
begin
  i := public.create_item(test.p(), 'timesheet', null, null, jsonb_build_object('week', v_monday::text, 'entries', '[]'::jsonb));
  assert i.created_by = test.uid('a') and i.title = 'Ore lavorate' and i.data = jsonb_build_object('week', v_monday::text, 'entries', '[]'::jsonb),
    'l''admin non crea la stessa settimana del membro: ' || row_to_json(i)::text;
  assert (select count(*) from public.items where kind = 'timesheet') = 3, 'il team non vede le ore di tutti';
  assert public.save_item(v_other, 2, 'Ore lavorate', null, v_other_data - 'pledge') ->> 'status' = 'forbidden', 'ore altrui modificate dall''admin';
  with x as (update public.items set data = data - 'pledge' where id = v_other returning 1) select count(*) into n from x;
  assert n = 0, 'ore altrui modificate dall''admin senza RPC';
  assert public.delete_item(v_other, 2) ->> 'status' = 'forbidden', 'ore altrui archiviate dall''admin';
  with x as (update public.items set deleted_at = now() where id = v_other returning 1) select count(*) into n from x;
  assert n = 0, 'ore altrui archiviate dall''admin senza RPC';
  assert public.revert_item(v_other, 1, 2) ->> 'status' = 'forbidden', 'ore altrui riportate indietro dall''admin';
  assert (select version = 2 and deleted_at is null and data = v_other_data from public.items where id = v_other), 'ore altrui cambiate';
  perform set_config('test.ts_a', i.id::text, false);
end
$$;
select test.login('b');
do $$
declare
  v_id uuid := current_setting('test.ts_a')::uuid;
  n int;
begin
  assert public.save_item(v_id, 1, 'Ore lavorate', null, (select data from public.items where id = v_id) || '{"pledge":60}') ->> 'status' = 'forbidden',
    'ore altrui modificate da un membro';
  with x as (update public.items set data = data || '{"pledge":60}' where id = v_id returning 1) select count(*) into n from x;
  assert n = 0, 'ore altrui modificate da un membro senza RPC';
  assert public.delete_item(v_id, 1) ->> 'status' = 'forbidden', 'ore altrui archiviate da un membro';
  assert (select version = 1 and not data ? 'pledge' from public.items where id = v_id), 'ore altrui cambiate';
end
$$;

\echo 'ok - ore lavorate: un advisor le legge tutte, ma non ne crea e non ne modifica'
select test.login('c');
do $$
declare
  v_monday date := test.this_monday();
  v_week jsonb := jsonb_build_object('week', test.this_monday()::text, 'entries', '[]'::jsonb);
  v_id uuid := current_setting('test.ts_b')::uuid;
  n int;
begin
  assert (select count(*) from public.items where kind = 'timesheet') = 3, 'l''advisor non legge le ore del team';
  perform test.expect_error(format($q$select public.create_item(test.p(), 'timesheet', 'Ore lavorate', null, %L)$q$, v_week), 'row-level security');
  perform test.expect_error(
    format($q$insert into public.items (project_id, kind, title, data) values (test.p(), 'timesheet', 'Ore lavorate', %L)$q$, v_week || jsonb_build_object('week', (v_monday - 7)::text)),
    'row-level security'
  );
  assert public.save_item(v_id, 2, 'Ore lavorate', null, (select data from public.items where id = v_id) - 'pledge') ->> 'status' = 'forbidden',
    'ore altrui modificate da un advisor';
  with x as (update public.items set data = data - 'pledge' where kind = 'timesheet' returning 1) select count(*) into n from x;
  assert n = 0, 'ore modificate da un advisor senza RPC';
  assert public.delete_item(v_id, 2) ->> 'status' = 'forbidden', 'ore archiviate da un advisor';
  assert (select count(*) from public.items where kind = 'timesheet' and created_by = test.uid('c')) = 0, 'un advisor ha delle ore';
end
$$;

\echo 'ok - ore lavorate: chi diventa advisor le legge ma non modifica più nemmeno le sue, e torna a farlo da membro'
select test.login('a');
update public.members set role = 'advisor' where user_id = test.uid('b');
select test.login('b');
do $$
declare
  v_monday date := test.this_monday();
  v_id uuid := current_setting('test.ts_b')::uuid;
  v_data jsonb := (select data from public.items where id = current_setting('test.ts_b')::uuid);
  n int;
begin
  assert public.my_role(test.p()) = 'advisor', 'il ruolo non è cambiato';
  assert (select count(*) from public.items where kind = 'timesheet' and created_by = test.uid('b')) = 2, 'da advisor non legge più le sue ore';
  assert public.save_item(v_id, 2, 'Ore lavorate', null, v_data || '{"pledge":0}') ->> 'status' = 'forbidden', 'un advisor modifica le sue ore';
  with x as (update public.items set data = data || '{"pledge":0}' where id = v_id returning 1) select count(*) into n from x;
  assert n = 0, 'un advisor modifica le sue ore senza RPC';
  perform test.expect_error(
    format($q$select public.create_item(test.p(), 'timesheet', 'Ore lavorate', null, %L)$q$, jsonb_build_object('week', (v_monday - 14)::text, 'entries', '[]'::jsonb)),
    'row-level security'
  );
  assert (select version = 2 and data = v_data from public.items where id = v_id), 'ore cambiate da advisor';
end
$$;
select test.login('a');
update public.members set role = 'member' where user_id = test.uid('b');
select test.login('b');
do $$
declare
  v_id uuid := current_setting('test.ts_b')::uuid;
  res jsonb;
begin
  assert public.my_role(test.p()) = 'member', 'il ruolo non è tornato membro';
  res := public.save_item(v_id, 2, 'Ore lavorate', null, (select data from public.items where id = v_id) || '{"pledge":0}');
  assert res ->> 'status' = 'ok' and (res -> 'item' ->> 'version')::int = 3 and res -> 'item' -> 'data' -> 'pledge' = '0'::jsonb,
    'tornato membro non modifica le sue ore: ' || res::text;
end
$$;

\echo 'ok - ore lavorate: non si archiviano, nemmeno dal proprietario con un update o un insert diretto'
do $$
declare
  v_monday date := test.this_monday();
  v_id uuid := current_setting('test.ts_b')::uuid;
begin
  assert public.delete_item(v_id, 3) ->> 'status' = 'forbidden', 'ore archiviate dal proprietario';
  perform test.expect_error(format($q$update public.items set deleted_at = now() where id = %L$q$, v_id), 'timesheet_not_trashable', 'P0001');
  perform test.expect_error(
    format($q$insert into public.items (project_id, kind, title, data, deleted_at) values (test.p(), 'timesheet', 'Ore lavorate', %L, now())$q$,
      jsonb_build_object('week', (v_monday - 21)::text, 'entries', '[]'::jsonb)),
    'timesheet_not_trashable', 'P0001'
  );
  perform test.expect_error(format('delete from public.items where id = %L', v_id), 'permission denied');
  assert (select deleted_at is null and version = 3 from public.items where id = v_id), 'ore archiviate senza RPC';
  assert (select count(*) from public.items where kind = 'timesheet' and created_by = test.uid('b')) = 2, 'ore create già nel cestino';
end
$$;

\echo 'ok - ore lavorate: settimana, ore dichiarate e righe controllate dal database con messaggi puliti, anche con il piano generico'
do $$
declare
  v_monday date := test.this_monday();
  v_week text := (test.this_monday() - 28)::text;
  v_row jsonb := '{"id":"r1","day":"lun","start":540,"end":600,"area":"prodotto"}';
  v_base jsonb;
  v_bads jsonb[];
  v_overlaps jsonb[];
  v_future jsonb[];
  v_bad jsonb;
  v_mode text;
  v_msg text;
  v_expected text;
  v_state text;
begin
  assert extract(isodow from v_week::date) = 1 and v_week::date = v_monday - 28, 'settimana di prova sbagliata';
  v_base := jsonb_build_object('week', v_week, 'entries', '[]'::jsonb);
  v_bads := array[
    '[1,2]', '[]', '"ore"', '9', 'true', 'null', '{}'
  ]::jsonb[] || array[
    v_base - 'week', v_base - 'entries', v_base || '{"note":"x"}', v_base || '{"busy":{}}', v_base || '{"Week":"x"}',
    v_base || '{"week":"domani"}', v_base || '{"week":20261102}', v_base || '{"week":null}', v_base || '{"week":["2026-11-02"]}',
    v_base || '{"week":"2026-11-02T00:00:00Z"}', v_base || '{"week":"2/11/2026"}', v_base || '{"week":"2026-13-02"}', v_base || '{"week":"2026-11-2"}',
    v_base || '{"week":"2026-02-31"}', v_base || '{"week":"2026-04-31"}', v_base || '{"week":"2027-02-29"}', v_base || '{"week":"0000-01-03"}',
    v_base || jsonb_build_object('week', (v_monday - 27)::text), v_base || jsonb_build_object('week', (v_monday - 29)::text),
    v_base || '{"pledge":7}', v_base || '{"pledge":4815}', v_base || '{"pledge":-15}', v_base || '{"pledge":9.5}', v_base || '{"pledge":"600"}',
    v_base || '{"pledge":null}', v_base || '{"pledge":[600]}', v_base || '{"pledge":true}', v_base || '{"pledge":1e30}', v_base || '{"pledge":99990}',
    v_base || '{"entries":{}}', v_base || '{"entries":"r1"}', v_base || '{"entries":null}', v_base || '{"entries":[1]}', v_base || '{"entries":["r1"]}',
    v_base || '{"entries":[null]}', v_base || jsonb_build_object('entries', jsonb_build_array(jsonb_build_array(v_row))),
    v_base || jsonb_build_object('entries', (select jsonb_agg(jsonb_build_object('id', 'r' || g, 'day', (array['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'])[g / 96 + 1],
      'start', (g % 96) * 15, 'end', (g % 96) * 15 + 15, 'area', 'altro')) from generate_series(0, 100) g)),
    v_base || jsonb_build_object('entries', jsonb_build_array(v_row, v_row || '{"day":"mar"}'))
  ];
  foreach v_bad in array array[
    v_row || '{"who":"b"}', v_row || '{"minutes":60}', v_row || '{"Id":"r2"}',
    v_row - 'id', v_row || '{"id":""}', v_row || '{"id":"R1"}', v_row || '{"id":"r-1"}', v_row || '{"id":"r 1"}', v_row || '{"id":"abcdefghijklmnopq"}',
    v_row || '{"id":null}', v_row || '{"id":["r1"]}', v_row || '{"id":"r1\n"}',
    v_row - 'day', v_row || '{"day":"lunedi"}', v_row || '{"day":"Lun"}', v_row || '{"day":"mon"}', v_row || '{"day":1}', v_row || '{"day":null}',
    v_row - 'area', v_row || '{"area":"vendite"}', v_row || '{"area":"Prodotto"}', v_row || '{"area":""}', v_row || '{"area":null}',
    v_row - 'start', v_row - 'end', v_row || '{"start":10}', v_row || '{"end":70}', v_row || '{"start":545}', v_row || '{"end":605}',
    v_row || '{"start":600}', v_row || '{"start":615}', v_row || '{"end":1455}', v_row || '{"start":1440,"end":1455}', v_row || '{"start":1440,"end":1440}',
    v_row || '{"start":-15}', v_row || '{"start":"540"}', v_row || '{"end":"600"}', v_row || '{"start":540.5}', v_row || '{"start":null}',
    v_row || '{"start":true}', v_row || '{"start":1e30}', v_row || '{"end":99990}',
    v_row || jsonb_build_object('note', repeat('x', 141)), v_row || '{"note":5}', v_row || '{"note":null}', v_row || '{"note":{"text":"x"}}', v_row || '{"note":["x"]}'
  ] loop
    v_bads := v_bads || (v_base || jsonb_build_object('entries', jsonb_build_array(v_bad)));
  end loop;
  v_overlaps := array[
    v_base || jsonb_build_object('entries', jsonb_build_array(v_row, v_row || '{"id":"r2","start":570,"end":630}')),
    v_base || jsonb_build_object('entries', jsonb_build_array(v_row || '{"start":540,"end":720}', v_row || '{"id":"r2","start":600,"end":660}')),
    v_base || jsonb_build_object('entries', jsonb_build_array(v_row, v_row || '{"id":"r2"}')),
    v_base || jsonb_build_object('entries', jsonb_build_array(v_row || '{"id":"zz"}', v_row || '{"id":"aa","start":585,"end":645}')),
    v_base || jsonb_build_object('entries', jsonb_build_array(v_row || '{"day":"dom"}', v_row || '{"id":"r2","day":"mar"}', v_row || '{"id":"r3","day":"dom","start":0,"end":1440}'))
  ];
  -- La settimana prossima è sempre futura: now() è lo stesso del trigger per tutta la transazione.
  v_future := array[
    v_base || jsonb_build_object('week', (v_monday + 7)::text),
    v_base || jsonb_build_object('week', (v_monday + 14)::text),
    v_base || jsonb_build_object('week', (v_monday + 7 * 52)::text, 'entries', jsonb_build_array(v_row))
  ];
  -- Ogni controllo vale sia con il piano su misura sia con quello generico del trigger.
  foreach v_mode in array array['force_custom_plan', 'force_generic_plan'] loop
    perform set_config('plan_cache_mode', v_mode, true);
    foreach v_bad in array v_bads || v_overlaps || v_future loop
      v_expected := case
        when v_bad = any (v_overlaps) then 'timesheet_overlap'
        when v_bad = any (v_future) then 'timesheet_future_week'
        else 'invalid_timesheet'
      end;
      -- Una settimana futura viola una regola; righe sbagliate o accavallate sono un valore non valido.
      v_state := case when v_bad = any (v_future) then 'P0001' else '22023' end;
      begin
        perform public.create_item(test.p(), 'timesheet', 'Ore lavorate', null, v_bad);
        raise exception 'ore accettate: %', v_bad;
      exception when others then
        assert sqlerrm = v_expected and sqlstate = v_state,
          v_mode || ', messaggio sbagliato per ' || v_bad::text || ': ' || sqlstate || ' ' || sqlerrm;
      end;
    end loop;
  end loop;
  perform set_config('plan_cache_mode', 'auto', true);
  assert (select count(*) from public.items where kind = 'timesheet' and created_by = test.uid('b')) = 2, 'ore non valide salvate';
end
$$;

\echo 'ok - ore lavorate: un id di riga che non è testo è rifiutato come fa il sito, anche quando come testo sarebbe giusto'
do $$
declare
  v_row jsonb := '{"day":"lun","start":540,"end":600,"area":"prodotto"}';
  v_id jsonb;
  v_week date;
  v_mode text;
  v_got text;
begin
  foreach v_mode in array array['force_custom_plan', 'force_generic_plan'] loop
    perform set_config('plan_cache_mode', v_mode, true);
    foreach v_id in array array['5', '12', '1e3', 'true', 'false']::jsonb[] loop
      assert (v_id #>> '{}') ~ '^[a-z0-9]{1,16}$', 'id di prova sbagliato anche come testo: ' || v_id::text;
      -- Questa settimana c'è già e si salva, quella di quattro settimane fa si crea.
      foreach v_week in array array[test.this_monday(), test.this_monday() - 28] loop
        v_got := test.timesheet_try(jsonb_build_object('week', v_week::text, 'entries', jsonb_build_array(v_row || jsonb_build_object('id', v_id))));
        assert v_got = 'invalid_timesheet', v_mode || ', id ' || v_id::text || ' nella settimana del ' || v_week || ': ' || v_got;
      end loop;
    end loop;
    v_got := test.timesheet_try(jsonb_build_object('week', (test.this_monday() - 28)::text, 'entries', jsonb_build_array(v_row || '{"id":"5"}')));
    assert v_got = 'accettate', v_mode || ', id "5" scritto come testo rifiutato: ' || v_got;
  end loop;
  perform set_config('plan_cache_mode', 'auto', true);
  assert (select version = 3 from public.items where id = current_setting('test.ts_b')::uuid), 'ore cambiate';
  assert (select count(*) from public.items where kind = 'timesheet' and created_by = test.uid('b')) = 2, 'ore con id non testo salvate';
end
$$;

\echo 'ok - ore lavorate: si segna fino a oggi e non un giorno o una settimana che deve ancora venire, con oggi di Roma qualunque fuso abbia la sessione e con il piano generico'
do $$
declare
  v_days text[] := array['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'];
  v_today date := test.today();
  v_monday date := test.this_monday();
  v_dow int := extract(isodow from test.today())::int;
  v_day_msg text := 'timesheet_future_day';
  v_week_msg text := 'timesheet_future_week';
  v_mode text;
  v_zone text;
  v_where text;
  v_local date;
  v_local_monday date;
  v_got text;
  v_expected text;
  v_differs boolean := false;
begin
  -- now() resta lo stesso per tutta la transazione: cambia solo come la sessione legge l'ora.
  -- Kiritimati è già a domani da mezzogiorno circa di Roma, Pago Pago è ancora a ieri fino a mezzogiorno circa:
  -- a qualunque ora almeno una delle due ha una data diversa da Roma.
  foreach v_mode in array array['force_custom_plan', 'force_generic_plan'] loop
    perform set_config('plan_cache_mode', v_mode, true);
    foreach v_zone in array array['Europe/Rome', 'Pacific/Kiritimati', 'America/Los_Angeles', 'Pacific/Pago_Pago', 'UTC'] loop
      execute format('set local time zone %L', v_zone);
      v_where := v_mode || ', ' || v_zone;
      assert current_setting('TimeZone') = v_zone and test.today() = v_today, 'fuso della sessione non cambiato: ' || current_setting('TimeZone');
      v_got := test.timesheet_try(test.timesheet_days(v_monday, array[v_days[v_dow]]));
      assert v_got = 'accettate', v_where || ', ore di oggi rifiutate: ' || v_got;
      v_got := test.timesheet_try(test.timesheet_days(v_monday, v_days[1:v_dow]));
      assert v_got = 'accettate', v_where || ', ore da lunedì a oggi rifiutate: ' || v_got;
      v_got := test.timesheet_try(test.timesheet_days(v_monday - 7, v_days));
      assert v_got = 'accettate', v_where || ', ore di tutta la settimana scorsa rifiutate: ' || v_got;
      -- La domenica non c'è un giorno dopo nella stessa settimana.
      if v_dow < 7 then
        v_got := test.timesheet_try(test.timesheet_days(v_monday, array[v_days[v_dow + 1]]));
        assert v_got = v_day_msg, v_where || ', ore di domani: ' || v_got;
        v_got := test.timesheet_try(test.timesheet_days(v_monday, array[v_days[v_dow], 'dom']));
        assert v_got = v_day_msg, v_where || ', ore di oggi e di domenica: ' || v_got;
      end if;
      v_got := test.timesheet_try(test.timesheet_days(v_monday + 7, '{}'));
      assert v_got = v_week_msg, v_where || ', settimana prossima: ' || v_got;
      v_got := test.timesheet_try(test.timesheet_days(v_monday + 14, array['lun']));
      assert v_got = v_week_msg, v_where || ', tra due settimane: ' || v_got;
      -- Il giorno della sessione conta solo se a Roma è già arrivato.
      v_local := current_date;
      v_differs := v_differs or v_local <> v_today;
      v_local_monday := v_local - extract(isodow from v_local)::int + 1;
      v_expected := case when v_local <= v_today then 'accettate' when v_local_monday = v_monday then v_day_msg else v_week_msg end;
      v_got := test.timesheet_try(test.timesheet_days(v_local_monday, array[v_days[extract(isodow from v_local)::int]]));
      assert v_got = v_expected, v_where || ', ore del ' || v_local || ' con oggi a Roma ' || v_today || ': ' || v_got;
    end loop;
  end loop;
  perform set_config('plan_cache_mode', 'auto', true);
  assert v_differs, 'nessun fuso con una data diversa da Roma: il confronto non prova nulla';
  -- Anche creando la settimana: il controllo viene prima dell'indice che vieta una seconda scheda, quindi oggi passa e si ferma lì.
  set local time zone 'Pacific/Kiritimati';
  if v_dow < 7 then
    begin
      perform public.create_item(test.p(), 'timesheet', 'Ore lavorate', null, test.timesheet_days(v_monday, array[v_days[v_dow + 1]]));
      raise exception 'ore di domani accettate alla creazione';
    exception when others then
      assert sqlerrm = v_day_msg and sqlstate = 'P0001', 'creazione con ore di domani: ' || sqlstate || ' ' || sqlerrm;
    end;
  end if;
  begin
    perform public.create_item(test.p(), 'timesheet', 'Ore lavorate', null, test.timesheet_days(v_monday, array[v_days[v_dow]]));
    raise exception 'seconda scheda della settimana accettata';
  exception when others then
    assert sqlerrm like '%items_one_timesheet_per_week_idx%', 'creazione con ore di oggi: ' || sqlerrm;
  end;
  assert (select version = 3 from public.items where id = current_setting('test.ts_b')::uuid), 'ore cambiate';
  assert (select count(*) from public.items where kind = 'timesheet' and created_by = test.uid('b')) = 2, 'ore di prova salvate';
end
$$;

\echo 'ok - ore lavorate: ai limiti si accettano 100 righe, tutto il giorno, note di 140 caratteri, righe che si toccano e lo stesso orario in giorni diversi'
do $$
declare
  v_week text := (test.this_monday() - 28)::text;
  v_many jsonb := (select jsonb_agg(jsonb_build_object('id', 'r' || g, 'day', (array['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'])[g / 96 + 1],
    'start', (g % 96) * 15, 'end', (g % 96) * 15 + 15, 'area', 'altro')) from generate_series(0, 99) g);
  v_edge jsonb;
  i public.items;
  res jsonb;
begin
  i := public.create_item(test.p(), 'timesheet', null, null, jsonb_build_object('week', v_week, 'pledge', 4800, 'entries', v_many));
  assert i.version = 1 and jsonb_array_length(i.data -> 'entries') = 100 and i.data -> 'pledge' = '4800'::jsonb, '100 righe o 80 ore dichiarate rifiutate';
  v_edge := jsonb_build_object('week', v_week, 'pledge', 0, 'entries', jsonb_build_array(
    jsonb_build_object('id', 'tutto', 'day', 'lun', 'start', 0, 'end', 1440, 'area', 'ricerca', 'note', repeat('x', 140)),
    jsonb_build_object('id', 'm1', 'day', 'mar', 'start', 540, 'end', 600, 'area', 'numeri', 'note', 'Più clienti del previsto, è andata bene'),
    jsonb_build_object('id', 'm2', 'day', 'mar', 'start', 600, 'end', 660, 'area', 'clienti', 'note', ''),
    jsonb_build_object('id', 'm3', 'day', 'mar', 'start', 480, 'end', 540, 'area', 'altro'),
    jsonb_build_object('id', 'm4', 'day', 'mer', 'start', 540, 'end', 600, 'area', 'prodotto'),
    jsonb_build_object('id', 'abcdefghijklmnop', 'day', 'dom', 'start', 1425, 'end', 1440, 'area', 'prodotto')
  ));
  res := public.save_item(i.id, 1, 'Ore lavorate', null, v_edge);
  assert res ->> 'status' = 'ok' and (res -> 'item' ->> 'version')::int = 2 and res -> 'item' -> 'data' = v_edge, 'righe ai limiti rifiutate: ' || res::text;
  res := public.save_item(i.id, 2, 'Ore lavorate', null, jsonb_build_object('week', v_week, 'entries', '[]'::jsonb));
  assert res ->> 'status' = 'ok' and (res -> 'item' ->> 'version')::int = 3, 'senza righe e senza ore dichiarate rifiutate: ' || res::text;
  perform set_config('test.ts_edge', i.id::text, false);
end
$$;

\echo 'ok - ore lavorate: anche nel salvataggio righe, accavallamenti e dati non oggetto danno un messaggio pulito, anche con il piano generico'
do $$
declare
  v_id uuid := current_setting('test.ts_edge')::uuid;
  v_week text := (test.this_monday() - 28)::text;
  v_row jsonb := '{"id":"r1","day":"lun","start":540,"end":600,"area":"prodotto"}';
  v_mode text;
  v_case record;
begin
  foreach v_mode in array array['force_custom_plan', 'force_generic_plan'] loop
    perform set_config('plan_cache_mode', v_mode, true);
    for v_case in
      select * from (values
        (jsonb_build_object('week', v_week, 'entries', jsonb_build_array(v_row || '{"end":1455}')), 'invalid_timesheet', '22023'),
        (jsonb_build_object('week', v_week, 'pledge', 7, 'entries', '[]'::jsonb), 'invalid_timesheet', '22023'),
        (jsonb_build_object('week', v_week, 'entries', '[]'::jsonb, 'extra', 1), 'invalid_timesheet', '22023'),
        (jsonb_build_object('week', v_week, 'entries', jsonb_build_array(v_row, v_row || '{"id":"r2","start":585,"end":615}')), 'timesheet_overlap', '22023'),
        ('[1,2]'::jsonb, 'timesheet_week_locked', 'P0001'),
        ('"ore"'::jsonb, 'timesheet_week_locked', 'P0001'),
        ('null'::jsonb, 'timesheet_week_locked', 'P0001')
      ) as t (data, message, state)
    loop
      begin
        perform public.save_item(v_id, 3, 'Ore lavorate', null, v_case.data);
        raise exception 'ore accettate nel salvataggio: %', v_case.data;
      exception when others then
        assert sqlerrm = v_case.message and sqlstate = v_case.state,
          v_mode || ', messaggio sbagliato per ' || v_case.data::text || ': ' || sqlstate || ' ' || sqlerrm;
      end;
    end loop;
  end loop;
  perform set_config('plan_cache_mode', 'auto', true);
  assert (select version = 3 and data = jsonb_build_object('week', v_week, 'entries', '[]'::jsonb) from public.items where id = v_id), 'ore cambiate';
end
$$;

\echo 'ok - ore lavorate: senza ruolo nel team o senza 2FA non si vedono e non si creano'
select test.login('d');
do $$
begin
  assert (select count(*) from public.items where kind = 'timesheet') = 0, 'un estraneo vede le ore';
  perform test.expect_error(
    format($q$select public.create_item(test.p(), 'timesheet', 'Ore lavorate', null, %L)$q$, jsonb_build_object('week', test.this_monday()::text, 'entries', '[]'::jsonb)),
    'row-level security'
  );
end
$$;
select test.login('b', 'aal1');
do $$
begin
  assert (select count(*) from public.items where kind = 'timesheet') = 0, 'ore visibili senza 2FA';
  assert public.save_item(current_setting('test.ts_b')::uuid, 3, 'Ore lavorate', null, '{}') ->> 'status' = 'not_found', 'ore modificate senza 2FA';
end
$$;
select test.login('b');

\echo 'ok - criteri e griglia del generatore esistono una sola volta e non si archiviano'
do $$
declare
  v_criteria uuid;
begin
  v_criteria := (public.create_item(test.p(), 'criteria', 'Criteri', null, '{"criteria":[]}')).id;
  perform test.expect_error($q$select public.create_item(test.p(), 'criteria', 'Criteri 2', null, '{}')$q$, 'items_singleton_idx');
  assert public.delete_item(v_criteria, 1) ->> 'status' = 'forbidden', 'criteri archiviati';
end
$$;

\echo 'ok - le fotografie della valutazione sono più di una, con un nome, e si archiviano'
do $$
declare
  v_photo uuid;
begin
  v_photo := (public.create_item(test.p(), 'scoresnap', 'Prima della riunione', null, '{"criteria":[],"ideas":[],"votes":{}}')).id;
  perform public.create_item(test.p(), 'scoresnap', 'Dopo la riunione', null, '{}');
  perform test.expect_error($q$select public.create_item(test.p(), 'scoresnap', '  ', null, '{}')$q$, 'title_required', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'scoresnap', 'X', 'nuova', '{}')$q$, 'invalid_status', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'scoresnap', 'X', null, '{}', %L)$q$, current_setting('test.idea')), 'idea_not_allowed', '22023');
  assert public.delete_item(v_photo, 1) ->> 'status' = 'ok', 'fotografia non archiviata';
end
$$;

\echo 'ok - archiviare e ripristinare lascia traccia e blocca le modifiche nel frattempo'
do $$
declare
  v uuid := current_setting('test.idea')::uuid;
begin
  assert public.delete_item(v, 2, 'non serve') ->> 'status' = 'ok', 'archiviazione fallita';
  assert public.save_item(v, 3, 'X', 'nuova', '{}') ->> 'status' = 'deleted', 'salvato un elemento archiviato';
  assert public.restore_item(v, 'ci ripensiamo') ->> 'status' = 'ok', 'ripristino fallito';
  assert public.restore_item(v) ->> 'status' = 'ok', 'il secondo ripristino deve essere innocuo';
  assert (select array_agg(op order by version) from public.revisions where item_id = v) = array['create', 'update', 'delete', 'restore'], 'storico errato';
end
$$;

\echo 'ok - ripristinare una versione crea una nuova revisione, come git revert'
do $$
declare
  v uuid := current_setting('test.idea')::uuid;
  res jsonb;
  r public.revisions;
begin
  res := public.revert_item(v, 1, 4);
  assert res ->> 'status' = 'ok', 'revert fallito: ' || res::text;
  select * into r from public.revisions where item_id = v and version = 5;
  assert r.op = 'revert' and r.message is null and r.reverted_from = 1, 'revisione di revert errata';
  assert (select data from public.items where id = v) = '{"pitch":"uno","problem":"p1"}'::jsonb, 'dati non ripristinati';
  assert public.revert_item(v, 1, 4) ->> 'status' = 'conflict', 'revert da versione vecchia accettato';
  assert public.revert_item(v, 99, 5) ->> 'status' = 'not_found', 'revert verso versione inesistente';
  res := public.save_item(v, 5, 'Idea alfa', 'esplorazione', '{"pitch":"tre"}');
  assert (select op from public.revisions where item_id = v and version = 6) = 'update', 'il flag di revert è rimasto attivo';
end
$$;

\echo 'ok - un update diretto senza RPC non aggira i campi protetti'
do $$
declare
  i public.items;
begin
  update public.items set version = 99, created_by = test.uid('c'), kind = 'canvas', title = 'Idea alfa estesa'
   where id = current_setting('test.idea')::uuid
  returning * into i;
  assert i.version = 7 and i.kind = 'idea' and i.created_by = test.uid('a'), 'campi protetti modificati';
  assert (select message from public.revisions where item_id = i.id and version = 7) is null, 'messaggio inventato';
end
$$;

\echo 'ok - lo storico è immutabile e niente si cancella'
do $$
begin
  perform test.expect_error($q$update public.revisions set message = 'falso'$q$, 'permission denied');
  perform test.expect_error($q$delete from public.revisions$q$, 'permission denied');
  perform test.expect_error($q$insert into public.revisions (item_id, version, op, kind, title, data) select id, 50, 'update', 'idea', 'x', '{}' from public.items limit 1$q$, 'permission denied');
  perform test.expect_error($q$delete from public.items$q$, 'permission denied');
end
$$;

\echo 'ok - ruoli: nessuno si promuove da solo, l admin gestisce il team'
do $$
declare
  n int;
begin
  -- Con i progetti i ruoli li cambia su members solo chi gestisce il progetto: le regole di accesso nascondono la riga
  -- a un membro, quindi l'update non tocca nulla invece di dare errore.
  with x as (update public.members set role = 'admin' where user_id = test.uid('b') returning 1) select count(*) into n from x;
  assert n = 0, 'un membro si è promosso da solo';
  assert (select role from public.members where user_id = test.uid('b')) = 'member', 'il ruolo del membro è cambiato';
  -- Nome e colore stanno nel profilo, uguale in tutti i progetti.
  with x as (update public.profiles set display_name = 'Membro Due' where user_id = test.uid('b') returning 1) select count(*) into n from x;
  assert n = 1, 'il membro non riesce a cambiare il proprio nome';
  with x as (update public.profiles set display_name = 'Hack' where user_id = test.uid('a') returning 1) select count(*) into n from x;
  assert n = 0, 'nome altrui modificato';
  with x as (delete from public.members where user_id = test.uid('c') returning 1) select count(*) into n from x;
  assert n = 0, 'un membro ha rimosso qualcuno';
  perform test.expect_error($q$select public.add_member(test.p(), 'estraneo@test.it', 'Intruso', 'admin')$q$, 'not_allowed', '42501');
end
$$;

select test.login('a');
do $$
declare
  n int;
begin
  with x as (update public.members set role = 'advisor' where user_id = test.uid('b') returning 1) select count(*) into n from x;
  assert n = 1, 'admin non cambia i ruoli';
  perform test.expect_error(format($q$update public.members set role = 'member' where user_id = %L$q$, test.uid('a')), 'last_project_admin', 'P0001');
  with x as (delete from public.members where user_id = test.uid('a') returning 1) select count(*) into n from x;
  assert n = 0, 'admin ha rimosso se stesso';
  perform public.add_member(test.p(), 'estraneo@test.it', 'Nuovo', 'member');
  with x as (delete from public.members where user_id = test.uid('d') returning 1) select count(*) into n from x;
  assert n = 1, 'admin non rimuove un membro';
  perform test.expect_error($q$select public.add_member(test.p(), 'nessuno@test.it', 'X')$q$, 'user_not_found', 'P0002');
end
$$;

\echo 'ok - il registro di sicurezza traccia ingressi, uscite e cambi di ruolo e lo vede solo l admin'
do $$
begin
  assert (select array_agg(event order by id) from public.audit_log where target_id = test.uid('d')) = array['member_added', 'member_removed'], 'ingresso e uscita non tracciati';
  assert exists (
    select 1 from public.audit_log
    where event = 'member_role_changed' and target_id = test.uid('b') and actor_id = test.uid('a')
      and details = '{"from":"member","to":"advisor"}'::jsonb
  ), 'cambio di ruolo non tracciato';
  perform test.expect_error($q$update public.audit_log set event = 'member_added'$q$, 'permission denied');
  perform test.expect_error($q$delete from public.audit_log$q$, 'permission denied');
end
$$;

select test.login('b');
do $$
begin
  assert (select count(*) from public.audit_log) = 0, 'un non admin legge il registro';
  assert (select count(*) from public.ai_usage) = 0, 'ai_usage visibile';
  perform test.expect_error($q$insert into public.ai_usage (user_id, task) values (auth.uid(), 'critique')$q$, 'permission denied');
end
$$;

\echo 'ok - members_overview mostra 2FA e ultimo accesso reale ai membri'
reset role;
update auth.users set last_sign_in_at = now() - interval '3 days' where id = test.uid('c');
insert into auth.sessions (user_id, updated_at, refreshed_at) values (test.uid('c'), now() - interval '2 hours', (now() - interval '1 hour') at time zone 'utc');
select test.login('a');
do $$
begin
  assert (select count(*) from public.members_overview(test.p())) = 3, 'overview incompleta';
  assert (select mfa_enabled from public.members_overview(test.p()) where user_id = test.uid('a')), '2FA non rilevata';
  assert not (select mfa_enabled from public.members_overview(test.p()) where user_id = test.uid('c')), '2FA inventata';
  assert (select last_sign_in_at >= now() - interval '61 minutes' from public.members_overview(test.p()) where user_id = test.uid('c')), 'ultimo accesso fermo al login, rinnovo della sessione ignorato';
end
$$;

\echo 'ok - l ultima attività resta quando la sessione si chiude, al massimo una scrittura ogni pochi minuti, mai per gli estranei'
set role authenticated;
select test.login('c');
select public.touch_activity();
reset role;
delete from auth.sessions where user_id = test.uid('c');
update auth.users set last_sign_in_at = now() - interval '8 days' where id = test.uid('c');
update public.member_activity set last_seen_at = now() - interval '2 minutes' where user_id = test.uid('c');
set role authenticated;
select test.login('c');
select public.touch_activity();
select test.login('d');
select public.touch_activity();
reset role;
do $$
begin
  assert (select last_seen_at between now() - interval '3 minutes' and now() - interval '1 minute' from public.member_activity where user_id = test.uid('c')),
    'attività persa con la sessione, o riscritta troppo spesso';
  assert not exists (select 1 from public.member_activity where user_id = test.uid('d')), 'un estraneo salva la sua attività';
end
$$;
update public.member_activity set last_seen_at = '2100-01-01 00:00:00+00' where user_id = test.uid('c');
set role authenticated;
select test.login('a');
do $$
begin
  assert (select count(*) from public.member_activity) = 0, 'la tabella delle attività si legge direttamente';
  assert (select last_sign_in_at = '2100-01-01 00:00:00+00' from public.members_overview(test.p()) where user_id = test.uid('c')), 'l ultimo accesso ignora l attività salvata';
end
$$;
reset role;
update public.member_activity set last_seen_at = now() where user_id = test.uid('c');
set role authenticated;

\echo 'ok - note: titolo obbligatorio, immagini private solo per il team e orfane trovate dal database'
set role authenticated;
select test.login('a');
do $$
declare
  v_idea text := current_setting('test.idea');
  v_used text := v_idea || '/11111111-1111-4111-8111-111111111111.jpg';
  v_orphan text := v_idea || '/22222222-2222-4222-8222-222222222222.jpg';
begin
  perform test.expect_error($q$select public.create_item(test.p(), 'note', '  ', null, '{}', current_setting('test.idea')::uuid)$q$, 'title_required', '22023');
  perform public.create_item(test.p(), 'note', 'Riunione', null, jsonb_build_object('body', 'Lavagna: ![foto](immagine:' || v_used || ')'), v_idea::uuid, null);
  insert into storage.objects (bucket_id, name) values ('note-immagini', v_used), ('note-immagini', v_orphan);
  perform test.expect_error($q$insert into storage.objects (bucket_id, name) values ('note-immagini', 'cartella/foto.png')$q$, 'row-level security');
  assert (select array_agg(x) from public.note_image_orphans(test.p(), array[v_used, v_orphan]) x) = array[v_orphan], 'immagine con puntatore considerata orfana';
  assert (select count(*) from public.note_image_orphans(test.p())) = 0, 'immagini appena caricate considerate orfane';
end
$$;
select test.login('c');
do $$
begin
  assert (select count(*) from storage.objects where bucket_id = 'note-immagini') = 2, 'l''advisor non vede le immagini';
  insert into storage.objects (bucket_id, name) values ('note-immagini', current_setting('test.idea') || '/33333333-3333-4333-8333-333333333333.jpg');
  perform test.expect_error($q$insert into storage.objects (bucket_id, name) values ('note-immagini', 'x/y.jpg')$q$, 'row-level security');
  assert (select count(*) from public.note_image_orphans(test.p(), array['x'])) = 0, 'l''advisor cerca immagini da cancellare';
end
$$;
select test.login('a', 'aal1');
do $$
begin
  assert (select count(*) from storage.objects) = 0, 'immagini visibili senza 2FA';
end
$$;

\echo 'ok - spese: forma di gruppi e movimenti controllata dal database, scontrini privati e mai considerati orfani'
set role authenticated;
select test.login('a');
do $$
declare
  v_people jsonb := '[{"id":"a","name":"Anna","member":"00000000-0000-0000-0000-00000000000a"},{"id":"b","name":"Bruno"}]';
  v_group uuid;
  v_move jsonb;
  v_receipt text;
  m public.items;
begin
  perform test.expect_error($q$select public.create_item(test.p(), 'expensegroup', '  ', null, '{"currency":"EUR","people":[]}')$q$, 'title_required', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'expensegroup', 'G', 'aperto', '{"currency":"EUR","people":[]}')$q$, 'invalid_status', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expensegroup', 'G', null, '{"currency":"EUR","people":[]}', %L)$q$, current_setting('test.idea')), 'idea_not_allowed', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'expensegroup', 'G', null, '{"currency":"euro","people":[]}')$q$, 'invalid_expense_group', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'expensegroup', 'G', null, '{"currency":"EUR"}')$q$, 'invalid_expense_group', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'expensegroup', 'G', null, '{"currency":"EUR","people":"Anna"}')$q$, 'invalid_expense_group', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'expensegroup', 'G', null, '{"currency":"EUR","people":[{"id":"A B","name":"Anna"}]}')$q$, 'invalid_expense_group', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'expensegroup', 'G', null, '{"currency":"EUR","people":[{"id":"a","name":"  "}]}')$q$, 'invalid_expense_group', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'expensegroup', 'G', null, '{"currency":"EUR","people":[{"id":"a","name":"Anna","member":"x"}]}')$q$, 'invalid_expense_group', '22023');
  perform test.expect_error($q$select public.create_item(test.p(), 'expensegroup', 'G', null, '{"currency":"EUR","people":["Anna"]}')$q$, 'invalid_expense_group', '22023');
  perform test.expect_error(
    format($q$select public.create_item(test.p(), 'expensegroup', 'G', null, %L)$q$, jsonb_build_object('currency', 'EUR', 'people', (select jsonb_agg(jsonb_build_object('id', 'p' || g, 'name', 'P')) from generate_series(1, 51) g))),
    'invalid_expense_group', '22023'
  );
  v_group := (public.create_item(test.p(), 'expensegroup', 'Costi', null, jsonb_build_object('currency', 'EUR', 'people', v_people))).id;
  perform set_config('test.egroup', v_group::text, false);

  v_move := jsonb_build_object('group', v_group, 'type', 'spesa', 'amount', 1250, 'currency', 'USD', 'rate', 0.912346, 'date', '2026-10-31', 'paid_by', 'a',
    'split', jsonb_build_object('mode', 'parti', 'shares', jsonb_build_object('a', 1, 'b', 1)), 'category', 'software');
  m := public.create_item(test.p(), 'expense', 'Dominio', null, v_move);
  assert m.version = 1 and m.idea_id is null, 'movimento non creato';
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', '', null, %L)$q$, v_move), 'title_required', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"type":"regalo"}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"amount":0}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"amount":12.5}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"amount":"1250"}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"currency":"usd"}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"rate":0}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"rate":"uno"}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"date":"2026-13-01"}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"paid_by":"A B"}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"split":{"mode":"tutti","shares":{}}}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"split":{"mode":"parti","shares":[]}}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"receipt":"https://altro.example/x.jpg"}'), 'invalid_expense', '22023');
  -- L'etichetta aziendale: solo true e solo su una spesa. La spesa di prova si annulla, così i conteggi che seguono non cambiano.
  begin
    assert (public.create_item(test.p(), 'expense', 'Server', null, v_move || '{"business":true}')).data -> 'business' = 'true'::jsonb, 'spesa aziendale non salvata';
    raise exception 'annulla la spesa di prova' using errcode = 'ZZ001';
  exception when sqlstate 'ZZ001' then
    null;
  end;
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"business":false}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"business":"true"}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"type":"rimborso","business":true}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"type":"entrata","business":true}'), 'invalid_expense', '22023');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || jsonb_build_object('group', current_setting('test.idea'))), 'expense_group_not_found', 'P0002');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move - 'group'), 'expense_group_not_found', 'P0002');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move || '{"group":"non-un-uuid"}'), 'expense_group_not_found', 'P0002');

  v_receipt := v_group || '/44444444-4444-4444-8444-444444444444.jpg';
  insert into storage.objects (bucket_id, name) values ('note-immagini', v_receipt);
  perform public.save_item(m.id, 1, 'Dominio', null, v_move || jsonb_build_object('receipt', v_receipt), null, 'scontrino');
  assert (select count(*) from public.note_image_orphans(test.p(), array[v_receipt])) = 0, 'scontrino di una spesa considerato orfano';
  perform public.delete_item(m.id, 2, 'nel cestino');
  assert (select count(*) from public.note_image_orphans(test.p(), array[v_receipt])) = 0, 'scontrino di una spesa nel cestino considerato orfano';
  perform public.restore_item(m.id, 'ripristino');
  perform public.delete_item(v_group, 1, 'gruppo nel cestino');
  perform test.expect_error(format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, v_move), 'expense_group_not_found', 'P0002');
  perform public.save_item(m.id, 4, 'Dominio .it', null, v_move || jsonb_build_object('receipt', v_receipt), null, 'stesso gruppo');
  perform public.restore_item(v_group, 'ripristino');
end
$$;
select test.login('c');
do $$
begin
  perform test.expect_error(
    format($q$select public.create_item(test.p(), 'expense', 'X', null, %L)$q$, jsonb_build_object('group', current_setting('test.egroup'), 'type', 'spesa', 'amount', 100, 'currency', 'EUR', 'rate', 1, 'date', '2026-10-31', 'paid_by', 'a', 'split', '{"mode":"parti","shares":{"a":1}}'::jsonb)),
    'row-level security'
  );
  assert (select count(*) from public.items where kind in ('expensegroup', 'expense')) = 2, 'l''advisor non vede le spese';
end
$$;
select test.login('a', 'aal1');
do $$
begin
  assert (select count(*) from public.items where kind = 'expense') = 0, 'spese visibili senza 2FA';
end
$$;
reset role;

\echo 'ok - questionari: immagine della copertina nello spazio pubblico, caricata solo da chi modifica, orfane trovate dal database'
reset role;
do $$
begin
  assert (select public and file_size_limit = 1048576 and allowed_mime_types = array['image/jpeg'] from storage.buckets where id = 'questionari-immagini'), 'spazio delle immagini dei questionari';
  assert not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and cmd = 'SELECT' and qual like '%questionari-immagini%'), 'regola di lettura: si potrebbero elencare i file';
end
$$;
set role authenticated;
select test.login('a');
-- Con i progetti la prima cartella dice il progetto dell'immagine: la cartella di prova (che non era nulla) diventa
-- quella del questionario «Seconda», che usa una delle immagini come copertina e un'altra per il grazie.
do $$
declare
  v_survey uuid := current_setting('test.survey2')::uuid;
  v_used text := current_setting('test.survey2') || '/bbbbbbbb-0000-4000-8000-000000000002.jpg';
  v_orphan text := current_setting('test.survey2') || '/cccccccc-0000-4000-8000-000000000003.jpg';
  v_thanks text := current_setting('test.survey2') || '/eeeeeeee-0000-4000-8000-000000000005.jpg';
  s public.items;
begin
  select * into s from public.items where id = v_survey;
  assert public.save_item(v_survey, s.version, s.title, s.status, s.data || jsonb_build_object(
    'cover', jsonb_build_object('path', v_used), 'thanks_image', jsonb_build_object('path', v_thanks)
  ), s.idea_id) ->> 'status' = 'ok', 'immagini del questionario non salvate';
  insert into storage.objects (bucket_id, name) values ('questionari-immagini', v_used), ('questionari-immagini', v_orphan), ('questionari-immagini', v_thanks);
  assert (select count(*) from public.survey_image_orphans(test.p(), array[v_thanks])) = 0, 'immagine del grazie considerata orfana';
  perform test.expect_error($q$insert into storage.objects (bucket_id, name) values ('questionari-immagini', 'cartella/foto.png')$q$, 'row-level security');
  assert (select array_agg(x) from public.survey_image_orphans(test.p(), array[v_used, v_orphan]) x) = array[v_orphan], 'immagine in uso considerata orfana';
  assert (select count(*) from public.survey_image_orphans(test.p())) = 0, 'immagini appena caricate considerate orfane';
end
$$;
select test.login('c');
do $$
begin
  perform test.expect_error(
    format($q$insert into storage.objects (bucket_id, name) values ('questionari-immagini', %L)$q$, current_setting('test.survey2') || '/dddddddd-0000-4000-8000-000000000004.jpg'),
    'row-level security'
  );
  assert (select count(*) from public.survey_image_orphans(test.p(), array['x'])) = 0, 'l''advisor cerca immagini da cancellare';
end
$$;

\echo 'ok - chat: una sola Generale, scrivono anche gli advisor, ognuno modifica i suoi messaggi, non letti per persona'
set role authenticated;
select test.login('a');
do $$
declare
  v_general uuid := (select id from public.chats where is_general);
  v_topic uuid;
  v_msg uuid;
begin
  assert v_general is not null, 'manca la chat Generale';
  insert into public.chats (project_id, title, is_general, idea_id) values (test.p(), '  Nutrizione  ', true, current_setting('test.idea')::uuid) returning id into v_topic;
  assert (select count(*) from public.chats where is_general) = 1, 'creata una seconda chat Generale';
  assert (select title from public.chats where id = v_topic) = 'Nutrizione', 'titolo non ripulito';
  perform test.expect_error(format($q$insert into public.chats (project_id, title, idea_id) values (test.p(), 'x', %L)$q$, v_topic), 'chat_idea_not_found', 'P0002');
  update public.chats set archived_at = now() where id = v_general;
  assert (select archived_at from public.chats where id = v_general) is null, 'archiviata la chat Generale';
  insert into public.chat_messages (chat_id, body, author_id) values (v_topic, 'Ciao', test.uid('c')) returning id into v_msg;
  assert (select author_id from public.chat_messages where id = v_msg) = test.uid('a'), 'autore falsificato';
  perform set_config('test.topic', v_topic::text, false);
  perform set_config('test.msg', v_msg::text, false);
end
$$;
select test.login('c');
do $$
declare
  v_topic uuid := current_setting('test.topic')::uuid;
  v_mine uuid;
begin
  insert into public.chat_messages (chat_id, body) values (v_topic, 'Foto: ![lavagna](immagine:' || current_setting('test.idea') || '/33333333-3333-4333-8333-333333333333.jpg)') returning id into v_mine;
  update public.chat_messages set body = 'cambiato' where id = current_setting('test.msg')::uuid;
  assert (select body from public.chat_messages where id = current_setting('test.msg')::uuid) = 'Ciao', 'modificato il messaggio di un altro';
  perform set_config('test.mine', v_mine::text, false);
  declare
    v_reply uuid;
    v_elsewhere uuid;
  begin
    insert into public.chat_messages (chat_id, body, reply_to) values (v_topic, 'Rispondo', current_setting('test.msg')::uuid) returning id into v_reply;
    assert (select reply_to from public.chat_messages where id = v_reply) = current_setting('test.msg')::uuid, 'risposta non collegata';
    insert into public.chat_messages (chat_id, body) select id, 'Altrove' from public.chats where is_general returning id into v_elsewhere;
    perform test.expect_error(format($q$insert into public.chat_messages (chat_id, body, reply_to) values (%L, 'x', %L)$q$, v_topic, v_elsewhere), 'reply_other_chat', 'P0001');
    update public.chat_messages set reply_to = v_elsewhere, body = 'Rispondo meglio' where id = v_reply;
    assert (select reply_to from public.chat_messages where id = v_reply) = current_setting('test.msg')::uuid, 'risposta spostata su un altro messaggio';
  end;
end
$$;
select test.login('a');
do $$
declare
  v_topic uuid := current_setting('test.topic')::uuid;
  v_img text := current_setting('test.idea') || '/33333333-3333-4333-8333-333333333333.jpg';
begin
  assert (select unread from public.chat_overview(test.p()) where chat_id = v_topic) = 2, 'non letti sbagliati';
  perform public.mark_chat_read(v_topic);
  assert (select unread from public.chat_overview(test.p()) where chat_id = v_topic) = 0, 'lettura non registrata';
  assert (select count(*) from public.note_image_orphans(test.p(), array[v_img])) = 0, 'immagine di un messaggio considerata orfana';
end
$$;
select test.login('c');
do $$
begin
  update public.chat_messages set deleted_at = now() where id = current_setting('test.mine')::uuid;
  assert (select body from public.chat_messages where id = current_setting('test.mine')::uuid) = 'eliminato', 'il testo eliminato resta nel database';
  perform test.expect_error(format($q$update public.chat_messages set body = 'di nuovo' where id = %L$q$, current_setting('test.mine')), 'message_deleted', 'P0001');
end
$$;
select test.login('a');
do $$
begin
  assert (select count(*) from public.note_image_orphans(test.p(), array[current_setting('test.idea') || '/33333333-3333-4333-8333-333333333333.jpg'])) = 1, 'immagine di un messaggio eliminato non considerata orfana';
  update public.chats set archived_at = now() where id = current_setting('test.topic')::uuid;
  perform test.expect_error(format($q$insert into public.chat_messages (chat_id, body) values (%L, 'tardi')$q$, current_setting('test.topic')), 'chat_archived', 'P0001');
end
$$;
select test.login('a', 'aal1');
do $$
begin
  assert (select count(*) from public.chats) = 0, 'chat visibili senza 2FA';
  assert (select count(*) from public.chat_messages) = 0, 'messaggi visibili senza 2FA';
end
$$;

\echo 'ok - menzioni: create dal database, solo per chi è taggato, mai per chi scrive, lette e rimosse con il messaggio'
set role authenticated;
select test.login('c');
do $$
declare
  v_msg uuid;
begin
  insert into public.chat_messages (chat_id, body)
  select id, 'Ciao @[Admin], guarda ![foto](immagine:x/y.jpg) e @[Nessuno] e @[Advisor]' from public.chats where is_general
  returning id into v_msg;
  assert (select count(*) from public.mentions) = 0, 'chi scrive vede menzioni sue o di altri';
  perform set_config('test.mention_msg', v_msg::text, false);
  perform test.expect_error($q$insert into public.mentions (user_id, source, source_id) values (auth.uid(), 'chat', gen_random_uuid())$q$, 'permission denied');
end
$$;
select test.login('a');
do $$
begin
  assert (select count(*) from public.mentions where source = 'chat') = 1, 'menzione in chat mancante';
  assert (select excerpt from public.mentions where source = 'chat') = 'Ciao @Admin, guarda [immagine] e @Nessuno e @Advisor', 'estratto sbagliato';
  perform public.mark_mentions_read(test.p());
  assert (select read_at from public.mentions where source = 'chat') is not null, 'menzione non segnata come letta';
  insert into public.comments (item_id, body) values (current_setting('test.idea')::uuid, 'Avviso @[tutti]');
  perform public.create_item(test.p(), 'note', 'Riunione', null, '{"body":"Riunione\n\n@[Advisor] porta i dati"}'::jsonb, current_setting('test.idea')::uuid, null);
  assert (select count(*) from public.mentions where source <> 'chat') = 0, 'menzionato da se stesso';
end
$$;
select test.login('c');
do $$
begin
  assert (select count(*) from public.mentions where source = 'comment') = 1, '@[tutti] non arriva';
  assert (select count(*) from public.mentions where source = 'note') = 1, 'menzione nella nota mancante';
  assert (select count(*) from public.mentions where user_id <> auth.uid()) = 0, 'menzioni altrui visibili';
  update public.chat_messages set deleted_at = now() where id = current_setting('test.mention_msg')::uuid;
end
$$;
select test.login('a');
do $$
begin
  assert (select count(*) from public.mentions where source = 'chat') = 0, 'menzione di un messaggio eliminato ancora presente';
end
$$;

\echo 'ok - preferenze email: accese di default, ognuno cambia solo le proprie e solo con 2FA'
select test.login('b');
do $$
declare
  r public.email_prefs;
begin
  assert (select bool_and(c.relrowsecurity) from pg_class c where c.oid in ('public.email_prefs'::regclass, 'public.email_weekly'::regclass)), 'RLS mancante sulle tabelle delle email';
  assert (select count(*) from public.email_prefs) = 0, 'preferenze presenti prima di sceglierle';
  r := public.set_email_prefs(false, null);
  assert r.user_id = test.uid('b') and not r.mentions and r.weekly, 'preferenza non salvata: ' || row_to_json(r)::text;
  r := public.set_email_prefs(null, false);
  assert not r.mentions and not r.weekly, 'la seconda scelta ha cambiato la prima';
  r := public.set_email_prefs(true);
  assert r.mentions and not r.weekly, 'riaccensione sbagliata';
  perform test.expect_error($q$insert into public.email_prefs (user_id) values (auth.uid())$q$, 'permission denied');
  perform test.expect_error($q$update public.email_prefs set weekly = true$q$, 'permission denied');
  perform test.expect_error($q$select count(*) from public.email_weekly$q$, 'permission denied');
  perform test.expect_error($q$select count(*) from public.notify_recipients()$q$, 'permission denied');
  perform test.expect_error($q$select public.notify_claim_mentions(array[1::bigint])$q$, 'permission denied');
end
$$;
select test.login('a');
do $$
begin
  assert (select count(*) from public.email_prefs) = 0, 'preferenze altrui visibili';
  perform public.set_email_prefs(false);
  assert (select count(*) from public.email_prefs) = 1, 'la propria riga non si vede';
end
$$;
-- Senza 2FA o senza progetto il rifiuto è il codice not_allowed (docs/PROGETTI.md, «Errori»), non più una frase.
select test.login('a', 'aal1');
do $$
begin
  perform test.expect_error('select public.set_email_prefs(true, true)', 'not_allowed', '42501');
end
$$;
select test.login('d');
do $$
begin
  perform test.expect_error('select public.set_email_prefs(true, true)', 'not_allowed', '42501');
end
$$;
reset role;
set role anon;
do $$
begin
  perform test.expect_error('select public.set_email_prefs(true, true)', 'permission denied');
end
$$;
reset role;
do $$
begin
  assert (select mentions and not weekly from public.email_prefs where user_id = test.uid('b')), 'preferenze di b cambiate da altri';
  assert (select not mentions and weekly from public.email_prefs where user_id = test.uid('a')), 'preferenze di a sbagliate';
  assert not exists (select 1 from public.email_prefs where user_id = test.uid('d')), 'un estraneo ha salvato preferenze';
end
$$;

\echo 'ok - email: le funzioni di invio le chiama solo la chiave di servizio, destinatari solo membri con 2FA'
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.notify_recipients()', 'public.notify_pending_mentions(timestamptz)', 'public.notify_claim_mentions(bigint[])',
    'public.notify_release_mentions(bigint[])', 'public.notify_claim_weekly(uuid, uuid, date)', 'public.notify_release_weekly(uuid, uuid, date)',
    'public.notify_weekly_data(uuid, timestamptz)'
  ] loop
    assert not has_function_privilege('anon', f, 'execute'), f || ' eseguibile da anon';
    assert not has_function_privilege('authenticated', f, 'execute'), f || ' eseguibile da authenticated';
    assert has_function_privilege('service_role', f, 'execute'), f || ' non eseguibile dalla funzione';
  end loop;
  foreach f in array array['anon', 'authenticated', 'service_role'] loop
    assert not has_function_privilege(f, 'public.notify_call(text)', 'execute'), 'notify_call eseguibile da ' || f;
  end loop;
end
$$;
insert into auth.mfa_factors (user_id, status) values (test.uid('b'), 'verified'), (test.uid('c'), 'unverified');
grant usage on schema test to service_role;
grant execute on all functions in schema test to service_role;
set role service_role;
do $$
begin
  assert (select array_agg(user_id order by user_id) from public.notify_recipients()) = array[test.uid('a'), test.uid('b')], 'destinatari sbagliati';
  assert (select email = 'admin@test.it' and not mentions and weekly from public.notify_recipients() where user_id = test.uid('a')), 'email o preferenze di a sbagliate';
  assert (select mentions and not weekly from public.notify_recipients() where user_id = test.uid('b')), 'preferenze di b ignorate';
end
$$;

\echo 'ok - menzioni per email: dettagli per il link, segnate una volta sola, le lette non partono, le rifiutate tornano da inviare'
do $$
declare
  v_ids bigint[];
  v_claimed bigint[];
  m record;
begin
  select array_agg(id order by id) into v_ids from public.notify_pending_mentions(now() - interval '1 day');
  assert array_length(v_ids, 1) >= 3, 'le menzioni nate dopo l''installazione devono essere da inviare';
  select * into m from public.notify_pending_mentions(now() - interval '1 day') where source = 'comment' and user_id = test.uid('b');
  assert m.author_name = 'Admin' and m.item_kind = 'idea' and m.item_title = 'Idea alfa estesa' and m.excerpt = 'Avviso @tutti', 'dettagli della menzione: ' || row_to_json(m)::text;
  assert (select count(*) from public.notify_pending_mentions(now() + interval '1 minute')) = 0, 'filtro per data ignorato';
  update public.mentions set read_at = now() where id = v_ids[1];
  select array_agg(id order by id) into v_claimed from public.notify_claim_mentions(v_ids);
  assert v_claimed = v_ids[2:], 'segnata anche una menzione letta';
  assert (select count(*) from public.notify_claim_mentions(v_ids)) = 0, 'menzioni segnate due volte';
  assert (select count(*) from public.notify_pending_mentions(now() - interval '1 day')) = 0, 'menzioni segnate ancora da inviare';
  perform public.notify_release_mentions(v_claimed);
  assert (select array_agg(id order by id) from public.notify_pending_mentions(now() - interval '1 day')) = v_claimed, 'le rifiutate non tornano da inviare';
end
$$;

\echo 'ok - riepilogo settimanale: uno per persona e per settimana, si può riprovare solo dopo un rifiuto'
do $$
begin
  assert public.notify_claim_weekly(test.uid('a'), test.p(), '2026-11-02'), 'primo riepilogo non segnato';
  assert not public.notify_claim_weekly(test.uid('a'), test.p(), '2026-11-02'), 'riepilogo segnato due volte';
  assert public.notify_claim_weekly(test.uid('b'), test.p(), '2026-11-02'), 'il riepilogo di un altro blocca';
  perform public.notify_release_weekly(test.uid('a'), test.p(), '2026-11-02');
  assert public.notify_claim_weekly(test.uid('a'), test.p(), '2026-11-02'), 'dopo un rifiuto non si riprova';
  assert public.notify_claim_weekly(test.uid('a'), test.p(), '2026-11-09'), 'la settimana dopo non parte';
  assert (select count(*) from public.email_weekly where user_id = test.uid('a')) = 2, 'storico degli invii sbagliato';
end
$$;

\echo 'ok - riepilogo settimanale: interviste fatte, esperimenti conclusi e decisioni prese solo la prima volta, non letti per persona'
reset role;
set role authenticated;
select test.login('a');
select set_config('test.done_before', (public.create_item(test.p(), 'interview', 'Intervista vecchia', 'fatta', '{}')).id::text, false);
select public.create_item(test.p(), 'interview', 'Intervista nuova', 'fatta', '{"commitment":"pilota","source":"campo"}');
select public.create_item(test.p(), 'interview', 'Intervista da fare', 'da_fare', '{}');
select public.create_item(test.p(), 'contact', 'Persona da sentire', 'da_contattare', jsonb_build_object('owner', test.uid('a'), 'next_date', '2026-11-03', 'role', 'Ruolo di prova'), current_setting('test.idea')::uuid);
reset role;
update public.revisions set created_at = now() - interval '10 days' where item_id = current_setting('test.done_before')::uuid;
set role authenticated;
select test.login('a');
select public.save_item(current_setting('test.done_before')::uuid, 1, 'Intervista vecchia', 'analizzata', '{}');
reset role;
set role service_role;
do $$
declare
  d jsonb := public.notify_weekly_data(test.p(), now() - interval '7 days');
  v_reached text[] := (select array_agg(x ->> 'title') from jsonb_array_elements(d -> 'reached') x);
begin
  assert d ?& array['ideas', 'contacts', 'experiments', 'new_ideas', 'busy_ideas', 'reached', 'unread'], 'sezioni mancanti: ' || d::text;
  assert 'Intervista nuova' = any (v_reached), 'intervista fatta questa settimana mancante';
  assert not ('Intervista vecchia' = any (v_reached)), 'intervista già fatta prima contata di nuovo';
  assert not ('Intervista da fare' = any (v_reached)), 'intervista da fare contata';
  assert (select x ->> 'commitment' = 'pilota' and x ->> 'source' = 'campo' from jsonb_array_elements(d -> 'reached') x where x ->> 'title' = 'Intervista nuova'), 'impegno o fonte mancanti';
  assert (select x ->> 'owner' = test.uid('a')::text and x ->> 'next_date' = '2026-11-03' and not x ? 'title' from jsonb_array_elements(d -> 'contacts') x where x ->> 'role' = 'Ruolo di prova'), 'contatto da sentire mancante, o con il nome';
  assert (select (x ->> 'changes')::int > 0 from jsonb_array_elements(d -> 'busy_ideas') x where x ->> 'id' = current_setting('test.idea')), 'modifiche all''idea non contate';
  assert (select (x ->> 'mentions')::int from jsonb_array_elements(d -> 'unread') x where x ->> 'user_id' = test.uid('c')::text)
    = (select count(*) from public.mentions where user_id = test.uid('c') and read_at is null), 'menzioni non lette di c sbagliate';
  assert (select (x ->> 'mentions')::int from jsonb_array_elements(d -> 'unread') x where x ->> 'user_id' = test.uid('c')::text) > 0, 'c non ha menzioni non lette';
  assert (select (x ->> 'chat')::int >= 0 from jsonb_array_elements(d -> 'unread') x where x ->> 'user_id' = test.uid('a')::text), 'non letti in chat mancanti';
end
$$;
reset role;

\echo 'ok - rieseguire lo schema non tocca le menzioni ancora da inviare'
select set_config('request.jwt.claims', '', false);
select set_config('test.pending', (select count(*) from public.mentions where emailed_at is null)::text, false);
set client_min_messages = warning;
\ir ../../supabase/schema.sql
reset client_min_messages;
do $$
begin
  assert current_setting('test.pending')::int > 0, 'nessuna menzione da inviare prima della prova';
  assert (select count(*) from public.mentions where emailed_at is null) = current_setting('test.pending')::int, 'lo schema rieseguito ha segnato menzioni nuove';
end
$$;

\echo 'ok - alla prima installazione le menzioni esistenti si segnano come gestite, quelle dopo restano da inviare'
alter table public.mentions drop column emailed_at;
set client_min_messages = warning;
\ir ../../supabase/schema.sql
reset client_min_messages;
do $$
begin
  assert (select count(*) from public.mentions) > 0, 'nessuna menzione per la prova';
  assert not exists (select 1 from public.mentions where emailed_at is null), 'menzioni esistenti all''installazione ancora da inviare';
end
$$;
set role authenticated;
select test.login('c');
insert into public.chat_messages (chat_id, body) select id, 'Dopo l''installazione @[Admin]' from public.chats where is_general;
reset role;
select set_config('request.jwt.claims', '', false);
set client_min_messages = warning;
\ir ../../supabase/schema.sql
reset client_min_messages;
do $$
begin
  assert (select count(*) from public.mentions where emailed_at is null) = 1, 'la menzione nuova non è da inviare, o lo schema rieseguito l''ha segnata';
  assert (select user_id from public.mentions where emailed_at is null) = test.uid('a'), 'menzione nuova sbagliata';
end
$$;

\echo 'ok - i job programmati non fanno nulla senza Vault, pg_net o segreti, e con i segreti chiamano la funzione'
do $$
begin
  assert public.notify_call('mentions') is null, 'senza Vault e pg_net parte una chiamata';
end
$$;
create schema vault;
create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
create schema net;
create table test.http_calls (url text, body jsonb, headers jsonb, timeout_milliseconds integer);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000)
returns bigint
language sql
as $$
  insert into test.http_calls values (url, body, headers, timeout_milliseconds) returning 7::bigint
$$;
do $$
begin
  assert public.notify_call('mentions') is null, 'senza segreti parte una chiamata';
  insert into vault.decrypted_secrets values ('notify_url', 'https://progetto.example/functions/v1/notify');
  assert public.notify_call('mentions') is null, 'senza il segreto condiviso parte una chiamata';
  insert into vault.decrypted_secrets values ('notify_secret', 'segreto-finto-per-i-test');
  assert public.notify_call('weekly') = 7, 'la chiamata non parte';
  assert (select count(*) from test.http_calls) = 1, 'chiamate sbagliate';
  assert (select url = 'https://progetto.example/functions/v1/notify' and body = '{"job":"weekly"}'::jsonb from test.http_calls), 'indirizzo o corpo sbagliati';
  assert (select headers ->> 'x-notify-secret' = 'segreto-finto-per-i-test' from test.http_calls), 'segreto non inviato';
  perform test.expect_error($q$select public.notify_call('tutto')$q$, 'unknown_job', '22023');
end
$$;

reset role;
select set_config('request.jwt.claims', '', false);
\if :has_dblink
\echo 'ok - ultimo admin: con due connessioni vere, due admin che si tolgono il ruolo insieme non lasciano il progetto senza admin'
-- Un progetto con due admin, scritto prima della prova: le due connessioni vedono solo quello che è già confermato.
insert into public.projects (name) values ('Concorrenza');
insert into public.members (project_id, user_id, role)
select p.id, u.id, 'admin' from public.projects p cross join (values (test.uid('a')), (test.uid('b'))) u (id) where p.name = 'Concorrenza';
create extension dblink schema test;
do $$
declare
  v_conn text := format('host=127.0.0.1 port=%s dbname=%s user=%s', current_setting('port'), current_database(), session_user);
  v_project uuid := (select id from public.projects where name = 'Concorrenza');
  v_pid int;
  v_status text;
  v_error text;
  i int := 0;
begin
  -- Due admin dal sito, ognuno con il suo token.
  perform test.dblink_connect('a', v_conn);
  perform test.dblink_connect('b', v_conn);
  perform test.dblink_exec('a', format($q$set role authenticated; set request.jwt.claims = %L$q$,
    json_build_object('sub', test.uid('a'), 'aal', 'aal2', 'role', 'authenticated')));
  perform test.dblink_exec('b', format($q$set role authenticated; set statement_timeout = '5s'; set request.jwt.claims = %L$q$,
    json_build_object('sub', test.uid('b'), 'aal', 'aal2', 'role', 'authenticated')));
  select p into v_pid from test.dblink('b', 'select pg_backend_pid()') as d(p int);
  -- Il primo admin si toglie il ruolo e tiene la fila del progetto fino al commit.
  perform test.dblink_exec('a', 'begin');
  perform test.dblink_exec('a', format($q$update public.members set role = 'member' where project_id = %L and user_id = %L$q$, v_project, test.uid('a')));
  -- Intanto il secondo fa lo stesso: deve aspettare la fila, poi vedere che l'altro admin non c'è più.
  perform test.dblink_send_query('b', format($q$update public.members set role = 'member' where project_id = %L and user_id = %L$q$, v_project, test.uid('b')));
  while not exists (select 1 from pg_locks where locktype = 'advisory' and pid = v_pid and not granted) loop
    i := i + 1;
    assert i < 200, 'il secondo cambio di ruolo non aspetta la fila del progetto';
    perform pg_sleep(0.01);
  end loop;
  perform test.dblink_exec('a', 'commit');
  begin
    select x into v_status from test.dblink_get_result('b') as d(x text);
  exception when others then
    v_error := sqlerrm;
  end;
  perform test.dblink_disconnect('a');
  perform test.dblink_disconnect('b');
  assert v_error like '%last_project_admin%', 'due admin si sono tolti il ruolo insieme: ' || coalesce(v_error, v_status, 'nessuna risposta');
  assert (select count(*) from public.members where project_id = v_project and role = 'admin') = 1, 'il progetto non ha più esattamente un admin';
  assert (select role from public.members where project_id = v_project and user_id = test.uid('b')) = 'admin', 'il secondo admin ha perso il ruolo';
end
$$;
drop extension dblink;
\else
\echo 'saltato - manca dblink: niente prova sull ultimo admin con due connessioni vere'
\endif

reset role;
\echo 'tutti i test del database sono passati'
