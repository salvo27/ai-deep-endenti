-- Link preview of a survey (WhatsApp, Telegram, email), docs/SICUREZZA.md «Anteprima dei link»: the site draws a JPEG
-- with the title and the colour and uploads it next to the cover images, at a path that depends only on survey, title
-- and colour (survey_preview_path, the same computation as assets/js/survey-preview.js); the Worker of the share link asks
-- public_survey_preview for the title and that path, only for open surveys. The current preview is never an orphan.
-- A survey can have its own preview image instead (data.preview_image, uploaded like the cover): then that one is used.
-- It can also have its own words for the message (data.preview_title up to 100 characters, data.preview_text up to 200).
--   P "Alfa": a admin, c advisor; Q "Beta": d admin
begin;
select plan(34);

create schema lp;
grant usage on schema lp to anon, authenticated, service_role;
create table lp.ids (name text primary key, id uuid not null);
grant select, insert on lp.ids to anon, authenticated, service_role;

create function lp.id(p_name text)
returns uuid
language sql
stable
as $$ select id from lp.ids where name = p_name $$;

-- The path of a survey's preview, for whoever is logged in: the function itself is not part of the API.
create function lp.preview(p_name text, p_title text, p_data jsonb)
returns text
language sql
stable
security definer
set search_path = ''
as $$ select public.survey_preview_path(lp.id(p_name), p_title, p_data) $$;

grant execute on all functions in schema lp to anon, authenticated, service_role;

select tests.create_user(u) from unnest(array['a', 'c', 'd']) u;
insert into public.projects (name) values ('Alfa'), ('Beta');
insert into lp.ids (name, id) select 'P', id from public.projects where name = 'Alfa';
insert into lp.ids (name, id) select 'Q', id from public.projects where name = 'Beta';
insert into public.members (project_id, user_id, role) values
  (lp.id('P'), tests.uid('a'), 'admin'),
  (lp.id('P'), tests.uid('c'), 'advisor'),
  (lp.id('Q'), tests.uid('d'), 'admin');
insert into public.items (project_id, kind, title, status) values (lp.id('P'), 'idea', 'Turni', 'nuova');
insert into lp.ids (name, id) select 'idea', id from public.items where title = 'Turni';

-- =========================================================================
-- The path of the preview image
-- =========================================================================

