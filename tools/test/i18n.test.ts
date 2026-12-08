import assert from 'node:assert/strict';
import test from 'node:test';
import { LANGUAGES, display, matchLanguage, messages, preferredLanguage, setLanguage, t, type Language } from '../../src/i18n/index.ts';

test('every message has seven versions with the same arguments', () => {
  const keys = new Set<string>();
  const slots = (text: string) => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();
  for (const row of messages) {
    const [source, ...translations] = row.split('|');
    assert.ok(!keys.has(source), source);
    keys.add(source);
    assert.equal(translations.length + 1, Object.keys(LANGUAGES).length, source);
    for (const translation of translations) {
      assert.ok(translation.trim(), source);
      assert.deepEqual(slots(translation), slots(source), source);
    }
  }
});

test('switching languages formats live messages and text from old saves', () => {
  try {
    assert.equal(Object.keys(LANGUAGES)[0], 'en');
    assert.equal(preferredLanguage('de'), 'de');
    assert.equal(preferredLanguage(null), 'en');
    assert.equal(preferredLanguage('constructor'), 'en');
    const progress: Record<Language, string> = {
      'zh-Hant': '進度', 'zh-Hans': '进度', en: 'Progress', es: 'Avance',
      de: 'Fortschritt', fr: 'Avancement', ja: '進捗',
    };
    for (const [language, label] of Object.entries(progress)) {
      setLanguage(preferredLanguage(language));
      assert.equal(t('進度'), label);
    }
    setLanguage('en');
    assert.equal(display('搬運 鋼筋 → A棟 1F地坪'), 'Carry Rebar → Building A · Ground floor');
    assert.equal(display('租用並調派 挖土機 #2 進場'), 'Rented and dispatched Excavator #2');
    assert.equal(display('自動訂購 鋼筋 8'), 'Auto order: Rebar × 8');
    assert.equal(display('A棟 住宅大樓 樑板澆置（7F 第2區）完成'),
      'A · Residential tower · Completed: Beam and slab pour (7F, zone 2)');
    assert.equal(display('A棟 住宅大樓 柱牆澆置（6F/1區）開始調度 14.1 m³'),
      'A · Residential tower · Column and wall pour (6F, zone 1): dispatching 14.1 m³');
    assert.equal(display('Mike Kowalski（普工）'), 'Mike Kowalski (General laborer)');
    assert.equal(display('陳志明（普工）'), '陳志明 (General laborer)');
    assert.equal(display('塔吊零件車（標準節）'), 'Crane parts truck (Mast section)');
    assert.equal(display('平板貨車（標準節）'), 'Flatbed truck (Mast section)');
    assert.equal(display('平板貨車（鋼筋）'), 'Flatbed truck (Rebar)');
    assert.equal(display('頂升加節（第 1/3 節）：油缸頂升'),
      'Climbing and adding mast sections (section 1/3): Extend hydraulic jack');
    setLanguage('fr');
    assert.equal(display('搬運 鋼筋 → A棟 1F地坪'), 'Porter Armatures → Bâtiment A · Rez-de-chaussée');
    setLanguage('zh-Hans');
    assert.equal(display('砂石車 DT-1'), '自卸卡车 DT-1');
  } finally {
    setLanguage('en');
  }
});

test('auto-detects browser languages with BCP-47 matching while respecting saved preference', () => {
  assert.equal(matchLanguage('zh-TW'), 'zh-Hant');
  assert.equal(matchLanguage('zh-HK'), 'zh-Hant');
  assert.equal(matchLanguage('zh-Hant-TW'), 'zh-Hant');
  assert.equal(matchLanguage('zh-CN'), 'zh-Hans');
  assert.equal(matchLanguage('zh-SG'), 'zh-Hans');
  assert.equal(matchLanguage('zh_Hans_CN'), 'zh-Hans');
  assert.equal(matchLanguage('en-US'), 'en');
  assert.equal(matchLanguage('es-419'), 'es');
  assert.equal(matchLanguage('de-AT'), 'de');
  assert.equal(matchLanguage('fr-CA'), 'fr');
  assert.equal(matchLanguage('ja-JP'), 'ja');
  assert.equal(matchLanguage('ko-KR'), null);

  assert.equal(preferredLanguage(null, ['en-US', 'zh-TW']), 'en');
  assert.equal(preferredLanguage(null, ['ko-KR', 'ja-JP', 'en-US']), 'ja');
  assert.equal(preferredLanguage(null, ['ko-KR', 'pt-BR']), 'en');
  assert.equal(preferredLanguage('fr', ['en-US']), 'fr');
  assert.equal(preferredLanguage('invalid', ['zh-CN']), 'zh-Hans');
});
