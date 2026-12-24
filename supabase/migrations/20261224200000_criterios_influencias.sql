-- Criterios para clasificar e investigar influencias. Los leen el artifact, elo/relations.html y Claude:
-- para cambiarlos basta editar estas filas. Los números de los tipos son los de la app; el orden de
-- precedencia está en la guía y no depende del número.
create table public.guides (id text primary key, body text not null, updated_at timestamptz not null default now());
alter table public.guides enable row level security;

update public.relation_types t set description = v.d from (values
('Narrative influence', $$Concrete statement linking story, structure, premise, theme or character to a specific film. Typical evidence: "the template for the plot", a borrowed timeline or point of view, a character modelled on another, a remake or retelling of that film. Not this: the source only speaks of tone or feeling (General) or of a single borrowed moment (Specific reference).$$),
('Technical influence', $$Concrete statement linking a craft aspect to a specific film: camera, light, color, editing, sound or music, production design, performance, staging, animation or documentary form. Typical evidence: the film was screened for crew or cast as a model for how to shoot, light, cut or act. Not this: "it was a reference" without saying for what (General).$$),
('General influence', $$Names a specific film and states it was an influence, reference or inspiration, without saying what was taken; includes tone, mood and atmosphere. Typical evidence: "a direct influence on X", "I watched it before making X". Not this: the film is only praised or listed, with no link to the work (Favorite movie).$$),
('Specific reference', $$Undeniable on-screen citation of one discrete moment: a recreated scene or shot, a line, gag, prop, poster, clip or music cue. Typical evidence: "that sequence is my nod to...", or a clip visible in the film. Not this: the whole film was the model (Narrative or Technical), or only a critic sees the resemblance (Critical analysis).$$),
('Formative director', $$The director as a whole is a declared idol, teacher or reference, beyond any single film. Typical evidence: "I love his films, they had a great influence on me", or having worked under them. If films are named, they only illustrate the admiration. Not this: one listed film and nothing said about its director (Favorite movie).$$),
('Favorite movie', $$The film appears on a list or ballot, or is named as a favorite or a fond memory, with no stated link to the work. Typical evidence: Letterboxd top 4, Sight & Sound ballot, LaCinetek, Criterion picks. Not this: the same source says what it gave them (use the type that fits).$$),
('Conscious rejection', $$The influence is the decision to differ: "we eschewed X for Y", "we avoided X", "we deliberately went the opposite way". It goes to X, the rejected one; Y needs its own statement.$$),
('Critical analysis', $$The only voice is external: a critic, scholar, essay or review draws the link and neither the director nor a collaborator declares it. Statements by cinematographers, writers, producers or actors of the film are not this: they count as direct.$$)
) v(n, d) where t.name like '%-' || v.n;

insert into public.guides (id, body) values ('influencias', $$TYPES
- Always give the type by its name, never by number: numbering has changed over time, so "4-General influence" in an old header means General influence.
- Precedence when several types fit the same pair of films: Narrative > Technical > General > Specific reference > Formative director > Favorite movie. General only applies when the source does not say what was taken; a cited scene is a Specific reference, not General. Conscious rejection and Critical analysis are used only when they are the nature of the evidence.
- Decide from the sentence about that film. The block header lists the types of the whole block, so use it only when the sentence is not conclusive.
- A film known only from lists is Favorite movie, unless the same block shows the director declared as an idol or reference as a whole: then it is Formative director.
- "Direct adaptation" is deprecated: a concrete adaptation is Narrative influence or Specific reference; without detail, General influence.

FILMS
- One entry per pair of films. Film titles and names as in TMDB; add the year if the title is shared: "Suspiria (1977)".
- The influenced film is declared only if the source ties the influence to it: a bracket at the end of the bullet, or a press interview clearly about that film. Check the context before linking them.
- In this graph every influence joins two films. If one side is not declared, propose the most fitting film (from the subject's filmography, or the most representative one by the influencer) and mark it as inferred. Never present it as declared.

WHAT COUNTS
- Statements by the director always count. So do collaborators (cinematographers, writers, producers, actors), official press notes, speeches, Q&As, commentaries, contextual remarks in ballots and fond memories of a specific film.
- External attributions count, always as Critical analysis.
- IMDb Quotes and Connections count when the source is identifiable.
- Does not count: Wikipedia, IMDb bios, stylistic similarity nobody states, vague mentions without a title ("inspired by anime"), influences the director denied.
- Raise a flag, do not decide: TV series, artists outside cinema, co-directed films where it is unclear who spoke, contradictory statements, unverified quotes.

POINTS
- One point per independent source. The same press junket is one point even if several outlets print it.
- Different films in one source are separate points, unless they are only named together in one breath: that is one point. Several quotes on the same film in one source are separate points only if each adds something different.
- Statements from different years or promotional cycles are separate points.

Write quotes and descriptions in English. Keep original wording in quotation marks only if it is a real quote.$$),
('investigar', $$SOURCES, in this order
1 Letterboxd top 4 (mandatory). 2 LaCinetek. 3 individual BFI Sight & Sound ballot. 4 Criterion Closet. 5 Criterion Top 10, Adventures in Moviegoing, Under the Influence. 6 Academy A.Frame. 7 Le Cinéma Club Q&A. 8 DGA Quarterly Screening Room. 9 Rotten Tomatoes Five Favorites, Fandango Top 10. 10 IMDb Quotes. 11 official press notes. 12 festival speeches and tributes. 13 specialized press. 14 press in the director's own language (Japanese: Cinemore, Scenario Club, Kinema Junpo; French: Cahiers, Positif, Le Cinéma Club; Latin American: Metrograph, Spanish and Portuguese press). 15 Sunday Independent and similar. 16 DVD commentaries and Q&As. 17 statements by collaborators.

METHOD
- Check Letterboxd and the BFI ballot before any general search.
- Put the director's name in quotes together with a film title or an outlet; broad "influences" queries return little. Search in their native language as well as in English.
- Look for "to make X I watched Y", "Y was a reference for X", "5 films that inspired X" and tribute speeches.
- Confirm which film an interview was promoting before linking an influence to it.
- Report only what is new compared with what is already loaded and written.$$);
