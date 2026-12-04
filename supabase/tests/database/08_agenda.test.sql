-- Shared agenda (kind 'event', docs/SICUREZZA.md «Agenda»): admins and members create, edit, cancel and restore any
-- event, advisors read and comment them, nobody outside the project sees them; the database accepts only the shape of
-- an event (day, times in 15-minute steps or all day, end day within two weeks, 1 to 30 participants, place, details)
-- and only people of the project as new participants. Events never reach the weekly email, and a mention email about
-- a comment on an event does not carry the event's title.
--   P "Alfa": a admin, b member, c advisor, 1 member who leaves P later, 28 more members (ag.extra)
--   Q "Beta": d admin, e member of Q only
--   f: an account in no project
begin;
select plan(119);

create schema ag;
grant usage on schema ag to anon, authenticated, service_role;
create table ag.ids (name text primary key, id uuid not null);
grant select, insert on ag.ids to anon, authenticated, service_role;

create function ag.id(p_name text)
returns uuid
language sql
stable
as $$ select id from ag.ids where name = p_name $$;

-- The n-th of the 28 more members of P.
create function ag.extra(p_n integer)
returns uuid
language sql
immutable
as $$ select ('00000000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;

-- The first p_count people of P as a list of participants: Anna, Bruno, Carla, then the extra members (31 at most).
create function ag.people(p_count integer)
returns jsonb
language sql
immutable
as $$
  select coalesce(jsonb_agg(x.id order by x.n), '[]'::jsonb)
  from (
    select n, case n when 1 then tests.uid('a') when 2 then tests.uid('b') when 3 then tests.uid('c') else ag.extra(n - 3) end as id
    from generate_series(1, p_count) n
  ) x
$$;

-- A timed event on Thursday 10 December 2026, 18:00-19:00, for Anna and Bruno, with every optional field.
create function ag.timed()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'date', '2026-12-10', 'start', 1080, 'end', 1140, 'participants', jsonb_build_array(tests.uid('a'), tests.uid('b')),
    'place', 'https://meet.example.com/fornitore', 'details', 'Prezzi e tempi di consegna'
  )
$$;

-- An all-day event on Monday 14 December 2026 for Bruno alone, with only the required fields.
create function ag.allday()
returns jsonb
language sql
immutable
as $$ select jsonb_build_object('date', '2026-12-14', 'participants', jsonb_build_array(tests.uid('b'))) $$;

-- The same event with another list of participants.
create function ag.with(p_data jsonb, p_people uuid[])
returns jsonb
language sql
immutable
as $$ select p_data || jsonb_build_object('participants', to_jsonb(p_people)) $$;

-- How a statement went for whoever is logged in: the SQLSTATE it raised, '00000' if none.
create function ag.outcome(p_sql text)
returns text
language plpgsql
as $$
begin
  execute p_sql;
  return '00000';
exception when others then
  return sqlstate;
end
$$;

-- The status a write function answers, or the error it raised: a refusal fails one check instead of stopping the file.
create function ag.status(p_sql text)
returns text
language plpgsql
as $$
declare
  v jsonb;
begin
  execute p_sql into v;
  return v ->> 'status';
exception when others then
  return sqlerrm;
end
$$;

-- Rows an update really touched: the access rules hide the rows one cannot write.
create function ag.touched(p_sql text)
returns integer
language plpgsql
as $$
declare
  n integer;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end
$$;

grant execute on all functions in schema ag to anon, authenticated, service_role;