-- The same vectors as tests/unit/survey-preview.test.mjs: the site and the database must find the same file.
select is(
  public.survey_preview_path('aaaaaaaa-0000-4000-8000-000000000001', 'Turni in reparto: perché è così?', '{"appearance":{"accent":"#15803d"}}'),
  'aaaaaaaa-0000-4000-8000-000000000001/1d12535a-998c-8f8c-f417-d75e243fbd6a.jpg',
  'the path depends on survey, title and colour, as the site computes it'
);
select is(
  public.survey_preview_path('aaaaaaaa-0000-4000-8000-000000000001', 'Turni in reparto: perché è così?', '{"appearance":{"accent":"rosso"}}'),
  'aaaaaaaa-0000-4000-8000-000000000001/d1c8a59a-4f66-6e7b-f9d1-382d986180ce.jpg',
  'a colour that is not #rrggbb counts as the default one, as on the survey page'
);
select is(
  public.survey_preview_path('aaaaaaaa-0000-4000-8000-000000000001', 'Turni in reparto: perché è così?', '{}'),
  'aaaaaaaa-0000-4000-8000-000000000001/d1c8a59a-4f66-6e7b-f9d1-382d986180ce.jpg',
  'and so does no colour at all'
);
select ok(
  public.survey_preview_path(gen_random_uuid(), 'Q', '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$',
  'the path has the shape the storage accepts from the site'
);

-- =========================================================================
-- What the Worker reads: title and image of open surveys only
-- =========================================================================

select tests.login('a');
insert into lp.ids (name, id) select 'open', r.id from public.create_item(lp.id('P'), 'survey', 'Turni in reparto', 'aperto',
  '{"token":"TokenAnteprimaAperto01","appearance":{"accent":"#15803d"},"questions":[{"id":"nota","type":"breve","label":"Nota"}]}', lp.id('idea')) r;
insert into lp.ids (name, id) select 'draft', r.id from public.create_item(lp.id('P'), 'survey', 'Bozza segreta', 'bozza',
  '{"token":"TokenAnteprimaBozza001","questions":[{"id":"nota","type":"breve","label":"Nota"}]}', lp.id('idea')) r;
select tests.anon();
select is(
  public.public_survey_preview('TokenAnteprimaAperto01'),
  jsonb_build_object('status', 'aperto', 'title', 'Turni in reparto', 'text', null, 'image', lp.preview('open', 'Turni in reparto', '{"appearance":{"accent":"#15803d"}}')),
  'an open survey gives its title and the path of its preview, nothing else'
);
select is(public.public_survey_preview('TokenAnteprimaBozza001'), '{"status":"chiuso"}'::jsonb, 'a draft gives neither title nor image');
select is(public.public_survey_preview('TokenCheNonEsiste00000'), '{"status":"non_trovato"}'::jsonb, 'an unknown link gives nothing');
select is(public.public_survey_preview($q$x' or '1'='1$q$), '{"status":"non_trovato"}'::jsonb, 'a malformed link gives nothing');
select is(public.public_survey_preview(null), '{"status":"non_trovato"}'::jsonb, 'an empty link gives nothing');
select ok(has_function_privilege('anon', 'public.public_survey_preview(text)', 'execute'), 'the Worker calls it without an account');
select ok(not has_function_privilege('anon', 'public.survey_preview_path(uuid, text, jsonb)', 'execute'), 'the path function is not part of the API');

select tests.login('a');
select is((public.delete_item(lp.id('open'), 1)) ->> 'status', 'ok', 'the survey goes to the trash');
select tests.anon();
select is(public.public_survey_preview('TokenAnteprimaAperto01'), '{"status":"non_trovato"}'::jsonb, 'a survey in the trash gives nothing');
select tests.login('a');
select is((public.restore_item(lp.id('open'))) ->> 'status', 'ok', 'and comes back');

-- =========================================================================
-- The current preview is kept, the old ones go with the other orphans
-- =========================================================================

select tests.logout();
insert into storage.objects (bucket_id, name) values
  ('questionari-immagini', lp.preview('open', 'Turni in reparto', '{"appearance":{"accent":"#15803d"}}')),
  ('questionari-immagini', lp.preview('open', 'Turni', '{"appearance":{"accent":"#15803d"}}'));
select tests.login('a');
select is(
  (select array_agg(x) from public.survey_image_orphans(lp.id('P'), array[
    lp.preview('open', 'Turni in reparto', '{"appearance":{"accent":"#15803d"}}'),
    lp.preview('open', 'Turni', '{"appearance":{"accent":"#15803d"}}')
  ]) x),
  array[lp.preview('open', 'Turni', '{"appearance":{"accent":"#15803d"}}')],
  'the preview of the current title is in use, the one of an old title is an orphan'
);

-- =========================================================================
-- An image of one's own instead of the drawn one
-- =========================================================================

select tests.login('a');
select throws_ok(
  format($q$select public.create_item(%L, 'survey', 'Q', 'bozza', '{"preview_image":{"path":"https://altro.example/x.jpg"}}', %L)$q$, lp.id('P'), lp.id('idea')),
  '22023', 'invalid_survey_image', 'an image of one''s own is only a file of the survey images'
);
select throws_ok(
  format($q$select public.create_item(%L, 'survey', 'Q', 'bozza', '{"preview_image":{"path":"aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002.jpg","url":"https://altro.example"}}', %L)$q$, lp.id('P'), lp.id('idea')),
  '22023', 'invalid_survey_image', 'with nothing but its path and its description'
);
select throws_ok(
  format($q$select public.create_item(%L, 'survey', 'Q', 'bozza', '{"preview_image":"aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002.jpg"}', %L)$q$, lp.id('P'), lp.id('idea')),
  '22023', 'invalid_survey_image', 'and as an object'
);
select is(
  (public.save_item(lp.id('open'), (select version from public.items where id = lp.id('open')), 'Turni in reparto', 'aperto',
    (select data from public.items where id = lp.id('open')) || jsonb_build_object('preview_image', jsonb_build_object('path', lp.id('open') || '/cccccccc-0000-4000-8000-000000000003.jpg', 'alt', 'Il gruppo')),
    lp.id('idea'))) ->> 'status',
  'ok',
  'whoever edits the survey gives it an image of its own'
);
select tests.anon();
select is(
  public.public_survey_preview('TokenAnteprimaAperto01') ->> 'image',
  lp.id('open') || '/cccccccc-0000-4000-8000-000000000003.jpg',
  'the link shows that image instead of the drawn one'
);
select is(
  (select array_agg(k order by k) from jsonb_object_keys(public.public_survey_preview('TokenAnteprimaAperto01')) k),
  array['image', 'status', 'text', 'title'],
  'and still nothing else'
);
select is(public.public_survey_preview('TokenAnteprimaAperto01') -> 'text', 'null'::jsonb, 'without words of its own there is no text: the Worker writes its own');
select tests.logout();
insert into storage.objects (bucket_id, name) values ('questionari-immagini', lp.id('open') || '/cccccccc-0000-4000-8000-000000000003.jpg');
select tests.login('a');
select is(
  (select count(*)::integer from public.survey_image_orphans(lp.id('P'), array[lp.id('open') || '/cccccccc-0000-4000-8000-000000000003.jpg'])),
  0,
  'the image of its own is in use'
);
select tests.anon();
select is(
  public.public_survey('TokenAnteprimaAperto01') ? 'preview_image',
  false,
  'the survey page does not get it: only the link needs it'
);

-- =========================================================================
-- Words of its own for the message
-- =========================================================================

select tests.login('a');
select throws_ok(
  format($q$select public.create_item(%L, 'survey', 'Q', 'bozza', %L, %L)$q$, lp.id('P'), jsonb_build_object('preview_title', repeat('x', 101)), lp.id('idea')),
  '22023', 'invalid_survey_preview', 'a title for the message of at most 100 characters'
);
select throws_ok(
  format($q$select public.create_item(%L, 'survey', 'Q', 'bozza', %L, %L)$q$, lp.id('P'), jsonb_build_object('preview_text', repeat('x', 201)), lp.id('idea')),
  '22023', 'invalid_survey_preview', 'a text of at most 200 characters'
);
select throws_ok(
  format($q$select public.create_item(%L, 'survey', 'Q', 'bozza', '{"preview_title":{"x":1}}', %L)$q$, lp.id('P'), lp.id('idea')),
  '22023', 'invalid_survey_preview', 'and only as text'
);
select throws_ok(
  format($q$select public.create_item(%L, 'survey', 'Q', 'bozza', '{"preview_text":"   "}', %L)$q$, lp.id('P'), lp.id('idea')),
  '22023', 'invalid_survey_preview', 'never empty: without words the key is left out'
);
select is(
  (public.save_item(lp.id('open'), (select version from public.items where id = lp.id('open')), 'Turni in reparto', 'aperto',
    (select data from public.items where id = lp.id('open')) || '{"preview_title":"Com''è il tuo turno?","preview_text":"Orari, cambi e pause."}',
    lp.id('idea'))) ->> 'status',
  'ok',
  'whoever edits the survey gives the message its own words'
);
select tests.anon();
select is(public.public_survey_preview('TokenAnteprimaAperto01') ->> 'title', 'Com''è il tuo turno?', 'the message shows its own title instead of the survey title');
select is(public.public_survey_preview('TokenAnteprimaAperto01') ->> 'text', 'Orari, cambi e pause.', 'and its own text');
select is(public.public_survey('TokenAnteprimaAperto01') ->> 'title', 'Turni in reparto', 'the survey page keeps the survey title');

-- =========================================================================
-- Who uploads a preview
-- =========================================================================

select tests.login('a');

select lives_ok(
  format($q$insert into storage.objects (bucket_id, name) values ('questionari-immagini', %L)$q$, lp.preview('open', 'Nuovo titolo', '{}')),
  'whoever edits the project uploads the preview'
);
select tests.login('d');
select throws_ok(
  format($q$insert into storage.objects (bucket_id, name) values ('questionari-immagini', %L)$q$, lp.preview('open', 'Altro titolo', '{}')),
  '42501',
  null,
  'the admin of another project cannot'
);
reset role;

select * from finish();
rollback;
