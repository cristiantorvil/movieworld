-- El tipo dice QUÉ pasó de una película a otra (6). Aparte va el respaldo: QUIÉN lo dice (3).
-- Critical analysis deja de ser tipo y pasa a respaldo; Conscious rejection pasa a ser una marca.
do $do$
declare n int; antes int; g text; nuevo text;
begin
  select count(*) into antes from relations;
  create table respaldo.relaciones_antes_respaldo as select * from relations;
  create table respaldo.tipos_antes_respaldo as select * from relation_types;
  create table respaldo.guia_antes_respaldo as select * from guides;

  alter table relations add column support text check (support in ('declared', 'inferred', 'critical'));
  alter table relations add column rejected boolean not null default false;

  update relations set rejected = true where type_id = 7;
  update relations set support = 'critical' where type_id = 8 or id in (
    10,43,53,57,88,126,159,190,240,321,348,352,354,357,359,363,365,366,388,392,472,627,703,707,709,713,728,787,852,879,880,923,
    960,1012,1271,1272,1372,1373,1374,1375,1376,1381,1390,1736,1791,1809,1839,1898,1902,1930,2024,2118,2261,2380,2389);
  update relations set support = 'declared' where support is null and id in (
    35,36,37,74,86,118,188,195,200,326,346,437,469,497,586,605,639,649,652,659,694,747,848,947,986,1005,1107,1169,1282,1396,
    1431,1571,1713,1831,2140,2495,2562,2598,2599,2600);
  -- El director (tipos 5 y 6) o la fuente no nombran una de las dos películas: la pareja se eligió después.
  update relations set support = 'inferred' where support is null and (type_id in (5, 6) or evidence ~* '\[inferred'
    or id in (317,361,369,371,373,376,387,595,625,924,1000,2471));
  update relations set support = 'declared' where support is null;

  create temp table nuevo_tipo on commit drop as select * from (values
    (946,3),(1773,2),(1818,3),(1884,3),(2296,4),(2418,2),(2507,3),(2549,3),
    (11,2),(113,1),(114,4),(115,2),(309,1),(383,1),(473,1),(476,3),(478,1),(608,1),(683,1),(719,3),(765,4),(769,1),(817,1),
    (895,4),(959,1),(961,2),(991,3),(1013,3),(1049,1),(1050,1),(1198,3),(1392,1),(1411,4),(1417,4),(1503,4),(1504,3),(1513,1),
    (1524,3),(1544,1),(1545,1),(1573,2),(1629,2),(1631,1),(1632,4),(1636,3),(1667,3),(1670,4),(1677,1),(1678,3),(1723,3),
    (1724,4),(1755,3),(1762,3),(1813,3),(1814,3),(1815,3),(1820,1),(1825,3),(1827,4),(1838,1),(1897,2),(1913,1),(1954,1),
    (1963,3),(1964,2),(2063,3),(2092,1),(2204,3),(2221,2),(2227,2),(2228,1),(2282,1),(2377,3),(2392,2),(2407,1),(2417,4),
    (2448,2),(2457,4),(2472,2)) v(id, tipo);
  update relations r set type_id = v.tipo from nuevo_tipo v where v.id = r.id and r.type_id in (7, 8);
  get diagnostics n = row_count;
  if n <> 79 or exists (select 1 from relations where type_id in (7, 8)) then raise exception 'retipadas %', n; end if;
  delete from relation_types where id in (7, 8);
  alter table relations alter column support set not null;

  update relation_types set description = replace(description, ', or only a critic sees the resemblance (Critical analysis)', '') where id = 4;
  select body into g from guides where id = 'influencias';
  nuevo := $g$TYPES
- The type says what passed from one film to the other. Always give it by its name, never by number: numbering has changed over time.
- Precedence when several types fit the same pair of films: Narrative > Technical > General > Specific reference > Formative director > Favorite movie. General only applies when the source does not say what was taken; a cited scene is a Specific reference, not General.
- When the source limits the influence to one scene, shot, montage, episode or character, it is a Specific reference even if what was taken is narrative or technical. Narrative and Technical are for the work as a whole.
- General influence requires the source to name both films. If it names the influencing director but no film of theirs, or does not tie the influence to one film of the subject, it is Formative director. A saga named as a whole counts as named.
- Narrative, Technical and Specific also require the source to name the influencing film.
- Decide from the sentence about that film. The block header lists the types of the whole block, so use it only when the sentence is not conclusive.
- A film known only from lists is Favorite movie, unless the same block shows the director declared as an idol or reference as a whole: then it is Formative director.
- "Direct adaptation" is deprecated: a concrete adaptation is Narrative influence or Specific reference; without detail, General influence.

SUPPORT
- Apart from the type, every influence has a support, which says who states it:
  - "declared": the director or someone from the film's team says it and names both films, or the work itself names or shows the other film (a clip, a poster, a spoken mention, a direct parody).
  - "inferred": they state the influence, but one of the two films was chosen by you or by the user.
  - "critical": only an outsider says it: a critic, scholar, essay or review. Statements by cinematographers, writers, producers or actors of the film are not this.
- Formative director and Favorite movie are normally "inferred". If the director lists or praises a film and only a critic links it to the work, it is Favorite movie with support "inferred".
- With "critical" support, choose the type from what the critic says was taken.
- "Conscious rejection" and "Critical analysis" are no longer types; old headers still use them. For a deliberate move away from a film ("we avoided X"), choose the type from what was avoided and set "rejected" to true.$g$;
  if g not like E'TYPES\n%' or position(E'\n\nFILMS\n' in g) = 0 or position('External attributions count, always as Critical analysis.' in g) = 0 then raise exception 'guía'; end if;
  update guides set updated_at = now(), body = nuevo || replace(substr(g, position(E'\n\nFILMS\n' in g)),
    'External attributions count, always as Critical analysis.', 'External attributions count, always with support "critical".') where id = 'influencias';

  if (select count(*) from relations) <> antes then raise exception 'cambió el total'; end if;
end $do$;

-- Si quien guarda no indica el respaldo, se deduce.
create function app.respaldo_por_defecto() returns trigger language plpgsql set search_path to '' as $f$
begin
  if new.support is null then
    new.support := case when new.type_id in (5, 6) or new.evidence like '%[inferred%' then 'inferred' else 'declared' end;
  end if;
  return new;
end $f$;
create trigger respaldo_por_defecto before insert or update of support on public.relations
  for each row execute function app.respaldo_por_defecto();