select tests.create_user(u) from unnest(array['a', 'b', 'c', 'd', 'e', 'f', '1']) u;
insert into auth.users (id, email) select ag.extra(n), 'extra' || n || '@test.example' from generate_series(1, 28) n;
insert into public.projects (name) values ('Alfa'), ('Beta');
insert into ag.ids (name, id) select 'P', id from public.projects where name = 'Alfa';
insert into ag.ids (name, id) select 'Q', id from public.projects where name = 'Beta';
insert into public.profiles (user_id, display_name, color) values
  (tests.uid('a'), 'Anna', '#4f5bd5'), (tests.uid('b'), 'Bruno', '#d94f4f'), (tests.uid('c'), 'Carla', '#2e9e6b'),
  (tests.uid('d'), 'Dario', '#c77d1a'), (tests.uid('e'), 'Elena', '#7a4fd5'), (tests.uid('f'), 'Franco', '#1a8fc7'),
  (tests.uid('1'), 'Luca', '#264653')
on conflict (user_id) do nothing;
insert into public.members (project_id, user_id, role) values
  (ag.id('P'), tests.uid('a'), 'admin'),
  (ag.id('P'), tests.uid('b'), 'member'),
  (ag.id('P'), tests.uid('c'), 'advisor'),
  (ag.id('P'), tests.uid('1'), 'member'),
  (ag.id('Q'), tests.uid('d'), 'admin'),
  (ag.id('Q'), tests.uid('e'), 'member');
insert into public.members (project_id, user_id, role) select ag.id('P'), ag.extra(n), 'member' from generate_series(1, 28) n;
insert into public.items (project_id, kind, title, status) values (ag.id('P'), 'idea', 'Integratori', 'nuova');
insert into ag.ids (name, id) select 'idea', id from public.items where title = 'Integratori';

-- =========================================================================
-- Members and admins write any event
-- =========================================================================

select tests.login('b');
select lives_ok(
  $$insert into ag.ids (name, id) select 'call', r.id from public.create_item(ag.id('P'), 'event', 'Call fornitore', null, ag.timed()) r$$,
  'a member creates an event'
);
select tests.logout();
select is((select data from public.items where id = ag.id('call')), ag.timed(), 'the event is kept as it was sent');
select tests.login('b');
select is(
  ag.status($$select public.save_item(ag.id('call'), 1, 'Call con il fornitore', null, ag.timed() || '{"start": 1020, "end": 1080}')$$), 'ok',
  'a member edits an event'
);
select is(ag.status($$select public.delete_item(ag.id('call'), 2)$$), 'ok', 'a member cancels an event by moving it to the trash');
select tests.login('c');
select is(ag.status($$select public.restore_item(ag.id('call'))$$), 'forbidden', 'an advisor cannot restore a cancelled event');
select tests.login('b');
select is(ag.status($$select public.restore_item(ag.id('call'))$$), 'ok', 'a member restores a cancelled event');
select tests.logout();
select is((select deleted_at from public.items where id = ag.id('call')), null, 'and the event is back');

select tests.login('a');
select lives_ok(
  $$insert into ag.ids (name, id) select 'demo', r.id from public.create_item(ag.id('P'), 'event', 'Demo day', null, ag.allday() || '{"end_date": "2026-12-16"}') r$$,
  'an admin creates an event'
);
select is(
  ag.status($$select public.save_item(ag.id('demo'), 1, 'Demo day a Bologna', null, ag.allday() || '{"end_date": "2026-12-17", "place": "Bologna"}')$$), 'ok',
  'an admin edits an event'
);
select is(ag.status($$select public.delete_item(ag.id('demo'), 2)$$), 'ok', 'an admin cancels an event');
select is(ag.status($$select public.restore_item(ag.id('demo'))$$), 'ok', 'an admin restores it');
select is(
  ag.status($$select public.save_item(ag.id('call'), 4, 'Call con il fornitore', null, ag.timed() || '{"start": 1020, "end": 1080, "details": "Portare i listini"}')$$), 'ok',
  'an admin edits an event created by a member'
);

-- =========================================================================
-- Advisors read and comment, never write
-- =========================================================================

