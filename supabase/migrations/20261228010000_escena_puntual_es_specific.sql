-- Si la influencia se limita a una escena, un plano o un episodio, va como
-- Specific reference, aunque lo tomado sea narrativo o técnico.
update guides set body = replace(body,
  'a cited scene is a Specific reference, not General.',
  'a cited scene is a Specific reference, not General. When the source limits the influence to one scene, shot, montage or episode, it is a Specific reference even if what was taken is narrative or technical; Narrative and Technical are for the work as a whole.')
where id = 'influencias'
  and body like '%a cited scene is a Specific reference, not General.%'
  and body not like '%limits the influence to one scene%';
