import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildFormulaChartsData,
  buildTraceabilityGraph,
  loadExtendedSpecs,
  loadFeaturesFromDir,
  parseDecisionLog,
  parseFeature,
  parseFormulas,
  parseGlossary,
  parseInvariants,
  parseNonGoals,
  parseOpenQuestions,
  parseOverrideTargets,
  parseParameters,
  parseStateDiagram,
  parseStateTransitions,
  renderFormulaExpression,
  renderHtml,
  renderInlineCodeText,
  renderParameterValue,
  renderStateDiagram,
  resolveDecisionAddendums,
  validateExtendedSpecs,
  validateInvariantTests,
  validateNoLineNumberRefs,
  validateNoRawMarkdown,
  validateSymbolRefs,
} from './build-spec-html.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

describe('build-spec-html', () => {
  it('parses Japanese Gherkin with tags and data tables', () => {
    const sample = `# language: ja
@APP-LAYER
機能: サンプル機能
  説明テキスト

  @APP-TEST-01 @ref:BIZ-TEST-01 @Inferred
  シナリオ: テーブル付きシナリオ
    前提 初期状態である
      | ID | 値 |
      | a  | 10 |
    もし 行動する
    ならば 結果になる
`;
    const parsed = parseFeature(sample, 'sample.feature');
    assert.equal(parsed.name, 'サンプル機能');
    assert.equal(parsed.scenarios.length, 1);
    assert.deepEqual(parsed.scenarios[0].ownTags, ['@APP-TEST-01', '@ref:BIZ-TEST-01', '@Inferred']);
    assert.equal(parsed.scenarios[0].steps[0].table.length, 2);
    assert.deepEqual(parsed.scenarios[0].steps[0].table[1], ['a', '10']);
  });

  it('links actual project business and app feature files with zero broken links', () => {
    const biz = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'business'));
    const app = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'app'));
    const graph = buildTraceabilityGraph(biz, app);

    assert.ok(graph.stats.bizCount >= 10, 'Expected at least 10 business scenarios');
    assert.ok(graph.stats.appCount >= 10, 'Expected at least 10 app scenarios');
    assert.equal(graph.unlinkedBiz.length, 0, `Unlinked BIZ: ${graph.unlinkedBiz.join(', ')}`);
    assert.equal(graph.orphanApps.length, 0, `Orphan APP: ${JSON.stringify(graph.orphanApps)}`);

    const html = renderHtml(graph);
    assert.match(html, /BIZ-EXP-01/);
    assert.match(html, /BIZ-CMB-04/);
    assert.match(html, /不採用/);
    assert.match(html, /APP-BOS-01/);
    assert.match(html, /回復の泉/);
  });

  it('detects broken @ref links and unlinked business scenarios', () => {
    const biz = [
      parseFeature(
        `# language: ja
機能: BIZ
  @BIZ-1 @Confirmed
  シナリオ: B1
    前提 A
`,
        'b.feature',
      ),
    ];
    const app = [
      parseFeature(
        `# language: ja
機能: APP
  @APP-1 @ref:BIZ-MISSING @Inferred
  シナリオ: A1
    前提 A
`,
        'a.feature',
      ),
    ];
    const graph = buildTraceabilityGraph(biz, app);
    assert.deepEqual(graph.unlinkedBiz, ['BIZ-1']);
    assert.equal(graph.orphanApps.length, 1);
    assert.equal(graph.stats.brokenCount, 2);
  });

  it('parses @Confirmed @AIProposed Gherkin tags as Confirmed with ai origin', () => {
    const biz = [
      parseFeature(
        `# language: ja
機能: BIZ
  @BIZ-AI-1 @Confirmed
  シナリオ: B1
    前提 A
`,
        'b.feature',
      ),
    ];
    const app = [
      parseFeature(
        `# language: ja
機能: APP
  @APP-AI-1 @ref:BIZ-AI-1 @Confirmed @AIProposed
  シナリオ: A1
    前提 A
`,
        'a.feature',
      ),
    ];
    const graph = buildTraceabilityGraph(biz, app);
    assert.equal(graph.stats.brokenCount, 0);
    assert.equal(graph.appScenarios[0].status, 'Confirmed');
    assert.equal(graph.appScenarios[0].statusOrigin, 'ai');
    const html = renderHtml(graph);
    assert.match(html, /確定 \(AI提案\)/);
  });

  it('parses glossary, parameters (with goal), formulas, open-questions, non-goals, state transitions, invariants, and decision log formats', () => {
    const glossary = parseGlossary(
      `# 用語集
| ID | 用語 | 別名・コード表記 | 定義 | 状態 | 関連ID | 出典・備考 |
| --- | --- | --- | --- | --- | --- | --- |
| GLS-X1 | テスト用語 | \`testTerm\` | 説明 | Disputed | BIZ-X1 | note |
`,
      '/tmp/specs/glossary.md',
    );
    assert.equal(glossary.relativePath, 'specs/glossary.md');
    assert.equal(glossary.items.length, 1);
    assert.equal(glossary.items[0].status, 'Disputed');
    assert.deepEqual(glossary.items[0].refs, ['BIZ-X1']);

    const params = parseParameters(
      `# パラメータ表
| ID | カテゴリ | パラメータ名 | 現行値 | 単位・形式 | 狙い（体験目標） | 状態 | 関連ID | 元コード参照 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PRM-X1 | 戦闘 | 射程 | \`180\` | \`px\` | 交戦距離の上限を保つ | Inferred | GLS-X1 | \`src/game/equipment.ts\` |
| PRM-X2 | 戦闘 | 予備 | \`10\` | \`px\` |  | Unknown | GLS-X1 | \`src/game/equipment.ts\` |
| PRM-X3 | 戦闘 | 速度 | \`210\` | \`px/s\` | 快適テンポ | Confirmed (AI提案) | GLS-X1 | \`src/game/engine.ts\` |
`,
      '/tmp/specs/parameters.md',
    );
    assert.equal(params.items[0].id, 'PRM-X1');
    assert.equal(params.items[0].status, 'Inferred');
    assert.equal(params.items[0].value, '`180`');
    assert.equal(params.items[0].goal, '交戦距離の上限を保つ');
    assert.equal(params.items[1].goal, '');
    assert.equal(params.items[2].status, 'Confirmed');
    assert.equal(params.items[2].statusOrigin, 'ai');

    const formulas = parseFormulas(
      `# 計算式シート
| ID | 名称 | 式 | 入力（パラメータIDで参照） | 出力と単位 | 状態 | 関連ID | 元コード参照 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| FML-X1 | テスト式 | \`x * PRM-X1\` | \`x\`, \`PRM-X1\` | \`値 (px)\` | Inferred | PRM-X1 | \`src/game/engine.ts\` |
`,
      '/tmp/specs/formulas.md',
    );
    assert.equal(formulas.relativePath, 'specs/formulas.md');
    assert.equal(formulas.items.length, 1);
    assert.equal(formulas.items[0].id, 'FML-X1');
    assert.equal(formulas.items[0].status, 'Inferred');
    assert.deepEqual(formulas.items[0].refs, ['PRM-X1']);

    const openQuestions = parseOpenQuestions(
      `# 未決事項リスト
| ID | 論点 | 状態 | 関連ID | 決めるタイミング・トリガー | 保留している間の影響 |
| --- | --- | --- | --- | --- | --- |
| OQ-X1 | 未決論点 | Disputed | GLS-X1 | 次回判断時 | 暫定値で動作 |
`,
      '/tmp/specs/open-questions.md',
    );
    assert.equal(openQuestions.relativePath, 'specs/open-questions.md');
    assert.equal(openQuestions.items[0].id, 'OQ-X1');
    assert.equal(openQuestions.items[0].status, 'Disputed');
    assert.equal(openQuestions.items[0].trigger, '次回判断時');

    const nonGoals = parseNonGoals(
      `# やらないことリスト

> ここに書かれたものは未定義ではなく、意図的に存在しない。AIはこれらを補完・実装・仕様追加しない

| ID | やらないこと | 理由 | 状態 | 関連ID |
| --- | --- | --- | --- | --- |
| NG-X1 | 設置タレット | 放置されるため | Confirmed | DEC-X1 |
`,
      '/tmp/specs/non-goals.md',
    );
    assert.equal(
      nonGoals.declaration,
      'ここに書かれたものは未定義ではなく、意図的に存在しない。AIはこれらを補完・実装・仕様追加しない',
    );
    assert.equal(nonGoals.items[0].id, 'NG-X1');
    assert.equal(nonGoals.items[0].status, 'Confirmed');

    const transitions = parseStateTransitions(
      `# 状態遷移図
\`\`\`mermaid
stateDiagram-v2
  playing --> gameover : hp <= 0
\`\`\`
| ID | 遷移元 | トリガー・条件 | 遷移先 | 状態 | 関連ID | 備考 |
| --- | --- | --- | --- | --- | --- | --- |
| ST-X1 | playing | ポーズ | 未定義 | Unknown | PRM-X1 | 保留 |
`,
      '/tmp/specs/state-transitions.md',
    );
    assert.equal(transitions.mermaidBlocks.length, 1);
    assert.match(transitions.mermaidBlocks[0], /stateDiagram-v2/);
    assert.equal(transitions.items[0].isUndefined, true);
    assert.equal(transitions.items[0].status, 'Unknown');

    const invariants = parseInvariants(
      `# 不変条件
| ID | 分類 | 不変条件 | 検証箇所 | 状態 | 関連ID | 備考 |
| --- | --- | --- | --- | --- | --- | --- |
| INV-X1 | HP | 0以上 | test | Confirmed | PRM-X1 | ok |
`,
      '/tmp/specs/invariants.md',
    );
    assert.equal(invariants.items[0].id, 'INV-X1');

    const decisions = parseDecisionLog(
      `# 決定ログ
| ID | 日付 | 決定者 | 決定事項 | 理由・背景 | 状態 | 状態遷移 | 関連ID | 再検討トリガー |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DEC-X1 | 2026-11-14 | 先輩 | 決定 | 理由 | Confirmed | Inferred → Confirmed | GLS-X1 | トリガー |
`,
      '/tmp/specs/decisions.md',
    );
    assert.equal(decisions.items[0].id, 'DEC-X1');
    assert.equal(decisions.items[0].transition, 'Inferred → Confirmed');
  });

  it('dynamically updates formula chart values when parameters change', () => {
    const baseParams = parseParameters(
      `| ID | カテゴリ | パラメータ名 | 現行値 | 単位・形式 | 狙い（体験目標） | 状態 | 関連ID | 元コード参照 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PRM-04 | プレイヤー | 経験値 | \`25\`（Lv毎に \`×1.22\`） | \`EXP\` |  | Inferred | BIZ-GRW-01 | engine.ts |
| PRM-17 | 戦闘 | コアショット | \`威力 12 / CD 0.62s / 射程 140px / 発射数閾値 3, 7, 12 SP (最大 4発)\` | \`DMG\` |  | Inferred | APP-CMB-06 | engine.ts |
`,
      'specs/parameters.md',
    );
    const modifiedParams = parseParameters(
      `| ID | カテゴリ | パラメータ名 | 現行値 | 単位・形式 | 狙い（体験目標） | 状態 | 関連ID | 元コード参照 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PRM-04 | プレイヤー | 経験値 | \`50\`（Lv毎に \`×1.50\`） | \`EXP\` |  | Inferred | BIZ-GRW-01 | engine.ts |
| PRM-17 | 戦闘 | コアショット | \`威力 20 / CD 0.50s / 射程 150px / 発射数閾値 2, 5, 10 SP (最大 4発)\` | \`DMG\` |  | Inferred | APP-CMB-06 | engine.ts |
`,
      'specs/parameters.md',
    );

    const chartsBase = buildFormulaChartsData(baseParams);
    const chartsMod = buildFormulaChartsData(modifiedParams);
    assert.equal(chartsBase[0].rows[0].expToNext, 25);
    assert.equal(chartsBase[0].rows[1].expToNext, 31);
    assert.equal(chartsMod[0].rows[0].expToNext, 50);
    assert.equal(chartsMod[0].rows[1].expToNext, 75);
    assert.equal(chartsMod[1].rows[0].damage, 20);
    assert.equal(chartsMod[1].rows[2].shotCount, 2); // sp=2 hits threshold 2 in modifiedParams
  });

  it('validates extended spec ID references with zero broken links and renders all 10 sections, formula charts, and filters', () => {
    const biz = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'business'));
    const app = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'app'));
    const graph = buildTraceabilityGraph(biz, app);
    const extended = loadExtendedSpecs(projectRoot);
    const validation = validateExtendedSpecs(graph, extended);

    assert.ok(extended.glossary && extended.glossary.items.length >= 10);
    assert.ok(extended.parameters && extended.parameters.items.length >= 20);
    assert.ok(extended.formulas && extended.formulas.items.length >= 10);
    assert.ok(extended.stateTransitions && extended.stateTransitions.items.length >= 8);
    assert.ok(extended.invariants && extended.invariants.items.length >= 5);
    assert.ok(extended.openQuestions && extended.openQuestions.items.length >= 5);
    assert.ok(extended.nonGoals && extended.nonGoals.items.length >= 5);
    assert.ok(extended.decisions && extended.decisions.items.length >= 5);

    assert.equal(
      validation.brokenDocRefs.length,
      0,
      `Broken extended doc refs: ${JSON.stringify(validation.brokenDocRefs)}`,
    );
    assert.ok(validation.disputedTerms.length >= 1, 'Expected at least 1 Disputed term for dashboard');
    assert.ok(validation.undefinedTransitions.length >= 1, 'Expected at least 1 未定義 transition for dashboard');

    // Every formula row must reference at least one PRM-xx parameter
    for (const fml of extended.formulas.items) {
      assert.match(fml.formula, /PRM-\d{2}/, `Formula ${fml.id} must reference PRM-xx`);
    }

    const html = renderHtml(graph, 'Dungeon Survivor — 仕様書ビューア', extended);

    // 1. All 10 sections present in single HTML
    for (const secId of [
      'sec-overview',
      'sec-gherkin',
      'sec-glossary',
      'sec-parameters',
      'sec-formulas',
      'sec-state-transitions',
      'sec-invariants',
      'sec-open-questions',
      'sec-non-goals',
      'sec-decisions',
    ]) {
      assert.match(html, new RegExp(`id="${secId}"`), `Missing section #${secId}`);
    }

    // 2. Non-goals declaration appears verbatim & Confirmed (AI提案) badge renders
    assert.match(
      html,
      /ここに書かれたものは未定義ではなく、意図的に存在しない。AIはこれらを補完・実装・仕様追加しない/,
    );
    assert.match(html, /確定 \(AI提案\)/);

    // 3. Disputed terms and 未定義 transitions surfaced in Overview dashboard with counts & links
    assert.match(html, new RegExp(`Disputed（要調整）用語.*${validation.disputedTerms.length}件`, 's'));
    assert.match(html, new RegExp(`「未定義」の状態遷移.*${validation.undefinedTransitions.length}件`, 's'));
    for (const term of validation.disputedTerms) {
      assert.match(html, new RegExp(`href="#${term.id}"`));
    }
    for (const tr of validation.undefinedTransitions) {
      assert.match(html, new RegExp(`href="#${tr.id}"`));
    }

    // 4. Status filter buttons across all 4 core review statuses + search across sections
    for (const f of ['all', 'inferred', 'confirmed', 'disputed', 'unknown']) {
      assert.match(html, new RegExp(`data-filter="${f}"`));
    }
    for (const sec of [
      'glossary',
      'parameters',
      'formulas',
      'transitions',
      'invariants',
      'open-questions',
      'non-goals',
      'decisions',
    ]) {
      assert.match(html, new RegExp(`class="spec-row[^"]*"[^>]*data-section="${sec}"`));
    }

    // 5. Formula charts + numeric fallback tables exist ONLY inside #sec-formulas
    const chartsActual = buildFormulaChartsData(extended.parameters);
    const expChart = chartsActual.find((c) => c.id === 'chart-exp-curve');
    const coreChart = chartsActual.find((c) => c.id === 'chart-core-shot');
    const skillChart = chartsActual.find((c) => c.id === 'chart-skill-curve');
    assert.ok(expChart && coreChart && skillChart);
    assert.equal(expChart.rows.length, 25);
    assert.equal(expChart.rows[0].lv, 1);
    assert.equal(expChart.rows[0].expToNext, 25);
    assert.equal(expChart.rows[15].lv, 16);
    assert.equal(expChart.rows[15].expToNext, expChart.rows[14].expToNext + 220);
    assert.equal(expChart.rows[24].lv, 25);
    assert.equal(expChart.rows[24].expToNext, expChart.rows[14].expToNext + 220 * 10);
    assert.equal(coreChart.rows[0].damage, 14);
    assert.equal(coreChart.rows[0].cooldown, 0.58);
    assert.equal(coreChart.rows[0].range, 180);
    assert.equal(coreChart.rows[0].shotCount, 1);
    assert.equal(coreChart.rows[1].range, 200);
    assert.equal(coreChart.rows[1].shotCount, 3);
    assert.equal(coreChart.rows[5].damage, 51);
    assert.equal(coreChart.rows[5].shotCount, 5);
    assert.equal(coreChart.rows[5].cooldown, 0.394);
    assert.equal(coreChart.rows[5].range, 290);
    assert.equal(coreChart.rows[5].dps, 647.2);
    assert.equal(skillChart.rows[2].tier3CumSp, 5);
    assert.equal(skillChart.rows[3].tier3Cost, null);
    assert.equal(skillChart.rows[4].tier1Cost, 2);
    assert.equal(skillChart.rows[5].tier1CumSp, 7);
    assert.equal(skillChart.rows[5].tier2CumSp, 8);
    assert.match(skillChart.formulaExpr, /Lv1-3:1\/Lv4-5:2\(計7SP\)/);
    assert.equal(skillChart.rows[5].armBasePct, 170);
    assert.equal(skillChart.rows[5].armOverclockPct, 32);

    const formulasStart = html.indexOf('<section id="sec-formulas"');
    const transitionsStart = html.indexOf('<section id="sec-state-transitions"');
    assert.ok(formulasStart !== -1 && transitionsStart > formulasStart);
    const formulasSlice = html.slice(formulasStart, transitionsStart);
    const outsideBefore = html.slice(0, formulasStart);
    const outsideAfter = html.slice(transitionsStart);
    assert.match(formulasSlice, /id="formulaChartsGrid"/);
    assert.match(formulasSlice, /class="formula-fallback-wrap"/);
    assert.match(formulasSlice, /chart-exp-curve/);
    assert.match(formulasSlice, /chart-core-shot/);
    assert.match(formulasSlice, /chart-skill-curve/);
    assert.doesNotMatch(outsideBefore, /class="formula-chart-card"/);
    assert.doesNotMatch(outsideAfter, /class="formula-chart-card"/);

    // 6. Mermaid source + client render + raw source fallback included
    assert.match(html, /id="mermaidDiagram"/);
    assert.match(html, /id="mermaidSource"/);
    assert.match(html, /stateDiagram-v2/);
    assert.match(html, /フォールバック/);

    // 7. Source links for glossary, parameters, formulas, open-questions, non-goals
    assert.match(html, /href="\.\.\/specs\/glossary\.md#GLS-01"/);
    assert.match(html, /href="\.\.\/specs\/parameters\.md#PRM-01"/);
    assert.match(html, /href="\.\.\/specs\/formulas\.md#FML-01"/);
    assert.match(html, /href="\.\.\/specs\/open-questions\.md#OQ-01"/);
    assert.match(html, /href="\.\.\/specs\/non-goals\.md#NG-01"/);
  });

  it('detects broken ID references inside extended specification documents', () => {
    const graph = buildTraceabilityGraph([], []);
    const brokenExtended = {
      glossary: parseGlossary(
        `| ID | 用語 | 別名・コード表記 | 定義 | 状態 | 関連ID | 出典・備考 |
| --- | --- | --- | --- | --- | --- | --- |
| GLS-1 | T | a | def | Disputed | MISSING-ID-999 | note |
`,
        'specs/glossary.md',
      ),
      parameters: null,
      formulas: null,
      stateTransitions: parseStateTransitions(
        `| ID | 遷移元 | トリガー・条件 | 遷移先 | 状態 | 関連ID | 備考 |
| --- | --- | --- | --- | --- | --- | --- |
| ST-1 | playing | ev | 未定義 | Unknown | GLS-1 | ok |
`,
        'specs/state-transitions.md',
      ),
      invariants: null,
      openQuestions: null,
      nonGoals: null,
      decisions: null,
    };
    const validation = validateExtendedSpecs(graph, brokenExtended);
    assert.equal(validation.brokenDocRefs.length, 1);
    assert.deepEqual(validation.brokenDocRefs[0], {
      sourceId: 'GLS-1',
      sourceFile: 'specs/glossary.md',
      missingRef: 'MISSING-ID-999',
    });
    assert.equal(validation.disputedTerms.length, 1);
    assert.equal(validation.undefinedTransitions.length, 1);
  });

  it('resolves all actual project decision addendums mechanically and renders overridden badge + grouped rows', () => {
    const biz = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'business'));
    const app = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'app'));
    const graph = buildTraceabilityGraph(biz, app);
    const extended = loadExtendedSpecs(projectRoot);
    const resolved = resolveDecisionAddendums(extended.decisions);

    assert.equal(resolved.unmatchedAddendums.length, 0);
    assert.equal(resolved.matchedAddendumIds.size, 10);
    assert.deepEqual(resolved.brokenOverrideTargets, []);
    for (const baseId of [
      'DEC-03',
      'DEC-06',
      'DEC-07',
      'DEC-08',
      'DEC-10',
      'DEC-11',
      'DEC-12',
      'DEC-17',
      'DEC-18',
      'DEC-19',
    ]) {
      const list = resolved.addendumsByBaseId.get(baseId);
      assert.ok(list && list.length === 1, `Expected 1 addendum for ${baseId}`);
      assert.equal(list[0].id, `${baseId}-addendum`);
    }

    for (const targetId of ['DEC-20', 'DEC-21', 'DEC-22', 'DEC-28', 'DEC-29']) {
      const overrides = resolved.overrideAddendumsByTargetId.get(targetId);
      assert.ok(overrides && overrides.length === 1, `Expected 1 override addendum for ${targetId}`);
      assert.equal(overrides[0].id, 'DEC-19-addendum');
    }
    assert.equal(resolved.overrideAddendumsByTargetId.has('DEC-25'), false);
    assert.equal(resolved.overrideAddendumsByTargetId.has('DEC-30'), false);

    const html = renderHtml(graph, 'Dungeon Survivor — 仕様書ビューア', extended);
    const decStart = html.indexOf('<section id="sec-decisions"');
    const decSlice = html.slice(decStart);
    assert.match(
      decSlice,
      /id="DEC-10"[\s\S]*?badge-overridden">上書きあり<\/span>[\s\S]*?<\/tr>\s*<tr id="DEC-10-addendum" class="spec-row decision-addendum-row"/,
    );
    assert.equal((decSlice.match(/<tr id="DEC-10-addendum"/g) || []).length, 1);
    assert.equal((decSlice.match(/<tr id="DEC-19-addendum"/g) || []).length, 1);
    for (const targetId of ['DEC-20', 'DEC-21', 'DEC-22', 'DEC-28', 'DEC-29']) {
      assert.match(
        decSlice,
        new RegExp(
          `<tr id="${targetId}"(?:(?!<\\/tr>)[\\s\\S])*?badge-overridden">上書きあり<\\/span>(?:(?!<\\/tr>)[\\s\\S])*?href="#DEC-19-addendum"(?:(?!<\\/tr>)[\\s\\S])*?<\\/tr>`,
        ),
      );
    }

    const addendumRows = extended.decisions.items.filter((item) => item.id.endsWith('-addendum'));
    assert.equal(addendumRows.length, 10);
    for (const addendum of addendumRows) {
      assert.equal(addendum.decider, '同期（AI作成・先輩確認）', `Expected sync decider for ${addendum.id}`);
      assert.match(
        decSlice,
        new RegExp(
          `<tr id="${addendum.id}"(?:(?!<\\/tr>)[\\s\\S])*?<div class="sub-code">同期（AI作成・先輩確認）<\\/div>(?:(?!<\\/tr>)[\\s\\S])*?<\\/tr>`,
        ),
      );
    }
  });

  it('handles explicit override-target markers (present, absent, and nonexistent target DEC)', () => {
    assert.deepEqual(parseOverrideTargets('補足（上書き対象: `DEC-02`、DEC-03, DEC-02）'), ['DEC-02', 'DEC-03']);

    // 1) マーカーあり: DEC-01-addendum の上書き対象 DEC-02, DEC-03 のみにバッジとリンクが付く（DEC-04 は refs にあるが付かない）
    const withMarker = parseDecisionLog(
      `| ID | 日付 | 決定者 | 決定事項 | 理由・背景 | 状態 | 状態遷移 | 関連ID | 再検討トリガー |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DEC-01 | 2026-11-14 | 先輩 | 元1 | 理由 | Confirmed | - | GLS-01 | - |
| DEC-02 | 2026-11-14 | 先輩 | 元2 | 理由 | Confirmed | - | GLS-01 | - |
| DEC-03 | 2026-11-14 | 先輩 | 元3 | 理由 | Confirmed | - | GLS-01 | - |
| DEC-04 | 2026-11-14 | 先輩 | 新正本 | 理由 | Confirmed | - | GLS-01 | - |
| DEC-01-addendum | 2026-11-25 | 先輩 | 統合注記（上書き対象: DEC-02, DEC-03） | 理由 | Confirmed | 補足 | DEC-01, DEC-02, DEC-03, DEC-04 | - |
`,
      'specs/decisions.md',
    );
    const res1 = resolveDecisionAddendums(withMarker);
    assert.deepEqual(res1.brokenOverrideTargets, []);
    assert.equal(res1.overrideAddendumsByTargetId.get('DEC-02')?.[0]?.id, 'DEC-01-addendum');
    assert.equal(res1.overrideAddendumsByTargetId.get('DEC-03')?.[0]?.id, 'DEC-01-addendum');
    assert.equal(res1.overrideAddendumsByTargetId.has('DEC-04'), false);

    const graph = buildTraceabilityGraph([], []);
    const html1 = renderHtml(graph, 'Test', { decisions: withMarker });
    const slice1 = html1.slice(html1.indexOf('<section id="sec-decisions"'));
    assert.equal((slice1.match(/<tr id="DEC-01-addendum"/g) || []).length, 1);
    assert.match(
      slice1,
      /<tr id="DEC-01"(?:(?!<\/tr>)[\s\S])*?badge-overridden">上書きあり<\/span>(?:(?!<\/tr>)[\s\S])*?<\/tr>/,
    );
    assert.match(
      slice1,
      /<tr id="DEC-02"(?:(?!<\/tr>)[\s\S])*?badge-overridden">上書きあり<\/span>(?:(?!<\/tr>)[\s\S])*?href="#DEC-01-addendum"(?:(?!<\/tr>)[\s\S])*?<\/tr>/,
    );
    assert.match(
      slice1,
      /<tr id="DEC-03"(?:(?!<\/tr>)[\s\S])*?badge-overridden">上書きあり<\/span>(?:(?!<\/tr>)[\s\S])*?href="#DEC-01-addendum"(?:(?!<\/tr>)[\s\S])*?<\/tr>/,
    );
    assert.doesNotMatch(slice1, /<tr id="DEC-04"(?:(?!<\/tr>)[\s\S])*?上書きあり(?:(?!<\/tr>)[\s\S])*?<\/tr>/);

    // 2) マーカーなし: 関連IDに他DECがあっても overrideAddendumsByTargetId は空で他DECにバッジが付かない
    const withoutMarker = parseDecisionLog(
      `| ID | 日付 | 決定者 | 決定事項 | 理由・背景 | 状態 | 状態遷移 | 関連ID | 再検討トリガー |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DEC-01 | 2026-11-14 | 先輩 | 元1 | 理由 | Confirmed | - | GLS-01 | - |
| DEC-02 | 2026-11-14 | 先輩 | 元2 | 理由 | Confirmed | - | GLS-01 | - |
| DEC-01-addendum | 2026-11-25 | 先輩 | マーカーなしの追記 | 理由 | Confirmed | 補足 | DEC-01, DEC-02 | - |
`,
      'specs/decisions.md',
    );
    const res2 = resolveDecisionAddendums(withoutMarker);
    assert.equal(res2.overrideAddendumsByTargetId.size, 0);
    const html2 = renderHtml(graph, 'Test', { decisions: withoutMarker });
    const slice2 = html2.slice(html2.indexOf('<section id="sec-decisions"'));
    assert.doesNotMatch(slice2, /<tr id="DEC-02"(?:(?!<\/tr>)[\s\S])*?上書きあり(?:(?!<\/tr>)[\s\S])*?<\/tr>/);

    // 3) 存在しないDEC: brokenOverrideTargets と validateExtendedSpecs.brokenDocRefs に検出される
    const brokenMarker = parseDecisionLog(
      `| ID | 日付 | 決定者 | 決定事項 | 理由・背景 | 状態 | 状態遷移 | 関連ID | 再検討トリガー |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DEC-01 | 2026-11-14 | 先輩 | 元1 | 理由 | Confirmed | - | GLS-01 | - |
| DEC-01-addendum | 2026-11-25 | 先輩 | 注記（上書き対象: DEC-999） | 理由 | Confirmed | 補足 | DEC-01 | - |
`,
      'specs/decisions.md',
    );
    const res3 = resolveDecisionAddendums(brokenMarker);
    assert.deepEqual(res3.brokenOverrideTargets, [
      { sourceId: 'DEC-01-addendum', sourceFile: 'specs/decisions.md', missingTarget: 'DEC-999' },
    ]);
    const val3 = validateExtendedSpecs(graph, { decisions: brokenMarker });
    assert.ok(val3.brokenDocRefs.some((b) => b.sourceId === 'DEC-01-addendum' && b.missingRef === 'DEC-999'));
  });

  it('leaves addendums unmatched when baseId is missing from refs, base DEC does not exist, or naming does not match', () => {
    const decisions = parseDecisionLog(
      `| ID | 日付 | 決定者 | 決定事項 | 理由・背景 | 状態 | 状態遷移 | 関連ID | 再検討トリガー |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DEC-01 | 2026-11-14 | 先輩 | 元決定1 | 理由 | Confirmed | - | GLS-01 | - |
| DEC-02 | 2026-11-14 | 先輩 | 元決定2 | 理由 | Confirmed | - | GLS-02 | - |
| DEC-01-addendum | 2026-11-25 | 先輩 | 正しく紐付く追記 | 理由 | Confirmed | 補足 | DEC-01, DEC-02 | - |
| DEC-02-addendum | 2026-11-25 | 先輩 | refsにDEC-02なし | 理由 | Confirmed | 補足 | DEC-01 | - |
| DEC-99-addendum | 2026-11-25 | 先輩 | 元DEC不在 | 理由 | Confirmed | 補足 | DEC-99 | - |
| CUSTOM-addendum | 2026-11-25 | 先輩 | 命名規則外 | 理由 | Confirmed | 補足 | DEC-01 | - |
`,
      'specs/decisions.md',
    );

    const resolved = resolveDecisionAddendums(decisions);
    assert.equal(resolved.matchedAddendumIds.size, 1);
    assert.ok(resolved.matchedAddendumIds.has('DEC-01-addendum'));
    assert.deepEqual(
      resolved.unmatchedAddendums.map((x) => x.id),
      ['DEC-02-addendum', 'DEC-99-addendum', 'CUSTOM-addendum'],
    );

    const graph = buildTraceabilityGraph([], []);
    const html = renderHtml(graph, 'Test', { decisions });
    const decSlice = html.slice(html.indexOf('<section id="sec-decisions"'));
    // DEC-01-addendum is grouped right below DEC-01 (before DEC-02) with no duplicate
    assert.match(
      decSlice,
      /id="DEC-01"[\s\S]*?上書きあり[\s\S]*?<\/tr>\s*<tr id="DEC-01-addendum" class="spec-row decision-addendum-row"[\s\S]*?<tr id="DEC-02"/,
    );
    assert.equal((decSlice.match(/<tr id="DEC-01-addendum"/g) || []).length, 1);
    // DEC-02 has no matched addendum, so no overridden badge
    assert.doesNotMatch(decSlice, /id="DEC-02"[\s\S]*?上書きあり[\s\S]*?<\/tr>/);
    // Unmatched addendums remain as normal rows without decision-addendum-row class
    assert.match(decSlice, /<tr id="DEC-02-addendum" class="spec-row"/);
    assert.match(decSlice, /<tr id="DEC-99-addendum" class="spec-row"/);
    assert.match(decSlice, /<tr id="CUSTOM-addendum" class="spec-row"/);
  });

  it('validates all actual project invariant test references with zero broken links', () => {
    const extended = loadExtendedSpecs(projectRoot);
    const result = validateInvariantTests(extended.invariants, projectRoot);
    assert.ok(result.checkedCount >= 14, `Expected >= 14 checked invariant test tags, got ${result.checkedCount}`);
    assert.deepEqual(result.brokenInvariantTests, []);
  });

  it('detects broken single/composite test tags, missing test files, and missing tags while skipping non-test rows', () => {
    const mockInvariants = parseInvariants(
      `| ID | 分類 | 不変条件 | 検証箇所 | 状態 | 関連ID | 備考 |
| --- | --- | --- | --- | --- | --- | --- |
| INV-OK | 正常 | 正常参照 | \`src/game/engine.test.ts\` (\`[APP-MAP-03]\`), \`src/game/loadout.test.ts\` (\`[INV-09 / APP-GRW-04]\`) | Confirmed | APP-MAP-03 | ok |
| INV-SKIP | 対象外 | テストファイル参照なし | \`src/main.ts#L403\`, \`src/core/collision.ts\` | Inferred | APP-MAP-02 | skip |
| INV-BAD-SINGLE | 異常1 | 存在しない単一タグ | \`src/game/engine.test.ts\` (\`[APP-FAKE-99]\`) | Confirmed | APP-MAP-03 | fail |
| INV-BAD-COMP | 異常2 | 片方不在の複合タグ | \`src/game/loadout.test.ts\` (\`[INV-09 / APP-FAKE-99]\`) | Confirmed | APP-MAP-03 | fail |
| INV-BAD-FILE | 異常3 | 存在しないテストファイル | \`src/game/nonexistent.test.ts\` (\`[APP-MAP-01]\`) | Confirmed | APP-MAP-01 | fail |
| INV-NO-TAG | 異常4 | タグ記載なし | \`src/game/engine.test.ts\` | Confirmed | APP-MAP-03 | fail |
`,
      'specs/invariants.md',
    );

    const result = validateInvariantTests(mockInvariants, projectRoot);
    assert.equal(result.brokenInvariantTests.length, 4);
    assert.deepEqual(
      result.brokenInvariantTests.map((b) => ({
        invariantId: b.invariantId,
        tag: b.tag,
        reason: b.reason,
      })),
      [
        { invariantId: 'INV-BAD-SINGLE', tag: '[APP-FAKE-99]', reason: 'missing test tag in file' },
        { invariantId: 'INV-BAD-COMP', tag: '[INV-09 / APP-FAKE-99]', reason: 'missing test tag in file' },
        { invariantId: 'INV-BAD-FILE', tag: '[APP-MAP-01]', reason: 'missing test file' },
        { invariantId: 'INV-NO-TAG', tag: null, reason: 'missing test tag' },
      ],
    );
  });

  it('detects line-number code references (#L123 etc.) in dummy spec files without false positives on symbol refs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-lineref-test-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'bad.md'),
        `| ID | ref |\n| --- | --- |\n| X1 | \`src/game/engine.ts#L123\` |\n| X2 | \`src/game/engine.ts#L10-L20,L30\` |\n`,
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmpDir, 'clean.md'),
        `| ID | ref |\n| --- | --- |\n| C1 | \`src/game/engine.ts#stepGame\`, Lv10, #GLS-01 |\n`,
        'utf8',
      );
      const result = validateNoLineNumberRefs(tmpDir, { specsDir: tmpDir });
      assert.equal(result.checkedFiles, 2);
      assert.equal(result.lineNumberRefs.length, 2);
      assert.equal(result.lineNumberRefs[0].file, 'bad.md');
      assert.equal(result.lineNumberRefs[0].line, 3);
      assert.equal(result.lineNumberRefs[0].match, '#L123');
      assert.equal(result.lineNumberRefs[1].file, 'bad.md');
      assert.equal(result.lineNumberRefs[1].line, 4);
      assert.match(result.lineNumberRefs[1].match, /#L10-L20,L30/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ensures zero line-number code references (#L...) remain in actual project specs/', () => {
    const result = validateNoLineNumberRefs(projectRoot);
    assert.ok(result.checkedFiles >= 14, `Expected >= 14 spec files, got ${result.checkedFiles}`);
    assert.deepEqual(result.lineNumberRefs, []);
  });

  it('validates all actual project symbol code references (src/...#symbol) with zero broken links', () => {
    const result = validateSymbolRefs(projectRoot);
    assert.equal(result.checkedCount, 91);
    assert.deepEqual(result.brokenSymbolRefs, []);
  });

  it('detects missing symbols and missing target files in validateSymbolRefs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-symref-test-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'refs.md'),
        `${[
          '| ID | ref |',
          '| --- | --- |',
          '| OK1 | `src/game/engine.ts#stepGame` |',
          '| BAD_SYM | `src/game/engine.ts#nonExistentSymbolFoo` |',
          '| BAD_FILE | `src/game/nonexistent.ts#foo` |',
        ].join('\n')}\n`,
        'utf8',
      );
      const result = validateSymbolRefs(projectRoot, { specsDir: tmpDir });
      assert.equal(result.checkedCount, 3);
      assert.equal(result.brokenSymbolRefs.length, 2);
      assert.deepEqual(
        result.brokenSymbolRefs.map((b) => ({
          targetFile: b.targetFile,
          symbol: b.symbol,
          reason: b.reason,
        })),
        [
          {
            targetFile: 'src/game/engine.ts',
            symbol: 'nonExistentSymbolFoo',
            reason: 'missing symbol declaration',
          },
          {
            targetFile: 'src/game/nonexistent.ts',
            symbol: 'foo',
            reason: 'missing target file',
          },
        ],
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('renders inline code and bold safely including nested code in bold and XSS escaping', () => {
    assert.equal(
      renderInlineCodeText('`PRM-01` と **強調**'),
      '<code class="inline-code">PRM-01</code> と <strong>強調</strong>',
    );
    assert.equal(renderInlineCodeText('`a ** b`'), '<code class="inline-code">a ** b</code>');
    assert.equal(
      renderInlineCodeText('**重要: `PRM-01` と a * b を参照**'),
      '<strong>重要: <code class="inline-code">PRM-01</code> と a * b を参照</strong>',
    );
    assert.equal(
      renderInlineCodeText('<script>alert(1)</script> `<b>x</b>` **<u>y</u>**'),
      '&lt;script&gt;alert(1)&lt;/script&gt; <code class="inline-code">&lt;b&gt;x&lt;/b&gt;</code> <strong>&lt;u&gt;y&lt;/u&gt;</strong>',
    );
  });

  it('detects raw backticks and raw ** outside code tags while ignoring code, pre, script, and style tags (sensitivity test)', () => {
    const cleanHtml =
      '<style>.x{content:"`**`"}</style><script>const s="`**`";</script><pre>`block` **bold**</pre><p>正常文: <code class="inline-code">a ** b</code> と <code class="inline-code">`x`</code> と <strong>太字</strong></p>';
    const cleanResult = validateNoRawMarkdown(cleanHtml);
    assert.equal(cleanResult.rawBacktickCount, 0);
    assert.equal(cleanResult.rawBoldCount, 0);

    const dirtyHtml = '<p>生バッククォート `PRM-30` と生太字 **強調** が残っている</p>';
    const dirtyResult = validateNoRawMarkdown(dirtyHtml);
    assert.equal(dirtyResult.rawBacktickCount, 2);
    assert.equal(dirtyResult.rawBoldCount, 2);
  });

  it('ensures zero raw backticks and zero raw ** remain in generated project specs HTML', () => {
    const biz = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'business'));
    const app = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'app'));
    const graph = buildTraceabilityGraph(biz, app);
    const extendedSpecs = loadExtendedSpecs(projectRoot);
    const html = renderHtml(graph, 'Dungeon Survivor — 仕様書ビューア', extendedSpecs);

    const result = validateNoRawMarkdown(html);
    assert.equal(
      result.rawBacktickCount,
      0,
      `Found ${result.rawBacktickCount} raw backticks: ${JSON.stringify(result.backtickSamples)}`,
    );
    assert.equal(result.rawBoldCount, 0, `Found ${result.rawBoldCount} raw **: ${JSON.stringify(result.boldSamples)}`);

    assert.match(html, /bits<sup>0\.55<\/sup>/);
    assert.match(html, /p<sub>-1<\/sub>/);
    assert.doesNotMatch(html, /arm<sub>base<\/sub>/);
    assert.doesNotMatch(html, /def<sub>sensor<\/sub>/);
  });

  it('splits FML-07 style formulas by equipment group and formats superscripts/subscripts safely', () => {
    const sample =
      '`lv = clamp(1, PRM-13, itemLv)`, `evo = min(6, lv)`: `orbit`: `bits = min(6, evo)`, `ω = PRM-22[5.0/bits^0.55]` / `blade`: `r = PRM-19[blade]*(1+PRM-23[def_sensor])` / `disc`: `speed = 360`';
    const rendered = renderFormulaExpression(sample);
    assert.match(rendered, /class="formula-group-label"[^>]*>.*orbit/);
    assert.match(rendered, /class="formula-group-label"[^>]*>.*blade/);
    assert.match(rendered, /class="formula-group-label"[^>]*>.*disc/);
    assert.match(rendered, /bits<sup>0\.55<\/sup>/);
    assert.doesNotMatch(rendered, /def<sub>sensor<\/sub>/);

    const fml08 = renderFormulaExpression(
      '`p_-1 = max(0, 0.20 - 0.04*t)`, `p_0 = 1 - p_-1`, `ΔHP_regen(dt) = PRM-03 * dt`',
    );
    assert.match(fml08, /p<sub>-1<\/sub>/);
    assert.match(fml08, /p<sub>0<\/sub>/);
    assert.match(fml08, /ΔHP<sub>regen<\/sub>/);
    assert.match(fml08, /0\.04 × t/);
  });

  it('handles formula edge cases: empty inputs, <=/>= vs < / >, ternary colons, and non-code asterisks', () => {
    assert.equal(renderFormulaExpression(''), '');
    assert.equal(renderFormulaExpression(null), '');
    assert.equal(renderFormulaExpression(undefined), '');

    const cmp = renderFormulaExpression('`Lv <= 15 && x < y && z >= 10 && w > 0`');
    assert.match(cmp, /Lv ≤ 15/);
    assert.match(cmp, /z ≥ 10/);
    assert.match(cmp, /&lt; y/);
    assert.match(cmp, /&gt; 0/);

    const ternary = renderFormulaExpression('`a ? b : c`, `orbit`: `x = 1`');
    assert.equal(validateNoRawMarkdown(ternary).rawBacktickCount, 0);
    assert.match(ternary, /a \? b : c/);

    const noteAsterisk = renderFormulaExpression('`x = a*b` (*注)');
    assert.match(noteAsterisk, /a × b/);
    assert.match(noteAsterisk, /\(\*注\)/);

    const genericLabels = renderFormulaExpression('ボス覚醒時: `x = 1` / `10F毎`ボス階: `y = 2` / cond ? a : b');
    assert.match(genericLabels, /class="formula-group-label">ボス覚醒時<\/div>/);
    assert.match(genericLabels, /class="formula-group-label"><code class="inline-code">10F毎<\/code>ボス階<\/div>/);
    assert.doesNotMatch(genericLabels, /class="formula-group-label">cond \? a/);
  });

  it('formats scalar, compound, and mixed parameter values cleanly without breaking inner slashes or XSS safety', () => {
    const scalar = renderParameterValue('`210`');
    assert.match(scalar, /param-val-scalar/);
    assert.match(scalar, /<code class="inline-code">210<\/code>/);

    const pct = renderParameterValue('`1.5%`');
    assert.match(pct, /param-val-scalar/);
    assert.match(pct, /1\.5%/);

    const mixed = renderParameterValue('`25`（Lv15まで `×1.32` / Lv16以降は線形 `+220`）');
    assert.match(mixed, /param-val-mixed/);
    assert.match(mixed, /class="param-val-lead"><code class="inline-code">25<\/code>/);
    assert.equal((mixed.match(/class="param-note-item"/g) || []).length, 2);
    assert.equal(validateNoRawMarkdown(mixed).rawBacktickCount, 0);

    const compound = renderParameterValue(
      '`3/6/9F (floor%10 ∈ {3,6,9}) / tank基礎値［HP×2.2 / 速度 108］｜Phase1: 8方向 / CD 1.5s｜Phase2(ENRAGED): 2連突進 / arm_base(基準威力+25/50/80%)`',
    );
    assert.match(compound, /param-val-structured/);
    assert.equal((compound.match(/class="param-group"/g) || []).length, 3);
    assert.match(compound, /3\/6\/9F \(floor%10 ∈ \{3,6,9\}\)/);
    assert.match(compound, /tank基礎値［HP×2\.2 \/ 速度 108］/);
    assert.match(compound, /class="param-key">Phase1<\/span>/);
    assert.match(compound, /class="param-key">Phase2\(ENRAGED\)<\/span>/);
    assert.match(compound, /class="param-key">arm_base<\/span>/);
    assert.match(compound, /\+25\/50\/80%/);
    assert.equal(validateNoRawMarkdown(compound).rawBacktickCount, 0);

    const xss = renderParameterValue('`<script>alert(1)</script> / a: <b>x</b>`');
    assert.doesNotMatch(xss, /<script>/);
    assert.match(xss, /&lt;script&gt;/);
  });

  it('splits slash-only parameter lists without full-width pipes and handles single, empty, and fallback inputs', () => {
    const slashList = renderParameterValue('`威力 14 / CD 0.58s / blade(25, 0.88s) / 射程(A / B)`');
    assert.match(slashList, /class="param-val param-val-list"/);
    assert.doesNotMatch(slashList, /class="param-group"/);
    assert.equal((slashList.match(/class="param-item"/g) || []).length, 4);
    assert.match(slashList, /威力 14/);
    assert.match(slashList, /CD 0\.58s/);
    assert.match(slashList, /class="param-key">blade<\/span>/);
    assert.match(slashList, /射程\(A \/ B\)/);
    assert.equal(validateNoRawMarkdown(slashList).rawBacktickCount, 0);

    const single = renderParameterValue('`所持最低Lv基準（-1〜+2 ランダム）`');
    assert.match(single, /class="param-val param-val-single"/);
    assert.doesNotMatch(single, /class="param-item"/);
    assert.match(single, /所持最低Lv基準（-1〜\+2 ランダム）/);

    assert.equal(renderParameterValue(''), '');
    assert.equal(renderParameterValue(null), '');

    const fallback = renderParameterValue('通常 `A` と `B`');
    assert.match(fallback, /^<span class="param-val">/);
    assert.match(fallback, /<code class="inline-code">A<\/code>/);
    assert.match(fallback, /<code class="inline-code">B<\/code>/);
    assert.equal(validateNoRawMarkdown(fallback).rawBacktickCount, 0);
  });

  it('parses actual state-transitions.md Mermaid diagram into collision-free structured diagram and falls back on unsupported syntax', () => {
    const extended = loadExtendedSpecs(projectRoot);
    const mermaidSrc = extended.stateTransitions.mermaidBlocks[0];
    const parsed = parseStateDiagram(mermaidSrc);

    assert.equal(parsed.supported, true);
    assert.equal(parsed.hubId, 'playing');
    assert.equal(parsed.startChain.length, 2);
    assert.equal(parsed.selfLoops.length, 1);
    assert.deepEqual(
      parsed.branches.map((b) => b.id),
      ['skill_tree', 'equip_choice', 'gameover'],
    );

    const rendered = renderStateDiagram(mermaidSrc, extended.stateTransitions.items);
    assert.equal(rendered.rendered, true);
    assert.match(rendered.html, /data-state-node="playing"/);
    assert.match(rendered.html, /data-state-node="skill_tree"/);
    assert.match(rendered.html, /data-state-node="equip_choice"/);
    assert.match(rendered.html, /data-state-node="gameover"/);
    assert.match(rendered.html, /ST-10/);
    for (const edge of parsed.edges) {
      const escapedLabel = edge.label
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
      assert.ok(rendered.html.includes(escapedLabel), `Missing edge label in diagram: ${edge.label}`);
    }
    assert.equal(validateNoRawMarkdown(rendered.html).rawBacktickCount, 0);
    assert.equal(validateNoRawMarkdown(rendered.html).rawBoldCount, 0);

    const nested = parseStateDiagram('stateDiagram-v2\n  state Composite {\n    a --> b\n  }');
    assert.equal(nested.supported, false);

    const nonHub = parseStateDiagram('stateDiagram-v2\n  [*] --> a\n  a --> b\n  b --> c\n  c --> a');
    assert.equal(nonHub.supported, false);

    const xssEdge = renderStateDiagram(
      'stateDiagram-v2\n  [*] --> a : `code` **bold**\n  a --> b : <img src=x onerror=alert(1)>',
    );
    assert.equal(xssEdge.rendered, true);
    assert.doesNotMatch(xssEdge.html, /<img /);
    assert.equal(validateNoRawMarkdown(xssEdge.html).rawBacktickCount, 0);
    assert.equal(validateNoRawMarkdown(xssEdge.html).rawBoldCount, 0);
  });

  it('renders sticky horizontal scroll UX shells and structured state diagram container in full HTML', () => {
    const biz = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'business'));
    const app = loadFeaturesFromDir(path.join(projectRoot, 'specs', 'app'));
    const graph = buildTraceabilityGraph(biz, app);
    const extended = loadExtendedSpecs(projectRoot);
    const html = renderHtml(graph, 'Dungeon Survivor — 仕様書ビューア', extended);

    assert.match(html, /data-table-shell="parameters"/);
    assert.match(html, /data-scroll-bar-for="parameters"/);
    assert.match(html, /class="table-scroll-btn" data-scroll-dir="-1"/);
    assert.match(html, /class="table-scroll-btn" data-scroll-dir="1"/);
    assert.match(html, /class="doc-table-viewport"/);
    assert.match(html, /id="mermaidDiagram"[^>]*data-diagram-mode="structured"/);
  });
});