select tests.login('c');
select throws_ok(
  $$select public.create_item(ag.id('P'), 'event', 'Evento di Carla', null, ag.with(ag.timed(), array[tests.uid('c')]))$$,
  '42501', null,
  'an advisor cannot create an event, not even one with only themselves'
);
select is(
  ag.status($$select public.save_item(ag.id('call'), 5, 'Call spostata da Carla', null, ag.timed())$$), 'forbidden',
  'an advisor cannot edit an event'
);
select is(ag.status($$select public.delete_item(ag.id('call'), 5)$$), 'forbidden', 'nor cancel it');
select is(ag.touched($$update public.items set title = 'Call di Carla' where id = ag.id('call')$$), 0, 'nor change it with a direct update');
select tests.logout();
select ok(
  exists (select 1 from public.items where id = ag.id('call') and title = 'Call con il fornitore' and version = 5 and deleted_at is null),
  'the event is as the admin left it'
);
select tests.login('c');
select is((select count(*)::int from public.items where kind = 'event'), 2, 'an advisor reads the events of the project');
select results_eq(
  $$select op || ' ' || title from public.revisions where item_id = ag.id('call') order by version$$,
  $$values ('create Call fornitore'), ('update Call con il fornitore'), ('delete Call con il fornitore'), ('restore Call con il fornitore'),
           ('update Call con il fornitore')$$,
  'an advisor reads every version of an event, the old title and the cancellation included'
);
select lives_ok(
  $$insert into public.comments (item_id, body) values (ag.id('call'), 'Ci sono anche io')$$,
  'an advisor comments an event'
);
select tests.login('b');
select lives_ok(
  $$insert into ag.ids (name, id) select 'carla', r.id from public.create_item(ag.id('P'), 'event', 'Revisione con Carla', null, ag.with(ag.timed(), array[tests.uid('b'), tests.uid('c')])) r$$,
  'an advisor can be a participant'
);

-- =========================================================================
-- Nobody outside the project reads them
-- =========================================================================

select tests.login('d');
select is_empty($$select id from public.items where kind = 'event'$$, 'a person of another project reads no event');
select is_empty($$select id from public.revisions where kind = 'event'$$, 'nor their history');
select is_empty($$select c.id from public.comments c where c.item_id = ag.id('call')$$, 'nor their comments');
select isnt(
  ag.outcome($$select public.create_item(ag.id('P'), 'event', 'Evento intruso', null, ag.timed())$$), '00000',
  'a person of another project cannot create an event in it'
);
select is(ag.touched($$update public.items set title = 'Call di Dario' where kind = 'event'$$), 0, 'nor change its events');
select tests.login('b', 'aal1');
select is_empty($$select id from public.items where kind = 'event'$$, 'without the second factor nobody reads events, not even a member');
select tests.login('f');
select is_empty($$select id from public.items where kind = 'event'$$, 'an account in no project reads no event');
select tests.logout();
select is((select count(*)::int from public.items where kind = 'event'), 3, 'and nobody outside the project added one');

-- =========================================================================
-- Shape of an event: what the database accepts
-- =========================================================================

select tests.login('b');
select lives_ok(
  format($q$select public.create_item(ag.id('P'), 'event', 'Confine', null, %L::jsonb)$q$, c.data),
  'an event with ' || c.label || ' is accepted'
)
from (values
  ('a time span that ends at midnight (1425-1440)', ag.timed() || '{"start": 1425, "end": 1440}'),
  ('a time span that starts at midnight (0-15)', ag.timed() || '{"start": 0, "end": 15}'),
  ('the whole day as a time span (0-1440)', ag.timed() || '{"start": 0, "end": 1440}'),
  ('a span of 15 minutes', ag.timed() || '{"start": 1080, "end": 1095}'),
  ('no times (all day)', ag.allday()),
  ('an end day the next day', ag.allday() || '{"end_date": "2026-12-15"}'),
  ('an end day 13 days later', ag.allday() || '{"end_date": "2026-12-27"}'),
  ('an end day 13 days later in the next year', ag.allday() || '{"date": "2026-12-25", "end_date": "2027-01-07"}'),
  ('29 February of a leap year', ag.allday() || '{"date": "2028-02-29"}'),
  ('an end day on 29 February of a leap year', ag.allday() || '{"date": "2028-02-20", "end_date": "2028-02-29"}'),
  ('a single participant', ag.with(ag.timed(), array[tests.uid('b')])),
  ('30 participants', ag.timed() || jsonb_build_object('participants', ag.people(30))),
  ('a place of 1 character', ag.timed() || '{"place": "B"}'),
  ('a place of 200 characters', ag.timed() || jsonb_build_object('place', repeat('x', 200))),
  ('a place of 200 emoji', ag.timed() || jsonb_build_object('place', repeat('📍', 200))),
  ('a place that is not a link', ag.timed() || '{"place": "Sala riunioni, secondo piano"}'),
  ('details of 1 character', ag.timed() || '{"details": "!"}'),
  ('details of 2000 characters', ag.timed() || jsonb_build_object('details', repeat('x', 2000)))
) as c (label, data);

