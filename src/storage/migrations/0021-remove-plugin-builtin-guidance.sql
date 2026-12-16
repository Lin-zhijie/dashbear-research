-- 对称式独立四层迁移：文献内置经验迁出核心 SQLite，归由 @dashbear/plugin-literature (Folio) 独立只读承载。
-- 严格保留所有用户自建条目（source != 'builtin'），绝不删除人工维护的经验。
DELETE FROM guidance_entries
WHERE source = 'builtin'
  AND id IN (
    'gent_lit_master_guide',
    'gent_lit_dir_cs',
    'gent_lit_dir_ic',
    'gent_lit_dir_netcomm',
    'gent_lit_dir_neural_networks',
    'gent_lit_platform_observations',
    'gent_lit_corpus_practice'
  );
