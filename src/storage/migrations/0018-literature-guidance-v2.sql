-- 经验体系 v2 收敛：清理 v1 遗留的 13 条工程碎片种子，并收回多余的 full_text_access 类别（保留任何用户自建条目）。
DELETE FROM guidance_entries
WHERE source = 'seed'
  AND id IN (
    'gent_lit_g01_source_failure',
    'gent_lit_g02_conservative_dedupe',
    'gent_lit_g03_doi_ra_chinese',
    'gent_lit_g04_source_tiers',
    'gent_lit_g05_api_first',
    'gent_lit_g06_cross_validation',
    'gent_lit_g07_four_layer_evidence',
    'gent_lit_g08_platform_observations',
    'gent_lit_g09_download_boundaries',
    'gent_lit_g10_screening_qc',
    'gent_lit_g11_user_corpus',
    'gent_lit_g12_evidence_grading',
    'gent_lit_g13_untrusted_results'
  );

DELETE FROM guidance_categories
WHERE id = 'gcat_full_text_access'
  AND NOT EXISTS (
    SELECT 1 FROM guidance_entries WHERE category_id = 'gcat_full_text_access'
  );