select throws_ok(
  format($q$select public.create_item(ag.id('P'), 'event', 'Riunione', null, %L::jsonb)$q$, c.data),
  '22023', 'invalid_event',
  'an event with ' || c.label || ' is refused with invalid_event'
)
from (values
  ('a key that is not one of the seven of an event', ag.timed() || '{"color": "rosso"}'),
  ('the packed when of a merge', ag.timed() || '{"when": "2026-12-10|1080|1140|"}'),
  ('data that is not an object', '[]'::jsonb),
  ('no date', ag.timed() - 'date'),
  ('a null date', ag.timed() || '{"date": null}'),
  ('a date as a number', ag.timed() || '{"date": 20261210}'),
  ('a date written day first', ag.timed() || '{"date": "10/12/2026"}'),
  ('a date without its leading zero', ag.timed() || '{"date": "2026-12-1"}'),
  ('a date with a time', ag.timed() || '{"date": "2026-12-10T18:00"}'),
  ('an impossible date (31 February)', ag.timed() || '{"date": "2026-02-31"}'),
  ('29 February of a year that is not a leap year', ag.timed() || '{"date": "2026-02-29"}'),
  ('year 0', ag.timed() || '{"date": "0000-01-01"}'),
  ('a start without an end', ag.timed() - 'end'),
  ('an end without a start', ag.timed() - 'start'),
  ('a start that is not a multiple of 15 (1081)', ag.timed() || '{"start": 1081}'),
  ('an end that is not a multiple of 15 (1141)', ag.timed() || '{"end": 1141}'),
  ('an end equal to the start', ag.timed() || '{"start": 1080, "end": 1080}'),
  ('an end before the start', ag.timed() || '{"start": 1140, "end": 1080}'),
  ('an end one step past midnight (1455)', ag.timed() || '{"start": 1380, "end": 1455}'),
  ('a negative start', ag.timed() || '{"start": -15, "end": 60}'),
  ('a start with decimals', ag.timed() || '{"start": 1080.5}'),
  ('times written as strings', ag.timed() || '{"start": "1080", "end": "1140"}'),
  ('null times', ag.timed() || '{"start": null, "end": null}'),
  ('times as booleans', ag.timed() || '{"start": true, "end": true}'),
  ('an end day on an event with times', ag.timed() || '{"end_date": "2026-12-11"}'),
  ('an end day equal to the day', ag.allday() || '{"end_date": "2026-12-14"}'),
  ('an end day before the day', ag.allday() || '{"end_date": "2026-12-13"}'),
  ('an end day 14 days later', ag.allday() || '{"end_date": "2026-12-28"}'),
  ('an impossible end day (30 February)', ag.allday() || '{"date": "2027-02-20", "end_date": "2027-02-30"}'),
  ('an end day without its leading zero', ag.allday() || '{"end_date": "2026-12-2"}'),
  ('a null end day', ag.allday() || '{"end_date": null}'),
  ('no participants', ag.timed() - 'participants'),
  ('an empty list of participants', ag.timed() || '{"participants": []}'),
  ('the same participant twice', ag.with(ag.timed(), array[tests.uid('b'), tests.uid('b')])),
  ('31 participants', ag.timed() || jsonb_build_object('participants', ag.people(31))),
  ('a participant that is not a uuid', ag.timed() || '{"participants": ["anna"]}'),
  ('a participant uuid in capitals', ag.timed() || jsonb_build_object('participants', jsonb_build_array(upper(tests.uid('b')::text)))),
  ('a null participant', ag.timed() || jsonb_build_object('participants', jsonb_build_array(null))),
  ('a participant as a number', ag.timed() || '{"participants": [42]}'),
  ('participants as one string', ag.timed() || jsonb_build_object('participants', tests.uid('b'))),
  ('participants as an object', ag.timed() || jsonb_build_object('participants', jsonb_build_object('b', tests.uid('b')))),
  ('an empty place', ag.timed() || '{"place": ""}'),
  ('a place of 201 characters', ag.timed() || jsonb_build_object('place', repeat('x', 201))),
  ('a place that is not a string', ag.timed() || '{"place": 42}'),
  ('a null place', ag.timed() || '{"place": null}'),
  ('empty details', ag.timed() || '{"details": ""}'),
  ('details of 2001 characters', ag.timed() || jsonb_build_object('details', repeat('x', 2001))),
  ('details that are not a string', ag.timed() || '{"details": ["Portare i listini"]}')
) as c (label, data);

select throws_ok(
  $$select public.create_item(ag.id('P'), 'event', '', null, ag.timed())$$,
  '22023', 'title_required',
  'an event without a title is refused'
);
select throws_ok(
  $$select public.create_item(ag.id('P'), 'event', '   ', null, ag.timed())$$,
  '22023', 'title_required',
  'nor with a title of spaces only'
);
select throws_ok(
  $$select public.create_item(ag.id('P'), 'event', repeat('x', 201), null, ag.timed())$$,
  '23514', null,
  'nor with a title of 201 characters'
);
select throws_ok(
  $$select public.create_item(ag.id('P'), 'event', 'Riunione', 'fissato', ag.timed())$$,
  '22023', 'invalid_status',
  'an event has no status'
);
select throws_ok(
  $$select public.create_item(ag.id('P'), 'event', 'Riunione', null, ag.timed(), ag.id('idea'))$$,
  '22023', 'idea_not_allowed',
  'an event does not belong to an idea'
);
select throws_ok(
  format($q$select public.save_item(%L, 1, 'Call fornitore', null, %L::jsonb)$q$, ag.id('carla'), ag.timed() || '{"start": 1081}'),
  '22023', 'invalid_event',
  'an edit is checked like a new event'
);

-- =========================================================================
-- Participants are people of the project
-- =========================================================================

select throws_ok(
  format($q$select public.create_item(ag.id('P'), 'event', 'Riunione', null, %L::jsonb)$q$, c.data),
  'P0001', 'event_participant_not_member',
  c.label
)
from (values
  ('a member of another project cannot be a participant', ag.with(ag.timed(), array[tests.uid('b'), tests.uid('e')])),
  ('nor the admin of another project', ag.with(ag.timed(), array[tests.uid('d')])),
  ('nor an account in no project', ag.with(ag.timed(), array[tests.uid('f')])),
  ('nor an id without an account', ag.with(ag.timed(), array['0e0e0e0e-0000-4000-8000-000000000000'::uuid]))
) as c (label, data);
select tests.login('e');
select isnt(
  ag.outcome($$select public.create_item(ag.id('P'), 'event', 'Riunione', null, ag.with(ag.timed(), array[tests.uid('e')]))$$), '00000',
  'a person of another project cannot add themselves to an event of a project they are not in'
);

select tests.login('b');
select lives_ok(
  $$insert into ag.ids (name, id)
    select 'esame', r.id from public.create_item(ag.id('P'), 'event', 'Esame di Analisi', null, ag.with(ag.allday(), array[tests.uid('b'), tests.uid('1')])) r$$,
  'a member creates an event with another member of the project'
);
select tests.logout();
delete from public.members where project_id = ag.id('P') and user_id = tests.uid('1');
select tests.login('b');
select is(
  ag.status($$select public.save_item(ag.id('esame'), 1, 'Esame di Analisi II', null, ag.with(ag.allday(), array[tests.uid('b'), tests.uid('1')]))$$), 'ok',
  'a former member already listed does not block an edit of the title'
);
select is(
  ag.status($$select public.save_item(ag.id('esame'), 2, 'Esame di Analisi II', null, ag.with(ag.allday() || '{"date": "2026-12-15"}', array[tests.uid('b'), tests.uid('1')]))$$), 'ok',
  'nor moving the event to another day'
);
select is(ag.status($$select public.delete_item(ag.id('esame'), 3)$$), 'ok', 'nor cancelling it');
select is(ag.status($$select public.restore_item(ag.id('esame'))$$), 'ok', 'nor restoring it');
select throws_ok(
  format($q$select public.save_item(%L, 5, 'Esame di Analisi II', null, %L::jsonb)$q$,
    ag.id('esame'), ag.with(ag.allday() || '{"date": "2026-12-15"}', array[tests.uid('b'), tests.uid('1'), tests.uid('e')])),
  'P0001', 'event_participant_not_member',
  'adding a person of another project to an event is refused'
);
select is(
  ag.status($$select public.save_item(ag.id('esame'), 5, 'Esame di Analisi II', null, ag.with(ag.allday() || '{"date": "2026-12-15"}', array[tests.uid('b'), tests.uid('1'), tests.uid('c')]))$$), 'ok',
  'adding a person of the project is accepted'
);
select is(
  ag.status($$select public.save_item(ag.id('esame'), 6, 'Esame di Analisi II', null, ag.with(ag.allday() || '{"date": "2026-12-15"}', array[tests.uid('b'), tests.uid('c')]))$$), 'ok',
  'a former member can be taken off the list'
);
select throws_ok(
  format($q$select public.save_item(%L, 7, 'Esame di Analisi II', null, %L::jsonb)$q$,
    ag.id('esame'), ag.with(ag.allday() || '{"date": "2026-12-15"}', array[tests.uid('b'), tests.uid('c'), tests.uid('1')])),
  'P0001', 'event_participant_not_member',
  'but not put back once taken off'
);
select throws_ok(
  format($q$select public.revert_item(%L, 1, 7)$q$, ag.id('esame')),
  'P0001', 'event_participant_not_member',
  'not even by going back to a version that still had them'
);

-- =========================================================================
-- Events never reach the emails
-- =========================================================================

select tests.login('b');
insert into public.comments (item_id, body) values (ag.id('call'), '@[Anna] confermi l''orario?'), (ag.id('idea'), '@[Anna] guarda i numeri');
select tests.logout();
set role service_role;
select results_eq(
  $$select item_title, item_kind from public.notify_pending_mentions(now() - interval '1 day')
    where user_id = tests.uid('a') and item_id = ag.id('call')$$,
  $$values (null::text, 'event'::text)$$,
  'a mention in a comment on an event goes to the email without the title of the event'
);
select results_eq(
  $$select item_title from public.notify_pending_mentions(now() - interval '1 day')
    where user_id = tests.uid('a') and item_id = ag.id('idea')$$,
  $$values ('Integratori'::text)$$,
  'a mention on a card of another kind still carries its title'
);
select ok(
  not exists (
    select 1 from public.items e
    where e.kind = 'event'
      and (strpos(public.notify_weekly_data(ag.id('P'), now() - interval '7 days')::text, e.id::text) > 0
        or strpos(public.notify_weekly_data(ag.id('P'), now() - interval '7 days')::text, e.title) > 0)
  ),
  'the weekly summary of the project carries no event, neither its id nor its title'
);
reset role;

select * from finish();
rollback;
